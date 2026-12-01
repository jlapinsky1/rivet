import { getServiceClient } from './_shared/supabase.js';

/**
 * Return URL after Stripe-hosted onboarding completes.
 *
 * When the contractor finishes KYC on Stripe, they're redirected here.
 * We check the account status and mark stripeEnabled if card_payments is active.
 * The subscription is created by the webhook when capability_status_updated fires.
 *
 * GET /api/stripe-connect-callback?account=acct_xxx&business=biz_xxx
 */
export default async function handler(req) {
  const url = new URL(req.url);
  const accountId = url.searchParams.get('account');
  const businessId = url.searchParams.get('business');
  const siteUrl = process.env.URL || process.env.SITE_URL || 'http://localhost:8888';

  if (!accountId || !businessId) {
    return redirect(`${siteUrl}/admin?tab=settings&section=Integrations&stripe=error`);
  }

  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    return redirect(`${siteUrl}/admin?tab=settings&section=Integrations&stripe=error`);
  }

  try {
    const Stripe = (await import('stripe')).default;
    const stripe = new Stripe(secretKey);

    // Check account status
    const account = await stripe.v2.core.accounts.retrieve(accountId);

    const supabase = getServiceClient();
    const { data: biz } = await supabase
      .from('businesses')
      .select('settings')
      .eq('id', businessId)
      .single();

    const settings = biz?.settings || {};
    settings.stripeAccountId = accountId;

    // Check if merchant card_payments capability is active
    const cardPayments = account.configuration?.merchant?.capabilities?.card_payments;
    if (cardPayments?.status === 'active') {
      settings.stripeEnabled = true;
      settings.stripeOnboardingComplete = true;
    } else {
      // Onboarding may still be in review - webhook will enable when ready
      settings.stripeOnboardingComplete = false;
    }

    await supabase
      .from('businesses')
      .update({ settings })
      .eq('id', businessId);

    const result = settings.stripeEnabled ? 'success' : 'pending';
    return redirect(`${siteUrl}/admin?tab=settings&section=Integrations&stripe=${result}`);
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

export const config = { path: '/api/stripe-connect-callback' };
