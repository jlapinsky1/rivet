import { verifyBusinessMember, jsonResponse, errorResponse } from './_shared/supabase.js';

/**
 * Start Stripe Connect OAuth flow.
 * Returns the Stripe-hosted onboarding URL for the contractor to authorize.
 *
 * GET /api/stripe-connect-start
 */
export default async function handler(req) {
  if (req.method !== 'GET') return errorResponse('Method not allowed', 405);

  const member = await verifyBusinessMember(req);
  if (!member) return errorResponse('Unauthorized', 401);

  const clientId = process.env.STRIPE_CONNECT_CLIENT_ID;
  if (!clientId) return errorResponse('Stripe Connect not configured', 500);

  const siteUrl = process.env.URL || process.env.SITE_URL || 'http://localhost:8888';
  const redirectUri = `${siteUrl}/api/stripe-connect-callback`;

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    scope: 'read_write',
    redirect_uri: redirectUri,
    state: member.businessId,
    'stripe_user[business_type]': 'individual',
  });

  const url = `https://connect.stripe.com/oauth/authorize?${params}`;
  return jsonResponse({ url });
}

export const config = { path: '/api/stripe-connect-start' };
