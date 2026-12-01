import { verifyBusinessMember, getServiceClient, jsonResponse, errorResponse } from './_shared/supabase.js';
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
    const member = await verifyBusinessMember(req);
    if (!member) return errorResponse('Unauthorized', 401);

    const { secretKey, mode } = getStripeMode();
    if (!secretKey) return errorResponse('Stripe not configured', 500);

    const Stripe = (await import('stripe')).default;
    const stripe = new Stripe(secretKey);

    const supabase = getServiceClient();
    const { data: biz } = await supabase
      .from('businesses')
      .select('name, settings')
      .eq('id', member.businessId)
      .single();

    const settings = biz?.settings || {};
    let accountId = settings.stripeAccountId;
    const siteUrl = process.env.URL || process.env.SITE_URL || 'http://localhost:8888';

    // Verify existing account is accessible with current key (catches test/live mismatch)
    if (accountId) {
      try {
        await stripe.accounts.retrieve(accountId);
      } catch {
        // Account from different mode - clear it
        accountId = null;
        delete settings.stripeAccountId;
        delete settings.stripeEnabled;
        delete settings.stripeOnboardingComplete;
      }
    }

    // Create a new connected account if one doesn't exist
    if (!accountId) {
      const account = await stripe.accounts.create({
        type: 'standard',
        email: settings.email || member.user.email,
        business_profile: {
          name: biz?.name || undefined,
        },
        capabilities: {
          card_payments: { requested: true },
          transfers: { requested: true },
        },
      });

      accountId = account.id;

      // Save account ID immediately
      settings.stripeAccountId = accountId;
      settings.stripeEnabled = false;
      settings.stripeMode = mode;
      await supabase
        .from('businesses')
        .update({ settings })
        .eq('id', member.businessId);
    }

    // Create an account link for Stripe-hosted onboarding
    const accountLink = await stripe.accountLinks.create({
      account: accountId,
      type: 'account_onboarding',
      refresh_url: `${siteUrl}/admin?tab=settings&section=Integrations&stripe=refresh`,
      return_url: `${siteUrl}/api/stripe-connect-callback?account=${accountId}&business=${member.businessId}`,
    });

    return jsonResponse({ url: accountLink.url });
  } catch (err) {
    console.error('stripe-connect-start error:', err);
    return errorResponse(err.message || 'Internal error', 500);
  }
}

export const config = { path: '/api/stripe-connect-start' };
