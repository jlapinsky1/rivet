import { getServiceClient, sha256, jsonResponse, errorResponse } from './_shared/supabase.js';
import { getStripeMode } from './_shared/stripe.js';
import { workflowLog } from './_shared/workflowLog.js';

/**
 * Look up a work item quote by token.
 * Returns a customer-safe DTO with job details, price, and payment config.
 * Never exposes Stripe secret keys or internal fields to the client.
 *
 * GET /api/work-item-quote?token=<rawToken>
 */
export default async function handler(req) {
  if (req.method !== 'GET') return errorResponse('Method not allowed', 405);

  try {
    const url = new URL(req.url, 'http://localhost');
    const token = url.searchParams.get('token');
    if (!token) return errorResponse('Unable to process this request');

    const tokenHash = await sha256(token);
    const supabase = getServiceClient();

    const { data: item, error: itemErr } = await supabase
      .from('work_items')
      .select(`
        id, title, description, customer_name, address, location,
        price, quoted_price, op_status, preferred_date,
        quote_expires_at, quoted_at, business_id,
        deposit_confirmed_at, customer_accepted_at,
        stripe_payment_intent_id, deposit_amount
      `)
      .eq('quote_token_hash', tokenHash)
      .single();

    if (itemErr || !item) {
      return errorResponse('Unable to process this request');
    }

    const isExpired = item.quote_expires_at && new Date(item.quote_expires_at) < new Date();

    // Load business name + settings in one query
    const { data: biz } = await supabase
      .from('businesses')
      .select('name, settings')
      .eq('id', item.business_id)
      .single();

    const s = biz?.settings || {};
    const stripeEnabled = !!(s.stripeEnabled && s.stripeAccountId);

    if (item.stripe_payment_intent_id && !item.deposit_confirmed_at && s.stripeAccountId) {
      try {
        const { secretKey } = getStripeMode();
        const Stripe = (await import('stripe')).default;
        const stripe = new Stripe(secretKey);
        const pi = await stripe.paymentIntents.retrieve(
          item.stripe_payment_intent_id,
          {},
          { stripeAccount: s.stripeAccountId },
        );
        if (pi.status === 'succeeded') {
          const now = new Date().toISOString();
          const { error: markErr } = await supabase
            .from('work_items')
            .update({
              op_status: 'approved',
              customer_accepted_at: item.customer_accepted_at || now,
              deposit_confirmed_at: now,
              deposit_amount: pi.amount ? pi.amount / 100 : item.deposit_amount,
            })
            .eq('id', item.id)
            .eq('business_id', item.business_id);
          if (markErr) throw markErr;
          item.op_status = 'approved';
          item.customer_accepted_at = item.customer_accepted_at || now;
          item.deposit_confirmed_at = now;
        }
      } catch (e) {
        console.error('deposit reconcile failed:', e.message);
        workflowLog({
          workflow: 'deposit', step: 'deposit_paid', outcome: 'failed',
          workItemId: item.id, businessId: item.business_id, error: e,
        });
      }
    }
    const requireDeposit = !!(stripeEnabled && s.requireDeposit);
    const depositPercent = s.depositPercent ?? 50;

    // Platform publishable key for Stripe Elements on the customer page
    const { publishableKey } = getStripeMode();
    const stripePk = stripeEnabled ? (publishableKey || null) : null;

    workflowLog({
      workflow: 'quote_page', step: 'page_rendered', outcome: 'ok',
      workItemId: item.id, businessId: item.business_id,
    });
    return jsonResponse({
      workItem: {
        id: item.id,
        title: item.title,
        description: item.description,
        customerName: item.customer_name,
        address: item.address,
        location: item.location,
        price: item.quoted_price || item.price,
        preferredDate: item.preferred_date,
        status: item.op_status,
      },
      quote: {
        expiresAt: item.quote_expires_at,
        quotedAt: item.quoted_at,
        isExpired,
        accepted: !!item.customer_accepted_at,
      },
      business: {
        name: biz?.name || 'Your contractor',
      },
      deposit: {
        required: requireDeposit,
        percent: depositPercent,
        alreadyPaid: !!item.deposit_confirmed_at,
        stripePublishableKey: stripePk,
        stripeAccountId: stripeEnabled ? s.stripeAccountId : null,
      },
    });
  } catch (e) {
    console.error('get-work-item-quote error:', e);
    workflowLog({ workflow: 'quote_page', step: 'page_rendered', outcome: 'failed', error: e });
    return errorResponse('Server error', 500);
  }
}

export const config = { path: '/api/work-item-quote' };
