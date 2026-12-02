import { getServiceClient, sha256, jsonResponse, errorResponse } from './_shared/supabase.js';
import { getStripeMode } from './_shared/stripe.js';
import { workflowLog } from './_shared/workflowLog.js';

/**
 * Accept a work item quote.
 *
 * Two modes:
 *   1. No deposit required: immediately marks the job as approved.
 *   2. Deposit required: creates a Stripe PaymentIntent for the deposit amount.
 *      The job moves to approved only after the webhook confirms payment.
 *
 * POST /api/accept-work-item-quote
 * Body: { token }
 */
export default async function handler(req) {
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  let approvalStep = 'accepted';

  try {
    const { token } = await req.json();
    if (!token) return errorResponse('Token required');

    const tokenHash = await sha256(token);
    const supabase = getServiceClient();

    const { data: item, error: itemErr } = await supabase
      .from('work_items')
      .select(`
        id, business_id, title, customer_name, email, address,
        quoted_price, price, op_status, quote_expires_at,
        deposit_confirmed_at, customer_accepted_at,
        stripe_customer_id, stripe_payment_intent_id
      `)
      .eq('quote_token_hash', tokenHash)
      .single();

    if (itemErr || !item) return errorResponse('Quote not found');

    // Guard: expired
    if (item.quote_expires_at && new Date(item.quote_expires_at) < new Date()) {
      return errorResponse('This quote has expired', 410);
    }

    // Guard: already accepted
    if (item.customer_accepted_at) {
      return jsonResponse({ success: true, alreadyAccepted: true });
    }

    const quotePrice = item.quoted_price || item.price;

    // Load business settings
    const { data: biz } = await supabase
      .from('businesses')
      .select('name, settings')
      .eq('id', item.business_id)
      .single();

    const s = biz?.settings || {};
    const stripeEnabled = !!(s.stripeEnabled && s.stripeAccountId);
    const requireDeposit = !!(stripeEnabled && s.requireDeposit);

    if (!requireDeposit) {
      // Simple acceptance - no payment needed
      await supabase
        .from('work_items')
        .update({
          op_status: 'approved',
          customer_accepted_at: new Date().toISOString(),
        })
        .eq('id', item.id)
        .eq('business_id', item.business_id);

      await sendQuoteAcceptedNotification(supabase, {
        businessId: item.business_id,
        workItemId: item.id,
        title: item.title,
        customerName: item.customer_name,
        approvedPrice: quotePrice,
      });

      workflowLog({
        workflow: 'approval', step: 'accepted', outcome: 'ok',
        workItemId: item.id, businessId: item.business_id,
      });
      return jsonResponse({ success: true, mode: 'accepted' });
    }

    approvalStep = 'deposit_paid';
    // Stripe deposit flow - use platform key with connected account
    const { secretKey: platformKey } = getStripeMode();
    if (!platformKey) return errorResponse('Stripe not configured on platform', 500);
    const Stripe = (await import('stripe')).default;
    const stripe = new Stripe(platformKey);
    const stripeAccount = s.stripeAccountId;

    const depositPercent = s.depositPercent ?? 50;
    const depositCents = Math.floor(Math.round(quotePrice * 100) * depositPercent / 100);

    // Get or create Stripe customer
    let customerId = item.stripe_customer_id;
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: item.email || undefined,
        name: item.customer_name || undefined,
        metadata: { work_item_id: String(item.id) },
      }, { stripeAccount });
      customerId = customer.id;
      await supabase
        .from('work_items')
        .update({ stripe_customer_id: customerId })
        .eq('id', item.id);
    }

    // Reuse existing PaymentIntent if one exists (idempotent)
    if (item.stripe_payment_intent_id) {
      try {
        const existing = await stripe.paymentIntents.retrieve(item.stripe_payment_intent_id, {}, { stripeAccount });
        if (['requires_payment_method', 'requires_confirmation', 'requires_action'].includes(existing.status)) {
          return jsonResponse({
            success: true,
            mode: 'deposit',
            clientSecret: existing.client_secret,
            depositCents,
            totalCents: Math.round(quotePrice * 100),
          });
        }
        // If already succeeded, mark as paid
        if (existing.status === 'succeeded') {
          await markDepositPaid(supabase, item, depositCents);
          await sendQuoteAcceptedNotification(supabase, {
            businessId: item.business_id,
            workItemId: item.id,
            title: item.title,
            customerName: item.customer_name,
            approvedPrice: quotePrice,
          });
          workflowLog({
            workflow: 'deposit', step: 'deposit_paid', outcome: 'ok',
            workItemId: item.id, businessId: item.business_id,
          });
          return jsonResponse({ success: true, mode: 'accepted', depositAlreadyPaid: true });
        }
      } catch {
        // PI not found - create new one
      }
    }

    // Create new PaymentIntent with 1% Rivet platform fee
    const applicationFee = Math.max(1, Math.round(depositCents * 0.01)); // 1% of payment, minimum 1 cent
    const paymentIntent = await stripe.paymentIntents.create({
      amount: depositCents,
      currency: 'usd',
      customer: customerId,
      application_fee_amount: applicationFee,
      description: `Deposit for: ${item.title}`,
      metadata: {
        work_item_id: String(item.id),
        business_id: item.business_id,
        type: 'work_item_deposit',
      },
      automatic_payment_methods: { enabled: true },
    }, { stripeAccount });

    await supabase
      .from('work_items')
      .update({
        stripe_payment_intent_id: paymentIntent.id,
        deposit_amount: depositCents / 100,
      })
      .eq('id', item.id);

    return jsonResponse({
      success: true,
      mode: 'deposit',
      clientSecret: paymentIntent.client_secret,
      depositCents,
      totalCents: Math.round(quotePrice * 100),
    });

  } catch (e) {
    console.error('accept-work-item-quote error:', e);
    workflowLog({
      workflow: approvalStep === 'deposit_paid' ? 'deposit' : 'approval',
      step: approvalStep, outcome: 'failed', error: e,
    });
    return errorResponse('Server error', 500);
  }
}

async function markDepositPaid(supabase, item, depositCents) {
  await supabase
    .from('work_items')
    .update({
      op_status: 'approved',
      customer_accepted_at: new Date().toISOString(),
      deposit_confirmed_at: new Date().toISOString(),
      deposit_amount: depositCents / 100,
    })
    .eq('id', item.id)
    .eq('business_id', item.business_id);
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
        subject: `Quote accepted: ${title}`,
        html: `
          <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111827;">
            <h2 style="margin:0 0 12px;font-size:20px;">Quote accepted</h2>
            <p style="margin:0 0 8px;color:#374151;"><strong>${customerName || 'A customer'}</strong> accepted the quote for <strong>${title}</strong>.</p>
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

export const config = { path: '/api/accept-work-item-quote' };
