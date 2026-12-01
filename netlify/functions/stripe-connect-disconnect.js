import { verifyBusinessMember, getServiceClient, jsonResponse, errorResponse } from './_shared/supabase.js';

/**
 * Disconnect Stripe Connect account from a business.
 * Cancels the platform subscription and removes the account link.
 *
 * POST /api/stripe-connect-disconnect
 */
export default async function handler(req) {
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  const member = await verifyBusinessMember(req);
  if (!member) return errorResponse('Unauthorized', 401);

  const supabase = getServiceClient();

  const { data: biz } = await supabase
    .from('businesses')
    .select('settings')
    .eq('id', member.businessId)
    .single();

  const settings = biz?.settings || {};
  const accountId = settings.stripeAccountId;
  const subscriptionId = settings.stripeSubscriptionId;

  // Cancel subscription if one exists
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (secretKey && subscriptionId) {
    try {
      const Stripe = (await import('stripe')).default;
      const stripe = new Stripe(secretKey);
      await stripe.subscriptions.cancel(subscriptionId);
    } catch (e) {
      console.warn('Failed to cancel subscription (non-fatal):', e.message);
    }
  }

  // Clean up settings
  delete settings.stripeAccountId;
  delete settings.stripeSubscriptionId;
  delete settings.stripeOnboardingComplete;
  settings.stripeEnabled = false;

  await supabase
    .from('businesses')
    .update({ settings })
    .eq('id', member.businessId);

  return jsonResponse({ success: true });
}

export const config = { path: '/api/stripe-connect-disconnect' };
