import {
  getServiceClient, verifyBusinessMember, generateToken, sha256,
  jsonResponse, errorResponse,
} from './_shared/supabase.js';
import { workflowLog } from './_shared/workflowLog.js';

/**
 * Unified quote-sending endpoint for work items (handyman flow).
 *
 * Called by both the admin UI and the AI agent.
 * Generates a secure quote token, updates the work item, and emails the customer.
 *
 * POST /api/send-work-item-quote
 * Body: { workItemId, approvedPrice, message?, expiresInDays? }
 *
 * Auth: Bearer token + x-business-id header (verifyBusinessMember)
 *       OR x-service-key header for agent-to-function calls.
 */
export default async function handler(req) {
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  try {
    const { workItemId, businessId: bodyBusinessId, approvedPrice, message, expiresInDays } = await req.json();

    // Auth: service key (agent) or business member JWT (UI)
    let businessId;
    const serviceKey = req.headers.get('x-service-key');
    const expectedKey = process.env.INTERNAL_SERVICE_KEY;
    if (serviceKey && expectedKey && serviceKey === expectedKey) {
      businessId = bodyBusinessId;
      if (!businessId) return errorResponse('businessId required for service calls');
    } else {
      const bizAuth = await verifyBusinessMember(req);
      if (!bizAuth) return errorResponse('Unauthorized', 401);
      businessId = bizAuth.businessId;
    }

    if (!workItemId || approvedPrice == null) {
      return errorResponse('workItemId and approvedPrice are required');
    }
    if (typeof approvedPrice !== 'number' || approvedPrice <= 0) {
      return errorResponse('approvedPrice must be a positive number');
    }

    const supabase = getServiceClient();

    // Load the work item
    const { data: item, error: itemErr } = await supabase
      .from('work_items')
      .select('id, business_id, title, customer_name, email, price, op_status')
      .eq('id', workItemId)
      .eq('business_id', businessId)
      .single();

    if (itemErr || !item) {
      return errorResponse('Work item not found', 404);
    }

    // Load business settings for CC fee markup
    const { data: biz } = await supabase
      .from('businesses')
      .select('name, settings')
      .eq('id', businessId)
      .single();

    const bizSettings = biz?.settings || {};

    // Apply CC fee markup if enabled (e.g., 3% Stripe processing fee baked into quote)
    let customerPrice = approvedPrice;
    if (bizSettings.ccFeeMarkupEnabled && bizSettings.ccFeeMarkupPercent > 0) {
      const markup = approvedPrice * (bizSettings.ccFeeMarkupPercent / 100);
      customerPrice = Math.round((approvedPrice + markup) * 100) / 100;
    }

    // Generate secure quote token
    const rawToken = generateToken();
    const tokenHash = await sha256(rawToken);
    const now = new Date();
    const expiresAt = new Date(now);
    expiresAt.setDate(expiresAt.getDate() + (expiresInDays || 7));

    // Update work item: price stays as contractor's internal price,
    // quoted_price is what the customer sees (with CC markup if applicable)
    const { error: updateErr } = await supabase
      .from('work_items')
      .update({
        op_status: 'quoted',
        quoted_price: customerPrice,
        price: approvedPrice,
        quote_token_hash: tokenHash,
        quote_expires_at: expiresAt.toISOString(),
        quoted_at: now.toISOString(),
      })
      .eq('id', workItemId)
      .eq('business_id', businessId);

    if (updateErr) {
      console.error('Failed to update work item:', updateErr);
      workflowLog({
        workflow: 'quote_email', step: 'email_accepted', outcome: 'failed',
        workItemId, businessId, error: updateErr.message || updateErr,
      });
      return errorResponse('Failed to update work item', 500);
    }

    const businessName = biz?.name || 'Your contractor';

    // Send the customer email
    const siteUrl = process.env.URL || process.env.SITE_URL || '';
    const quoteUrl = `${siteUrl}/quote/w/${rawToken}`;
    const emailResult = await sendQuoteEmail({
      customerName: item.customer_name,
      customerEmail: item.email,
      title: item.title,
      approvedPrice: customerPrice,
      quoteUrl,
      businessName,
      message,
      expiresAt,
    });

    workflowLog({
      workflow: 'quote_email', step: 'email_accepted',
      outcome: emailResult.ok ? 'ok' : 'failed',
      workItemId, businessId,
      error: emailResult.ok ? null : (emailResult.error || 'Resend did not accept the estimate email.'),
    });
    return jsonResponse({
      success: true,
      quoteToken: rawToken,
      quoteUrl,
      customerPrice,
      ccMarkupApplied: customerPrice !== approvedPrice,
      emailSent: emailResult.ok || false,
      emailError: emailResult.error || null,
    });

  } catch (e) {
    console.error('send-work-item-quote error:', e);
    workflowLog({ workflow: 'quote_email', step: 'email_accepted', outcome: 'failed', error: e });
    return errorResponse('Server error', 500);
  }
}

async function sendQuoteEmail({ customerName, customerEmail, title, approvedPrice, quoteUrl, businessName, message, expiresAt }) {
  const resendKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.RESEND_FROM_EMAIL || 'noreply@myrivet.io';
  if (!resendKey) return { error: 'RESEND_API_KEY not configured' };
  if (!customerEmail) return { error: 'No customer email on file' };

  const firstName = customerName ? customerName.split(' ')[0] : 'there';
  const priceFormatted = `$${Number(approvedPrice).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
  const expDate = expiresAt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

  const messageBlock = message
    ? `<p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 24px;padding:16px;background:#f8f6f1;border-radius:8px;border-left:3px solid #2e7d5a;">${message}</p>`
    : '';

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;background:#fff;color:#1a1a1a;">
      <div style="margin-bottom:28px;">
        <span style="font-size:18px;font-weight:800;letter-spacing:0.02em;color:#2e7d5a;">${businessName}</span>
      </div>
      <h1 style="font-size:20px;font-weight:700;margin:0 0 8px;">Your estimate is ready, ${firstName}!</h1>
      <p style="color:#666;font-size:14px;line-height:1.6;margin:0 0 24px;">
        Here's your estimate for <strong>${title}</strong>.
      </p>
      <div style="background:#f0faf4;border:1px solid #c6e9d4;border-radius:10px;padding:20px 24px;margin-bottom:24px;text-align:center;">
        <div style="color:#666;font-size:12px;margin-bottom:4px;text-transform:uppercase;letter-spacing:0.1em;">Estimated price</div>
        <div style="color:#2e7d5a;font-size:36px;font-weight:900;">${priceFormatted}</div>
      </div>
      ${messageBlock}
      <div style="text-align:center;margin-bottom:24px;">
        <a href="${quoteUrl}" style="display:inline-block;background:#2e7d5a;color:#fff;font-weight:700;font-size:15px;padding:14px 36px;border-radius:10px;text-decoration:none;">
          View Your Estimate
        </a>
      </div>
      <p style="color:#999;font-size:12px;line-height:1.5;text-align:center;">
        This estimate is valid until ${expDate}.<br>
        Reply to this email with any questions.
      </p>
    </div>
  `;

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: `${businessName} <${fromEmail}>`,
        to: [customerEmail],
        subject: `Your estimate is ready - ${title}`,
        html,
      }),
    });
    const data = await res.json();
    return { ok: true, resendId: data.id };
  } catch (e) {
    console.error('Quote email send failed:', e.message);
    return { error: e.message };
  }
}

export const config = { path: '/api/send-work-item-quote' };
