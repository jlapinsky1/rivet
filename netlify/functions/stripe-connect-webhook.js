import { getServiceClient, jsonResponse, errorResponse } from './_shared/supabase.js';
import { getStripeMode } from './_shared/stripe.js';
import { workflowLog } from './_shared/workflowLog.js';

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
  let catalogFailure = null;

  try {
    const body = await req.text();
    const sig = req.headers.get('stripe-signature');
    const Stripe = (await import('stripe')).default;
    const stripe = new Stripe(secretKey);
    const preview = JSON.parse(body);
    const supabase = getServiceClient();

    // Stripe Workbench "thin" destinations send v2.core.event notifications.
    // constructEvent rejects those and Stripe retries them as 400s.
    if (preview?.object === 'v2.core.event') {
      const notification = webhookSecret && sig
        ? stripe.parseEventNotification(body, sig, webhookSecret)
        : preview;
      const accountId = notification.related_object?.type === 'v2.core.account'
        ? notification.related_object.id
        : null;
      if (accountId && String(notification.type || '').includes('account')) {
        await handleAccountUpdated(
          { data: { object: { id: accountId } }, account: accountId },
          supabase,
          secretKey,
        );
      }
      return jsonResponse({ received: true, type: notification.type });
    }

    const event = webhookSecret && sig
      ? stripe.webhooks.constructEvent(body, sig, webhookSecret)
      : preview;

    // --- Account onboarding complete: enable payments ---
    if (event.type === 'account.updated') {
      await handleAccountUpdated(event, supabase, secretKey);
      return jsonResponse({ received: true });
    }

    // --- Deposit or final payment succeeded on connected account ---
    if (event.type === 'payment_intent.succeeded') {
      catalogFailure = paymentCatalog(event);
      await handleDepositSucceeded(event, supabase);
      return jsonResponse({ received: true });
    }

    // Checkout success is the reliable signal for hosted payment links.
    if (event.type === 'checkout.session.completed') {
      catalogFailure = checkoutCatalog(event);
      await handleCheckoutCompleted(event, supabase);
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
    if (catalogFailure) {
      workflowLog({ ...catalogFailure, outcome: 'failed', error: e });
    }
    return errorResponse('Webhook error', 400);
  }
}

function paymentCatalog(event) {
  const metadata = event.data?.object?.metadata || {};
  return catalogForPayment(metadata.type, metadata.work_item_id, metadata.business_id);
}

function checkoutCatalog(event) {
  const metadata = event.data?.object?.metadata || {};
  if (metadata.type !== 'work_item_final_payment') return null;
  return catalogForPayment(metadata.type, metadata.work_item_id, metadata.business_id);
}

function catalogForPayment(type, workItemId, businessId) {
  if (type === 'work_item_deposit') {
    return { workflow: 'deposit', step: 'deposit_paid', workItemId, businessId };
  }
  if (type === 'work_item_final_payment') {
    return { workflow: 'final_payment', step: 'billing_paid', workItemId, businessId };
  }
  return null;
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
async function handleCheckoutCompleted(event, supabase) {
  const session = event.data?.object;
  if (session?.payment_status && session.payment_status !== 'paid') return;
  const workItemId = session?.metadata?.work_item_id;
  const businessId = session?.metadata?.business_id;
  if (!workItemId || !businessId || session?.metadata?.type !== 'work_item_final_payment') return;

  await supabase
    .from('work_items')
    .update({ billing_status: 'paid' })
    .eq('id', Number(workItemId))
    .eq('business_id', businessId);

  workflowLog({
    workflow: 'final_payment', step: 'billing_paid', outcome: 'ok',
    workItemId, businessId,
  });
  console.log(`Checkout paid for work item ${workItemId}, business ${businessId}`);
}

async function handleDepositSucceeded(event, supabase) {
  const pi = event.data?.object;
  const workItemId = pi?.metadata?.work_item_id;
  const businessId = pi?.metadata?.business_id;
  const eventType = pi?.metadata?.type;

  if (!workItemId || !businessId) {
    return;
  }

  if (eventType === 'work_item_final_payment') {
    await supabase
      .from('work_items')
      .update({
        billing_status: 'paid',
      })
      .eq('id', Number(workItemId))
      .eq('business_id', businessId);
    workflowLog({
      workflow: 'final_payment', step: 'billing_paid', outcome: 'ok',
      workItemId, businessId,
    });
    console.log(`Final payment confirmed for work item ${workItemId}, business ${businessId}`);
    return;
  }

  if (eventType !== 'work_item_deposit') {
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

  const { data: item } = await supabase
    .from('work_items')
    .select('id, title, customer_name, quoted_price, price')
    .eq('id', Number(workItemId))
    .eq('business_id', businessId)
    .single();

  await sendQuoteAcceptedNotification(supabase, {
    businessId,
    workItemId: Number(workItemId),
    title: item?.title,
    customerName: item?.customer_name,
    approvedPrice: item?.quoted_price || item?.price || 0,
  });

  workflowLog({
    workflow: 'deposit', step: 'deposit_paid', outcome: 'ok',
    workItemId, businessId,
  });
  console.log(`Deposit confirmed for work item ${workItemId}, business ${businessId}`);
}

async function sendQuoteAcceptedNotification(supabase, { businessId, workItemId, title, customerName, approvedPrice }) {
  try {
    const resendKey = process.env.RESEND_API_KEY;
    if (!resendKey) return;

    const { data: biz } = await supabase
      .from('businesses')
      .select('name, settings, owner_user_id')
      .eq('id', businessId)
      .single();

    const businessName = biz?.name || 'Your business';
    const qfc = biz?.settings?.quoteFormConfig;
    let notifyEmail = qfc?.notifications?.notifyEmail || '';

    if (!notifyEmail && biz?.owner_user_id) {
      const { data: ownerData } = await supabase.auth.admin.getUserById(biz.owner_user_id);
      notifyEmail = ownerData?.user?.email || '';
    }
    if (!notifyEmail) return;

    const fromEmail = process.env.RESEND_FROM_EMAIL || 'noreply@myrivet.io';
    const price = `$${Number(approvedPrice || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
    const adminUrl = `${process.env.URL || process.env.SITE_URL || 'https://myrivet.io'}/admin`;

    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: `${businessName} <${fromEmail}>`,
        to: [notifyEmail],
        subject: `Quote accepted: ${title || 'Work item'}`,
        html: `
          <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111827;">
            <h2 style="margin:0 0 12px;font-size:20px;">Quote accepted</h2>
            <p style="margin:0 0 8px;color:#374151;"><strong>${customerName || 'A customer'}</strong> accepted the quote for <strong>${title || `Work item #${workItemId}`}</strong>.</p>
            <p style="margin:0 0 16px;color:#374151;">Approved amount: <strong>${price}</strong></p>
            <p style="margin:0;">
              <a href="${adminUrl}" style="display:inline-block;background:#2e7d5a;color:#fff;text-decoration:none;padding:10px 16px;border-radius:8px;font-weight:600;">Open Rivet Admin</a>
            </p>
            <p style="margin:14px 0 0;color:#6b7280;font-size:12px;">Work item #${workItemId}</p>
          </div>
        `,
      }),
    });
  } catch (e) {
    console.error('quote accepted notification failed:', e?.message || e);
  }
}

export const config = { path: '/api/stripe-connect-webhook' };
