import { createHmac, randomBytes } from 'node:crypto';
import { getServiceClient, jsonResponse, errorResponse } from './_shared/supabase.js';
import { getStripeMode } from './_shared/stripe.js';

/**
 * Start Stripe Connect OAuth flow for Standard accounts.
 *
 * 1. Authenticates the current business user
 * 2. Builds a signed OAuth state payload
 * 3. Returns Stripe OAuth authorize URL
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

    const { data: biz } = await supabase
      .from('businesses')
      .select('name, settings')
      .eq('id', businessId)
      .single();

    const settings = biz?.settings && typeof biz.settings === 'object' && !Array.isArray(biz.settings)
      ? { ...biz.settings }
      : {};
    const accountId = settings.stripeAccountId;
    const siteUrl = process.env.URL || process.env.SITE_URL || 'http://localhost:8888';
    const oauthClientId = getStripeConnectClientId(mode);
    if (!oauthClientId) {
      return errorResponse('Stripe OAuth client not configured. Set STRIPE_CONNECT_CLIENT_ID_TEST/STRIPE_CONNECT_CLIENT_ID_LIVE.', 500);
    }

    const Stripe = (await import('stripe')).default;
    const stripe = new Stripe(secretKey);
    if (accountId) {
      try {
        const live = await stripe.accounts.retrieve(accountId);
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
      } catch {
        // Existing account may be stale or disconnected; OAuth callback will replace on success.
      }
    }

    const state = createOauthState({
      businessId,
      userId: user.id,
      mode,
      nonce: randomBytes(12).toString('hex'),
    });
    const authorizeUrl = new URL('https://connect.stripe.com/oauth/authorize');
    authorizeUrl.searchParams.set('response_type', 'code');
    authorizeUrl.searchParams.set('client_id', oauthClientId);
    authorizeUrl.searchParams.set('scope', 'read_write');
    authorizeUrl.searchParams.set('state', state);
    authorizeUrl.searchParams.set('redirect_uri', `${siteUrl}/api/stripe-connect-callback`);
    if (settings.email || user.email) {
      authorizeUrl.searchParams.set('stripe_user[email]', settings.email || user.email);
    }

    return jsonResponse({ url: authorizeUrl.toString() });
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

function getStripeConnectClientId(mode) {
  const isTest = mode === 'test';
  if (isTest) {
    return process.env.STRIPE_CONNECT_CLIENT_ID_TEST || process.env.STRIPE_CONNECT_CLIENT_ID || null;
  }
  return process.env.STRIPE_CONNECT_CLIENT_ID_LIVE || process.env.STRIPE_CONNECT_CLIENT_ID || null;
}

function createOauthState(payload) {
  const secret = process.env.STRIPE_OAUTH_STATE_SECRET || process.env.INTERNAL_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) {
    throw new Error('Missing STRIPE_OAUTH_STATE_SECRET (or INTERNAL_SERVICE_KEY)');
  }
  const fullPayload = {
    ...payload,
    iat: Date.now(),
    exp: Date.now() + 15 * 60 * 1000,
  };
  const body = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = createHmac('sha256', secret).update(body).digest('hex');
  return `${body}.${sig}`;
}

export const config = { path: '/api/stripe-connect-start' };
