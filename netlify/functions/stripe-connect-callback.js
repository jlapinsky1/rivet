import { createHmac, timingSafeEqual } from 'node:crypto';
import { getServiceClient } from './_shared/supabase.js';
import { getStripeMode } from './_shared/stripe.js';

/**
 * Return URL after Stripe Connect completion.
 *
 * Supports:
 * 1) OAuth callback: /api/stripe-connect-callback?code=...&state=...
 * 2) Legacy account-link callback: /api/stripe-connect-callback?account=acct_xxx&business=biz_xxx
 *
 * Marks stripeEnabled=true when account is ready for charges.
 */
export default async function handler(req) {
  const url = new URL(req.url);
  const siteUrl = process.env.URL || process.env.SITE_URL || 'http://localhost:8888';

  const oauthError = url.searchParams.get('error');
  if (oauthError) {
    return redirect(`${siteUrl}/admin?tab=settings&section=Integrations&stripe=error`);
  }

  const { secretKey } = getStripeMode();
  if (!secretKey) {
    return redirect(`${siteUrl}/admin?tab=settings&section=Integrations&stripe=error`);
  }

  try {
    const Stripe = (await import('stripe')).default;
    const stripe = new Stripe(secretKey);
    const supabase = getServiceClient();

    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    if (code && state) {
      return await handleOauthCallback({ stripe, supabase, code, state, siteUrl });
    }

    const accountId = url.searchParams.get('account');
    const businessId = url.searchParams.get('business');
    if (accountId && businessId) {
      return await handleLegacyAccountLinkCallback({ stripe, supabase, accountId, businessId, siteUrl });
    }
    return redirect(`${siteUrl}/admin?tab=settings&section=Integrations&stripe=error`);
  } catch (e) {
    console.error('Stripe connect callback error:', e);
    return redirect(`${siteUrl}/admin?tab=settings&section=Integrations&stripe=error`);
  }
}

function redirect(url) {
  return new Response(null, {
    status: 302,
    headers: { Location: url },
  });
}

async function handleOauthCallback({ stripe, supabase, code, state, siteUrl }) {
  const statePayload = verifyOauthState(state);
  if (!statePayload || !statePayload.businessId || !statePayload.mode) {
    return redirect(`${siteUrl}/admin?tab=settings&section=Integrations&stripe=error`);
  }
  if (Date.now() > statePayload.exp) {
    return redirect(`${siteUrl}/admin?tab=settings&section=Integrations&stripe=error`);
  }

  const oauth = await stripe.oauth.token({
    grant_type: 'authorization_code',
    code,
  });
  const accountId = oauth?.stripe_user_id;
  if (!accountId) {
    throw new Error('Stripe OAuth token exchange did not return stripe_user_id');
  }

  return updateBusinessStripeStatus({
    stripe,
    supabase,
    accountId,
    businessId: statePayload.businessId,
    siteUrl,
    mode: statePayload.mode,
  });
}

async function handleLegacyAccountLinkCallback({ stripe, supabase, accountId, businessId, siteUrl }) {
  return updateBusinessStripeStatus({ stripe, supabase, accountId, businessId, siteUrl });
}

async function updateBusinessStripeStatus({ stripe, supabase, accountId, businessId, siteUrl, mode = null }) {
  const account = await stripe.accounts.retrieve(accountId);

  const { data: biz } = await supabase
    .from('businesses')
    .select('settings')
    .eq('id', businessId)
    .single();

  const settings = biz?.settings && typeof biz.settings === 'object' && !Array.isArray(biz.settings)
    ? { ...biz.settings }
    : {};
  settings.stripeAccountId = accountId;
  if (mode) settings.stripeMode = mode;

  if (account.charges_enabled && account.details_submitted) {
    settings.stripeEnabled = true;
    settings.stripeOnboardingComplete = true;
  } else {
    settings.stripeEnabled = false;
    settings.stripeOnboardingComplete = false;
  }

  await supabase
    .from('businesses')
    .update({ settings })
    .eq('id', businessId);

  const result = settings.stripeEnabled ? 'success' : 'pending';
  return redirect(`${siteUrl}/admin?tab=settings&section=Integrations&stripe=${result}`);
}

function verifyOauthState(state) {
  if (!state || !state.includes('.')) return null;
  const [body, sig] = state.split('.');
  if (!body || !sig) return null;
  const secret = process.env.STRIPE_OAUTH_STATE_SECRET || process.env.INTERNAL_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) return null;

  const expected = createHmac('sha256', secret).update(body).digest('hex');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expected);
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export const config = { path: '/api/stripe-connect-callback' };
