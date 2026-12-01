import { verifyBusinessMember, getServiceClient, jsonResponse, errorResponse } from './_shared/supabase.js';

/**
 * Disconnect Stripe Connect account from a business.
 * Removes the account link. Platform customer is kept for final invoicing.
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
  // Clean up settings (keep platformCustomerId for final invoice settlement)
  delete settings.stripeAccountId;
  delete settings.stripeOnboardingComplete;
  settings.stripeEnabled = false;

  await supabase
    .from('businesses')
    .update({ settings })
    .eq('id', member.businessId);

  return jsonResponse({ success: true });
}

export const config = { path: '/api/stripe-connect-disconnect' };
