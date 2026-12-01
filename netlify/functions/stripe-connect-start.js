import { getServiceClient, jsonResponse, errorResponse } from './_shared/supabase.js';
import { getStripeMode } from './_shared/stripe.js';

/**
 * Start Stripe Connect onboarding via Accounts v2.
 *
 * 1. Creates a connected account (merchant + customer dual role)
 * 2. Creates an account link for Stripe-hosted onboarding
 * 3. Returns the onboarding URL
 *
 * POST /api/stripe-connect-start
 */
export default async function handler(req) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204 });

  try {
    const authHeader = req.headers.get('authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return errorResponse('Unauthorized: missing Bearer token', 401);
    }
    const token = authHeader.slice(7).trim();
    if (!token || token === 'undefined' || token === 'null') {
      return errorResponse('Unauthorized: empty bearer token', 401);
    }
    const requestedBusinessId = (req.headers.get('x-business-id') || '').trim();
    const supabase = getServiceClient();

    const issuerHost = getJwtIssuerHost(token);
    const backendHost = getSupabaseHost(process.env.SUPABASE_URL);
    if (issuerHost && backendHost && issuerHost !== backendHost) {
      return errorResponse(
        `Unauthorized: token issuer (${issuerHost}) does not match backend Supabase project (${backendHost})`,
        401
      );
    }

    const { user, authError } = await resolveUserFromToken(supabase, token);
    if (authError || !user) {
      const issuerHost = getJwtIssuerHost(token);
      const backendHost = getSupabaseHost(process.env.SUPABASE_URL);
      if (issuerHost && backendHost && issuerHost !== backendHost) {
        return errorResponse(
          `Unauthorized: token issuer (${issuerHost}) does not match backend Supabase project (${backendHost})`,
          401
        );
      }
      return errorResponse(`Unauthorized: token rejected by backend Supabase (${authError || 'no user'})`, 401);
    }

    const { data: memberships, error: memErr } = await supabase
      .from('business_memberships')
      .select('business_id')
      .eq('user_id', user.id);

    if (memErr || !memberships?.length) {
      return errorResponse('Unauthorized: user has no business memberships', 401);
    }

    let businessId = null;
    if (requestedBusinessId) {
      const matched = memberships.find((m) => m.business_id === requestedBusinessId);
      if (!matched) {
        return errorResponse(`Unauthorized: selected business (${requestedBusinessId}) not in user memberships`, 401);
      }
      businessId = requestedBusinessId;
    } else if (memberships.length === 1) {
      businessId = memberships[0].business_id;
    } else {
      return errorResponse('Unauthorized: multiple businesses found; select a business and retry', 401);
    }

    const { secretKey, mode } = getStripeMode();
    if (!secretKey) return errorResponse('Stripe not configured', 500);
    if (mode === 'test' && !secretKey.includes('_test_')) {
      return errorResponse('STRIPE_MODE is test but active secret key is not a test key. Set STRIPE_SECRET_KEY_TEST.', 500);
    }
    if (mode === 'live' && !secretKey.includes('_live_') && !secretKey.startsWith('rk_live_')) {
      return errorResponse('STRIPE_MODE is live but active secret key is not a live key. Check Stripe env vars.', 500);
    }

    const Stripe = (await import('stripe')).default;
    const stripe = new Stripe(secretKey);

    const { data: biz } = await supabase
      .from('businesses')
      .select('name, settings')
      .eq('id', businessId)
      .single();

    const settings = biz?.settings && typeof biz.settings === 'object' && !Array.isArray(biz.settings)
      ? { ...biz.settings }
      : {};
    let accountId = settings.stripeAccountId;
    const siteUrl = process.env.URL || process.env.SITE_URL || 'http://localhost:8888';
    const accountMode = settings.stripeMode;

    // Clear stale account immediately if saved mode differs from current mode.
    if (accountId && accountMode && accountMode !== mode) {
      accountId = null;
      delete settings.stripeAccountId;
      delete settings.stripeEnabled;
      delete settings.stripeOnboardingComplete;
      settings.stripeMode = mode;
      await supabase
        .from('businesses')
        .update({ settings })
        .eq('id', businessId);
    }

    // Verify existing account is accessible with current key (catches test/live mismatch).
    // Accounts created via /v2/core/accounts may not always validate through v1 retrieve,
    // so we check both APIs before deciding the account is stale.
    if (accountId) {
      const exists = await verifyConnectedAccountExists({ stripe, secretKey, accountId });
      if (!exists) {
        // Account from different mode - clear it
        accountId = null;
        delete settings.stripeAccountId;
        delete settings.stripeEnabled;
        delete settings.stripeOnboardingComplete;
      }
    }

    // If account is already fully onboarded, don't send user through onboarding again.
    if (accountId) {
      const live = await getV1AccountIfAvailable(stripe, accountId);
      if (live?.charges_enabled && live?.details_submitted) {
        settings.stripeEnabled = true;
        settings.stripeOnboardingComplete = true;
        settings.stripeMode = mode;
        await supabase
          .from('businesses')
          .update({ settings })
          .eq('id', businessId);
        return jsonResponse({ alreadyConnected: true, accountId });
      }
    }

    // Create a new connected account if one doesn't exist
    if (!accountId) {
      accountId = await createConnectedAccount({
        secretKey,
        businessId,
        mode,
        email: settings.email || user.email,
        country: settings.stripeCountry || settings.country || 'US',
      });

      // Save account ID immediately
      settings.stripeAccountId = accountId;
      settings.stripeEnabled = false;
      settings.stripeMode = mode;
      await supabase
        .from('businesses')
        .update({ settings })
        .eq('id', businessId);
    }

    // Create an account link for Stripe-hosted onboarding
    const accountLink = await createAccountOnboardingLink(stripe, {
      accountId,
      siteUrl,
      businessId,
    });

    return jsonResponse({ url: accountLink.url, accountId });
  } catch (err) {
    console.error('stripe-connect-start error:', err);
    const details = {
      message: err?.message || 'Internal error',
      code: err?.code || null,
      type: err?.type || null,
      param: err?.param || null,
      requestId: err?.requestId || null,
    };
    return jsonResponse({ error: details.message, details }, 500);
  }
}

