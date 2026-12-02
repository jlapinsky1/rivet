import { getServiceClient, verifyBusinessMember, jsonResponse, errorResponse } from './_shared/supabase.js';
import { getStripeMode } from './_shared/stripe.js';
import { workflowLog } from './_shared/workflowLog.js';

/**
 * Request customer payment for a work_item without requiring a deposit flow.
 * Creates a Stripe Checkout session on the connected account with a 1% platform fee,
 * then emails the customer a payment link.
 *
 * POST /api/request-work-item-payment
 * Body: { workItemId, amount? }
 */
export default async function handler(req) {
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  try {
    const bizAuth = await verifyBusinessMember(req);
    if (!bizAuth) return errorResponse('Unauthorized', 401);
    const businessId = bizAuth.businessId;

    const { workItemId, amount } = await req.json();
    if (!workItemId) return errorResponse('workItemId is required');

    const supabase = getServiceClient();

    const { data: item, error: itemErr } = await supabase
      .from('work_items')
      .select('id, business_id, title, customer_name, email, quoted_price, price, op_status, stripe_customer_id, deposit_amount, deposit_confirmed_at')
      .eq('id', workItemId)
      .eq('business_id', businessId)
      .single();

    if (itemErr || !item) return errorResponse('Work item not found', 404);
    if (!item.email) return errorResponse('Customer email is required before requesting payment', 422);
    if (item.op_status === 'declined') return errorResponse('Cannot request payment for a declined job', 409);

    const { data: biz } = await supabase
      .from('businesses')
      .select('name, settings')
      .eq('id', businessId)
      .single();

    const settings = biz?.settings || {};
    if (!settings.stripeEnabled || !settings.stripeAccountId) {
      return errorResponse('Stripe Connect is not enabled for this business', 409);
    }

    const totalCents = Math.round(Number(item.quoted_price ?? item.price) * 100);
    const depositCents = item.deposit_confirmed_at
      ? Math.round(Number(item.deposit_amount || 0) * 100)
      : 0;
    let amountCents = depositCents > 0
      ? totalCents - depositCents
      : Math.round(Number(amount ?? item.quoted_price ?? item.price) * 100);
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      return errorResponse(depositCents > 0
        ? 'Nothing left to invoice. The deposit covers this job.'
        : 'A valid positive amount is required', 422);
    }
    const applicationFee = Math.max(1, Math.round(amountCents * 0.01));

    const { secretKey } = getStripeMode();
    if (!secretKey) return errorResponse('Stripe is not configured', 500);
    const Stripe = (await import('stripe')).default;
    const stripe = new Stripe(secretKey);
    const stripeAccount = settings.stripeAccountId;

    let customerId = item.stripe_customer_id;
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: item.email || undefined,
        name: item.customer_name || undefined,
        metadata: {
          business_id: String(businessId),
          work_item_id: String(item.id),
        },
      }, { stripeAccount });
      customerId = customer.id;
      await supabase
        .from('work_items')
        .update({ stripe_customer_id: customerId })
        .eq('id', item.id)
        .eq('business_id', businessId);
    }

    const siteUrl = process.env.URL || process.env.SITE_URL || 'https://myrivet.io';
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      customer: customerId,
      success_url: `${siteUrl}/quote-payment-success?workItemId=${item.id}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${siteUrl}/admin?payment=cancelled`,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'usd',
            unit_amount: amountCents,
            product_data: {
              name: depositCents > 0 ? `${item.title || 'Service'} — remaining balance` : (item.title || 'Service payment'),
              description: depositCents > 0
                ? `Remaining balance after your deposit. ${biz?.name || 'Your contractor'}`
                : `Payment for ${biz?.name || 'your service contractor'}`,
            },
          },
        },
      ],
      payment_intent_data: {
        application_fee_amount: applicationFee,
        metadata: {
          type: 'work_item_final_payment',
          work_item_id: String(item.id),
          business_id: String(businessId),
        },
      },
      metadata: {
        type: 'work_item_final_payment',
        work_item_id: String(item.id),
        business_id: String(businessId),
      },
    }, { stripeAccount });

    await supabase
      .from('work_items')
      .update({
        billing_status: 'payment_pending',
      })
      .eq('id', item.id)
      .eq('business_id', businessId);

    const businessName = biz?.name || 'Your contractor';
    const fromEmail = process.env.RESEND_FROM_EMAIL || 'noreply@myrivet.io';
    const resendKey = process.env.RESEND_API_KEY;
    const paymentFormatted = `$${(amountCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    let emailSent = false;
    if (resendKey && session.url) {
      const firstName = item.customer_name ? item.customer_name.split(' ')[0] : 'there';
      const emailResp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: `${businessName} <${fromEmail}>`,
          to: [item.email],
          subject: `Payment link: ${item.title}`,
          html: `
            <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#111827;">
              <h1 style="font-size:22px;margin:0 0 10px;">Payment request</h1>
              <p style="font-size:15px;line-height:1.6;color:#374151;margin:0 0 16px;">Hi ${firstName}, your payment link is ready for <strong>${item.title}</strong>.</p>
              <div style="background:#f3f4f6;border-radius:10px;padding:14px 16px;margin:0 0 18px;">
                <div style="font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#6b7280;">${depositCents > 0 ? 'Remaining balance' : 'Amount due'}</div>
                <div style="font-size:30px;font-weight:800;color:#111827;">${paymentFormatted}</div>
              </div>
              <p style="margin:0 0 18px;">
                <a href="${session.url}" style="display:inline-block;background:#2e7d5a;color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:700;">Pay securely</a>
              </p>
              <p style="font-size:13px;color:#6b7280;line-height:1.5;margin:0;">If you have any questions, reply to this email and we'll help right away.</p>
            </div>
          `,
        }),
      });
      emailSent = emailResp.ok;
    }

    const billedFullQuote = depositCents > 0 && amountCents >= totalCents;
    workflowLog({
      workflow: 'remaining_invoice', step: 'balance_emailed',
      outcome: emailSent && !billedFullQuote ? 'ok' : 'failed',
      workItemId: item.id, businessId,
      error: billedFullQuote
        ? 'The invoice amount is the full quote after a deposit.'
        : (emailSent ? null : 'The remaining-balance email did not send.'),
    });
    return jsonResponse({
      success: true,
      checkoutUrl: session.url,
      amountCents,
      applicationFeeCents: applicationFee,
      emailSent,
    });
  } catch (e) {
    console.error('request-work-item-payment error:', e);
    workflowLog({ workflow: 'remaining_invoice', step: 'balance_emailed', outcome: 'failed', error: e });
    return errorResponse('Server error', 500);
  }
}

export const config = { path: '/api/request-work-item-payment' };
