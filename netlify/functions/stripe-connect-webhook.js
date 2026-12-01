import { getServiceClient, jsonResponse, errorResponse } from './_shared/supabase.js';

/**
 * Platform-level Stripe webhook for Connect events.
 *
 * Handles:
 *   - v2.core.account.capability_status_updated
 *     → enables payments + creates the $99/month platform subscription
 *   - invoice.payment_succeeded
 *     → confirms subscription is active
 *   - payment_intent.succeeded (connected account deposits)
 *     → marks work item deposit as confirmed
 *
 * POST /api/stripe-connect-webhook
 */
export default async function handler(req) {
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  const secretKey = process.env.STRIPE_SECRET_KEY;
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  try {
    const body = await req.text();
    const sig = req.headers.get('stripe-signature');

    let event;
    if (webhookSecret && sig) {
      const Stripe = (await import('stripe')).default;
      const stripe = new Stripe(secretKey);
      event = stripe.webhooks.constructEvent(body, sig, webhookSecret);
    } else {
      event = JSON.parse(body);
    }

    const supabase = getServiceClient();

    // --- Capability activated: enable payments + start subscription ---
    if (event.type === 'v2.core.account.capability_status_updated'
        || event.type === 'account.updated') {
      await handleAccountUpdated(event, supabase, secretKey);
      return jsonResponse({ received: true });
    }

    // --- Deposit payment succeeded on connected account ---
    if (event.type === 'payment_intent.succeeded') {
      await handleDepositSucceeded(event, supabase);
      return jsonResponse({ received: true });
    }

    // --- Subscription invoice paid ---
    if (event.type === 'invoice.payment_succeeded') {
      console.log('Subscription invoice paid:', event.data?.object?.id);
      return jsonResponse({ received: true });
    }

    return jsonResponse({ received: true });
  } catch (e) {
    console.error('stripe-connect-webhook error:', e);
    return errorResponse('Webhook error', 400);
  }
}

/**
 * When a connected account's capabilities become active,
 * enable Stripe for the business and create the platform subscription.
 */
async function handleAccountUpdated(event, supabase, secretKey) {
  // Extract account ID depending on event format
  const accountId = event.data?.object?.id || event.account;
  if (!accountId) return;

  // Find the business with this Stripe account
  const { data: businesses } = await supabase
    .from('businesses')
    .select('id, settings')
    .filter('settings->>stripeAccountId', 'eq', accountId);

  if (!businesses?.length) return;
  const biz = businesses[0];
  const settings = biz.settings || {};

  // Check if card_payments is now active
  const Stripe = (await import('stripe')).default;
  const stripe = new Stripe(secretKey);

  let isActive = false;
  try {
    const account = await stripe.v2.core.accounts.retrieve(accountId);
    isActive = account.configuration?.merchant?.capabilities?.card_payments?.status === 'active';
  } catch {
    // Fall back to v1 account check
    try {
      const account = await stripe.accounts.retrieve(accountId);
      isActive = account.charges_enabled;
    } catch (e2) {
      console.error('Failed to check account status:', e2.message);
      return;
    }
  }

  if (!isActive) return;

  // Enable Stripe for this business
  settings.stripeEnabled = true;
  settings.stripeOnboardingComplete = true;

  // Create subscription if one doesn't exist yet
  if (!settings.stripeSubscriptionId) {
    try {
      const sub = await createPlatformSubscription(stripe, accountId);
      settings.stripeSubscriptionId = sub.id;
      console.log(`Created subscription ${sub.id} for account ${accountId}`);
    } catch (e) {
      console.error('Failed to create subscription:', e.message);
      // Non-fatal: payments still work, subscription can be retried
    }
  }

  await supabase
    .from('businesses')
    .update({ settings })
    .eq('id', biz.id);
}

/**
 * Create the $99/month Rivet platform subscription.
 * Charged from the connected account's Stripe balance.
 */
async function createPlatformSubscription(stripe, accountId) {
  const priceId = process.env.STRIPE_PRICE_ID || 'price_1Uhqyp4u44EU974kfAIjnLMG';

  // Create a SetupIntent to attach a stripe_balance payment method
  const setupIntent = await stripe.setupIntents.create({
    customer_account: accountId,
    payment_method_data: { type: 'stripe_balance' },
    confirm: true,
    usage: 'off_session',
  });

  // Create the subscription
  const subscription = await stripe.subscriptions.create({
    customer_account: accountId,
    default_payment_method: setupIntent.payment_method,
    items: [{ price: priceId, quantity: 1 }],
    payment_settings: {
      payment_method_types: ['stripe_balance'],
    },
  });

  return subscription;
}

/**
 * Handle deposit payment confirmation for work items.
 */
async function handleDepositSucceeded(event, supabase) {
  const pi = event.data?.object;
  const workItemId = pi?.metadata?.work_item_id;
  const businessId = pi?.metadata?.business_id;

  if (!workItemId || !businessId || pi?.metadata?.type !== 'work_item_deposit') {
    return; // Not a work item deposit
  }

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
}

export const config = { path: '/api/stripe-connect-webhook' };