function getJwtIssuerHost(token) {
  try {
    const payloadB64 = token.split('.')[1];
    if (!payloadB64) return null;
    const normalized = payloadB64.replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(Buffer.from(normalized, 'base64').toString('utf8'));
    if (!json?.iss) return null;
    return new URL(json.iss).host;
  } catch {
    return null;
  }
}

function getSupabaseHost(url) {
  try {
    return url ? new URL(url).host : null;
  } catch {
    return null;
  }
}

async function resolveUserFromToken(supabase, token) {
  const { data: authData, error: authErr } = await supabase.auth.getUser(token);
  if (authData?.user && !authErr) {
    return { user: authData.user, authError: null };
  }

  let message = authErr?.message || 'no user';
  const isSessionMissing = typeof message === 'string' && message.toLowerCase().includes('session missing');
  if (!isSessionMissing) {
    return { user: null, authError: message };
  }

  try {
    const apiKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
    const res = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
      headers: {
        apikey: apiKey,
        authorization: `Bearer ${token}`,
      },
    });

    if (!res.ok) {
      const fallbackBody = await res.text();
      return { user: null, authError: `Auth session missing! fallback auth/v1/user ${res.status}: ${fallbackBody}` };
    }

    const user = await res.json();
    return { user, authError: null };
  } catch (e) {
    return { user: null, authError: `Auth session missing! fallback failed: ${e?.message || 'unknown error'}` };
  }
}

async function createConnectedAccount({ secretKey, businessId, mode, email, country }) {
  const normalizedEmail = (email || '').trim().toLowerCase();
  const normalizedCountry = (country || 'US').trim().toUpperCase();
  const keyBase = `stripe-connect-start-${businessId}-${mode}-${normalizedCountry}-${normalizedEmail}`;
  const v2IdempotencyKey = `${keyBase}-v2a`;
    const configuration = buildAccountConfiguration();

  const res = await fetch('https://api.stripe.com/v2/core/accounts', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Stripe-Version': '2026-11-18.endive',
      'Content-Type': 'application/json',
      'Idempotency-Key': v2IdempotencyKey,
    },
    body: JSON.stringify({
      contact_email: email,
      identity: { country },
      // "full" requires a connect-capable configuration on the account.
      configuration,
      dashboard: 'full',
      defaults: {
        responsibilities: {
          fees_collector: 'stripe',
          losses_collector: 'stripe',
        },
      },
    }),
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = body?.error?.message || JSON.stringify(body) || `Stripe v2 create failed (${res.status})`;
    throw new Error(msg);
  }

  if (!body?.id) {
    throw new Error('Stripe v2 create succeeded but no account id returned');
  }
  return body.id;
}

function buildAccountConfiguration() {
  // Merchant config is required for direct-charge style connect flows
  // where the connected account accepts payments.
  const configuration = { merchant: {} };
  if (process.env.STRIPE_CONNECT_ENABLE_RECIPIENT === 'true') {
    configuration.recipient = {};
  }
  if (process.env.STRIPE_CONNECT_ENABLE_CUSTOMER === 'true') {
    configuration.customer = {};
  }
  return configuration;
}

async function verifyConnectedAccountExists({ stripe, secretKey, accountId }) {
  // 1) Check Accounts v2 API first (new integrations path)
  try {
    const v2Res = await fetch(`https://api.stripe.com/v2/core/accounts/${encodeURIComponent(accountId)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Stripe-Version': '2026-11-18.endive',
      },
    });
    if (v2Res.ok) return true;
  } catch {
    // Continue to v1 fallback check.
  }

  // 2) Fallback to v1 retrieve for older accounts
  try {
    await stripe.accounts.retrieve(accountId);
    return true;
  } catch {
    return false;
  }
}

async function getV1AccountIfAvailable(stripe, accountId) {
  try {
    return await stripe.accounts.retrieve(accountId);
  } catch {
    return null;
  }
}

async function createAccountOnboardingLink(stripe, { accountId, siteUrl, businessId }) {
  const baseParams = {
    account: accountId,
    type: 'account_onboarding',
    refresh_url: `${siteUrl}/admin?tab=settings&section=Integrations&stripe=refresh`,
    return_url: `${siteUrl}/api/stripe-connect-callback?account=${accountId}&business=${businessId}`,
  };

  try {
    // Ask Stripe to collect only currently-required fields for better repeat UX.
    return await stripe.accountLinks.create({
      ...baseParams,
      collection_options: {
        fields: 'currently_due',
        future_requirements: 'omit',
      },
    });
  } catch (err) {
    const msg = String(err?.message || '');
    // Some Stripe account/API combinations may not support collection_options yet.
    if (msg.includes('collection_options') || msg.includes('future_requirements')) {
      return stripe.accountLinks.create(baseParams);
    }
    throw err;
  }
}

export const config = { path: '/api/stripe-connect-start' };
