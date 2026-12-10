import {
  getServiceClient, checkRateLimit, getClientIp,
} from './_shared/supabase.js';
import {
  handleSupportRequest, ownerAllowlist, supportResponse,
} from './_shared/supportAccess.js';

/**
 * GET  /api/support-access          list customer accounts
 * POST /api/support-access          { businessId } → one-time sign-in token
 *
 * Only emails in RIVET_OWNER_EMAILS can call this. The token is not emailed.
 */
export default async function handler(req) {
  try {
    const supabase = getServiceClient();
    return await handleSupportRequest(req, {
      supabase,
      allowlist: ownerAllowlist(),
      clientIp: getClientIp(req),
      checkRateLimit: (key, endpoint, windowSeconds, maxRequests) => (
        checkRateLimit(supabase, key, endpoint, windowSeconds, maxRequests)
      ),
    });
  } catch (err) {
    console.error('support-access error:', `${err?.message || err}`.replace(/\s+/g, ' ').slice(0, 180));
    return supportResponse({ error: 'Could not open accounts.' }, 500);
  }
}

export const config = { path: '/api/support-access' };
