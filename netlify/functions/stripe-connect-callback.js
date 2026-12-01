import { getServiceClient } from './_shared/supabase.js';

/**
 * Stripe Connect OAuth callback.
 * Stripe redirects here after the contractor authorizes.
 * Exchanges the code for a connected account ID and stores it.
 *
 * GET /api/stripe-connect-callback?code=...&state=businessId
 */
export default async function handler(req) {
  if (req.method !== 'GET') return redirect('/?stripe=error');

  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  const businessId = url.searchParams.get('state');
  const error = url.searchParams.get('error');

  const siteUrl = process.env.URL || process.env.SITE_URL || 'http://localhost:8888';

  // User denied access
  if (error) {
    return redirect(`${siteUrl}/admin?tab=settings&section=Integrations&stripe=cancelled`);
  }

  if (!code || !businessId) {
    return redirect(`${siteUrl}/admin?tab=settings&section=Integrations&stripe=error`);
  }

  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    return redirect(`${siteUrl}/admin?tab=settings&section=Integrations&stripe=error`);
  }

  try {
    // Exchange authorization code for connected account ID
    const resp = await fetch('https://connect.stripe.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_secret: secretKey,
      }),
    });

    const data = await resp.json();

    if (data.error || !data.stripe_user_id) {
      console.error('Stripe Connect token exchange failed:', data.error_description || data.error);
      return redirect(`${siteUrl}/admin?tab=settings&section=Integrations&stripe=error`);
    }

    // Store the connected account ID in business settings
    const supabase = getServiceClient();
    const { data: biz } = await supabase
      .from('businesses')
      .select('settings')
      .eq('id', businessId)
      .single();

    const settings = biz?.settings || {};
    settings.stripeAccountId = data.stripe_user_id;
    settings.stripeEnabled = true;
    // Clean up any old raw keys if they exist
    delete settings.stripeSecretKey;
    delete settings.stripePublishableKey;
    delete settings.stripeWebhookSecret;

    await supabase
      .from('businesses')
      .update({ settings })
      .eq('id', businessId);

    return redirect(`${siteUrl}/admin?tab=settings&section=Integrations&stripe=success`);
  } catch (e) {
    console.error('Stripe Connect callback error:', e);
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
