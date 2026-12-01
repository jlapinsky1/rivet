import { jsonResponse } from './_shared/supabase.js';

/**
 * Stripe configuration health check.
 * Validates all required env vars exist and Stripe API keys work.
 * Does NOT expose key values - only reports pass/fail per check.
 *
 * GET /api/stripe-health
 */
export default async function handler(req) {
  if (req.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const checks = {};
  let allPassed = true;

  // 1. Check env vars exist
  const requiredVars = {
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
    STRIPE_PUBLISHABLE_KEY: process.env.STRIPE_PUBLISHABLE_KEY,
    STRIPE_PRICE_ID: process.env.STRIPE_PRICE_ID,
    INTERNAL_SERVICE_KEY: process.env.INTERNAL_SERVICE_KEY,
  };

  const optionalVars = {
    STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
  };

  for (const [name, value] of Object.entries(requiredVars)) {
    const present = !!value;
    checks[name] = present ? 'ok' : 'MISSING';
    if (!present) allPassed = false;
  }

  for (const [name, value] of Object.entries(optionalVars)) {
    checks[name] = value ? 'ok' : 'not set (optional)';
  }

  // 2. Validate key prefixes
  const sk = process.env.STRIPE_SECRET_KEY || '';
  if (sk && !sk.startsWith('sk_') && !sk.startsWith('rk_')) {
    checks.STRIPE_SECRET_KEY = 'INVALID PREFIX (expected sk_ or rk_)';
    allPassed = false;
  }

  const pk = process.env.STRIPE_PUBLISHABLE_KEY || '';
  if (pk && !pk.startsWith('pk_')) {
    checks.STRIPE_PUBLISHABLE_KEY = 'INVALID PREFIX (expected pk_)';
    allPassed = false;
  }

  // 3. Check key environment matches (both test or both live)
  if (sk && pk) {
    const skEnv = sk.includes('_test_') ? 'test' : sk.includes('_live_') ? 'live' : 'unknown';
    const pkEnv = pk.includes('_test_') ? 'test' : pk.includes('_live_') ? 'live' : 'unknown';
    if (skEnv !== pkEnv && skEnv !== 'unknown' && pkEnv !== 'unknown') {
      checks.key_environment_match = `MISMATCH (secret=${skEnv}, publishable=${pkEnv})`;
      allPassed = false;
    } else {
      checks.key_environment = skEnv;
    }
  }

  // 4. Test Stripe API connectivity
  if (sk) {
    try {
      const Stripe = (await import('stripe')).default;
      const stripe = new Stripe(sk);

      // Simple API call to verify key works
      const balance = await stripe.balance.retrieve();
      checks.stripe_api = 'ok';

      // Verify the price ID exists
      const priceId = process.env.STRIPE_PRICE_ID;
      if (priceId) {
        try {
          const price = await stripe.prices.retrieve(priceId);
          checks.price_lookup = `ok (${price.nickname || price.product}, $${(price.unit_amount / 100).toFixed(2)}/${price.recurring?.interval || 'one-time'})`;
        } catch (e) {
          checks.price_lookup = `FAILED: ${e.message}`;
          allPassed = false;
        }
      }

      // Check Connect is enabled by listing accounts (limit 1)
      try {
        await stripe.accounts.list({ limit: 1 });
        checks.stripe_connect = 'ok';
      } catch (e) {
        checks.stripe_connect = `FAILED: ${e.message}`;
        allPassed = false;
      }
    } catch (e) {
      checks.stripe_api = `FAILED: ${e.message}`;
      allPassed = false;
    }
  }

  // 5. Check Supabase connectivity
  try {
    const { getServiceClient } = await import('./_shared/supabase.js');
    const supabase = getServiceClient();
    const { error } = await supabase.from('businesses').select('id').limit(1);
    checks.supabase = error ? `FAILED: ${error.message}` : 'ok';
    if (error) allPassed = false;
  } catch (e) {
    checks.supabase = `FAILED: ${e.message}`;
    allPassed = false;
  }

  return jsonResponse({
    status: allPassed ? 'healthy' : 'unhealthy',
    checks,
    timestamp: new Date().toISOString(),
  }, allPassed ? 200 : 503);
}

export const config = { path: '/api/stripe-health' };
