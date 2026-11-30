import { getServiceClient, jsonResponse, errorResponse } from './_shared/supabase.js';

/**
 * Stripe webhook for work item deposit payments.
 * Listens for payment_intent.succeeded and marks the job as approved.
 *
 * Each business can have its own Stripe keys, so we verify the webhook
 * signature using the business's webhook secret from settings.
 *
 * POST /api/stripe-work-item-webhook
 */
export default async function handler(req) {
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  try {
    const body = await req.text();
    const sig = req.headers.get('stripe-signature');
    if (!sig) return errorResponse('Missing stripe-signature', 400);

    // Parse the event without verification first to get the work_item_id,
    // then verify with the business's webhook secret.
    let rawEvent;
    try {
      rawEvent = JSON.parse(body);
    } catch {
      return errorResponse('Invalid JSON', 400);
    }

    if (rawEvent.type !== 'payment_intent.succeeded') {
      // We only care about successful payments
      return jsonResponse({ received: true });
    }

    const pi = rawEvent.data?.object;
    const workItemId = pi?.metadata?.work_item_id;
    const businessId = pi?.metadata?.business_id;

    if (!workItemId || !businessId || pi?.metadata?.type !== 'work_item_deposit') {
      // Not a work item deposit - ignore
      return jsonResponse({ received: true });
    }

    const supabase = getServiceClient();

    // Load business settings to get webhook secret for verification
    const { data: biz } = await supabase
      .from('businesses')
      .select('settings')
      .eq('id', businessId)
      .single();

    const webhookSecret = biz?.settings?.stripeWebhookSecret;
    if (webhookSecret) {
      // Verify the webhook signature
      const Stripe = (await import('stripe')).default;
      const stripe = new Stripe(biz.settings.stripeSecretKey, { apiVersion: '2025-05-28.basil' });
      try {
        stripe.webhooks.constructEvent(body, sig, webhookSecret);
      } catch (err) {
        console.error('Webhook signature verification failed:', err.message);
        return errorResponse('Invalid signature', 400);
      }
    }

    // Mark deposit as confirmed and approve the job
    const now = new Date().toISOString();
    const depositAmount = pi.amount ? pi.amount / 100 : null;

    await supabase
      .from('work_items')
      .update({
        op_status: 'approved',
        customer_accepted_at: now,
        deposit_confirmed_at: now,
        ...(depositAmount && { deposit_amount: depositAmount }),
      })
      .eq('id', Number(workItemId))
      .eq('business_id', businessId);

    console.log(`Deposit confirmed for work item ${workItemId}, business ${businessId}`);

    return jsonResponse({ received: true });
  } catch (e) {
    console.error('stripe-work-item-webhook error:', e);
    return errorResponse('Server error', 500);
  }
}

export const config = { path: '/api/stripe-work-item-webhook' };
