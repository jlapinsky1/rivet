import { getServiceClient, jsonResponse, errorResponse } from './_shared/supabase.js';
import { getStripeMode } from './_shared/stripe.js';

/**
 * Platform-level Stripe webhook for Connect events.
 *
 * Handles:
 *   - account.updated
 *     → enables payments when onboarding completes, creates platform Customer
 *   - payment_intent.succeeded (connected account deposits)
 *     → marks work item deposit as confirmed
 *   - invoice.payment_succeeded
 *     → logs platform minimum fee invoice payments
 *
 * POST /api/stripe-connect-webhook
 */
export default async function handler(req) {
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  const { secretKey } = getStripeMode();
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

    // --- Account onboarding complete: enable payments ---
    if (event.type === 'account.updated') {
      await handleAccountUpdated(event, supabase, secretKey);
      return jsonResponse({ received: true });
    }

    // --- Deposit payment succeeded on connected account ---
    if (event.type === 'payment_intent.succeeded') {
      await handleDepositSucceeded(event, supabase);
      return jsonResponse({ received: true });
    }

    // --- Platform minimum fee invoice paid ---
    if (event.type === 'invoice.payment_succeeded') {
      console.log('Platform invoice paid:', event.data?.object?.id);
      return jsonResponse({ received: true });
    }

    return jsonResponse({ received: true });
  } catch (e) {
    console.error('stripe-connect-webhook error:', e);
    return errorResponse('Webhook error', 400);
  }
}

/**
 * When a connected account's onboarding completes,
 * enable Stripe for the business and create a platform Customer for invoicing.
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
    const account = await stripe.accounts.retrieve(accountId);
    isActive = account.charges_enabled && account.details_submitted;
  } catch (e2) {
    console.error('Failed to check account status:', e2.message);
    return;
  }

  if (!isActive) return;

  // Enable Stripe for this business
  settings.stripeEnabled = true;
  settings.stripeOnboardingComplete = true;

  // Create a platform Customer for this business (used for monthly minimum invoicing)
  if (!settings.platformCustomerId) {
    try {
      const customer = await stripe.customers.create({
        email: settings.email || undefined,
        name: biz?.name || 'Rivet Contractor',
        metadata: {
          business_id: biz.id,
          stripe_account_id: accountId,
        },
      });
      settings.platformCustomerId = customer.id;
      console.log(`Created platform customer ${customer.id} for account ${accountId}`);
    } catch (e) {
      console.error('Failed to create platform customer:', e.message);
      // Non-fatal: reconciliation function will create it later
    }
  }

  await supabase
    .from('businesses')
    .update({ settings })
    .eq('id', biz.id);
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
