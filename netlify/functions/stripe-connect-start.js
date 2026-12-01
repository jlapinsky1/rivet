import { verifyBusinessMember, getServiceClient, getClientIp, jsonResponse, errorResponse } from './_shared/supabase.js';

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
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  const member = await verifyBusinessMember(req);
  if (!member) return errorResponse('Unauthorized', 401);

  const secretKey = process.env.STRIPE_SECRET_KEY;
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
  const ip = getClientIp(req);

  // Create a new connected account if one doesn't exist
  if (!accountId) {
    const account = await stripe.v2.core.accounts.create({
      configuration: {
        customer: {
          capabilities: {
            automatic_indirect_tax: { requested: true },
          },
        },
        merchant: {
          capabilities: {
            card_payments: { requested: true },
          },
        },
      },
      contact_email: settings.email || member.user.email,
      dashboard: 'full',
      defaults: {
        responsibilities: {
          fees_collector: 'stripe',
          losses_collector: 'stripe',
        },
      },
      display_name: biz?.name || 'Business',
      identity: {
        attestations: {
          terms_of_service: {
            account: {
              date: new Date().toISOString(),
              ip,
            },
          },
        },
        country: 'us',
      },
    });

    accountId = account.id;

    // Save account ID immediately
    settings.stripeAccountId = accountId;
    settings.stripeEnabled = false; // Not yet enabled until onboarding completes
    await supabase
      .from('businesses')
      .update({ settings })
      .eq('id', member.businessId);
  }

  // Create an account link for Stripe-hosted onboarding
  const accountLink = await stripe.v2.core.accountLinks.create({
    account: accountId,
    use_case: {
      type: 'account_onboarding',
      account_onboarding: {
        refresh_url: `${siteUrl}/admin?tab=settings&section=Integrations&stripe=refresh`,
        return_url: `${siteUrl}/api/stripe-connect-callback?account=${accountId}&business=${member.businessId}`,
      },
    },
  });

  return jsonResponse({ url: accountLink.url });
}

export const config = { path: '/api/stripe-connect-start' };
