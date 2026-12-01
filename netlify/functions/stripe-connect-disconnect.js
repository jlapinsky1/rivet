import { verifyBusinessMember, getServiceClient, jsonResponse, errorResponse } from './_shared/supabase.js';

/**
 * Disconnect Stripe Connect account from a business.
 * Removes the stripeAccountId from business settings.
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
  delete settings.stripeAccountId;
  settings.stripeEnabled = false;

  await supabase
    .from('businesses')
    .update({ settings })
    .eq('id', member.businessId);

  // Optionally deauthorize on Stripe's side
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (secretKey && biz?.settings?.stripeAccountId) {
    try {
      const Stripe = (await import('stripe')).default;
      const stripe = new Stripe(secretKey);
      await stripe.oauth.deauthorize({
        client_id: process.env.STRIPE_CONNECT_CLIENT_ID,
        stripe_user_id: biz.settings.stripeAccountId,
      });
    } catch (e) {
      // Non-fatal - account is already disconnected on our side
      console.warn('Stripe deauthorize failed (non-fatal):', e.message);
    }
  }

  return jsonResponse({ success: true });
}

export const config = { path: '/api/stripe-connect-disconnect' };
