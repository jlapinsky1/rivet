import {
  getServiceClient, getClientIp, checkRateLimit,
  jsonResponse, errorResponse,
} from './_shared/supabase.js';
import { workflowLog } from './_shared/workflowLog.js';
import { evaluateZip, loadServiceAreaConfig } from './_shared/serviceArea.js';
import { NEW_QUOTE_REQUEST_EVENT, trackContractorEvent } from './_shared/pushEngage.js';

export default async function handler(req) {
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  try {
    const body = await req.json();
    const ip = getClientIp(req);
    const supabase = getServiceClient();

    // Rate limit: 20 bookings per IP per hour
    const allowed = await checkRateLimit(supabase, ip, 'create-booking', 3600, 20);
    if (!allowed) {
      return errorResponse('Too many submissions. Please wait.', 429);
    }

    // Validate required fields
    const { sessionId, idempotencyKey, customerName, customerPhone, address, city, zip, fullAddress } = body;
    if (!sessionId || !idempotencyKey || !customerName || !customerPhone || !address || !city || !zip || !fullAddress) {
      return errorResponse('Missing required fields');
    }
    // Optional test-run tag - stored alongside booking for scoped cleanup in test environments
    const testRunId = body.testRunId || null;

    // Server-side service-area enforcement (cannot be bypassed by the client).
    // Fail-closed: infrastructure errors block the booking rather than allowing unknown ZIPs.
    // The 'unconfigured' reason (intentionally empty lists) is the only permitted pass-through.
    try {
      const saConfig = await loadServiceAreaConfig();
      const serviceAreaResult = evaluateZip(zip, saConfig);
      if (!serviceAreaResult.serviceable) {
        return errorResponse('Address is outside the service area', 422);
      }
    } catch {
      return errorResponse('Service area check unavailable. Please try again shortly.', 503);
    }

    // Idempotency: return existing booking if key already used
    const { data: existing } = await supabase
      .from('bookings')
      .select('id')
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();

    if (existing) {
      return jsonResponse({ bookingId: existing.id, idempotent: true });
    }

    // Atomically consume upload session (conditional update returns 0 rows if already consumed)
    const { data: consumed, error: consumeErr } = await supabase
      .from('upload_sessions')
      .update({ status: 'consumed' })
      .eq('id', sessionId)
      .eq('status', 'active')
      .select('id')
      .maybeSingle();

    if (consumeErr || !consumed) {
      return errorResponse('Upload session is invalid, already used, or expired');
    }

    // Check expiration (status was active, but may have passed expiry)
    const { data: session } = await supabase
      .from('upload_sessions')
      .select('expires_at')
      .eq('id', sessionId)
      .single();

    if (session && new Date(session.expires_at) < new Date()) {
      // Roll back consumption
      await supabase.from('upload_sessions').update({ status: 'expired' }).eq('id', sessionId);
      return errorResponse('Upload session has expired. Please start over.');
    }

    // Get photos from session
    const { data: sessionPhotos } = await supabase
      .from('session_photos')
      .select('storage_path, file_name, content_type, size_bytes, sort_order')
      .eq('session_id', sessionId)
      .order('sort_order');

    // Resolve business_id: try session first, fall back to slug
    let businessId;
    const { data: sessionBiz } = await supabase
      .from('upload_sessions')
      .select('business_id')
      .eq('id', sessionId)
      .single();
    businessId = sessionBiz?.business_id;

    if (!businessId && body.businessSlug) {
      const { data: biz } = await supabase
        .from('businesses')
        .select('id')
        .eq('slug', body.businessSlug)
        .single();
      businessId = biz?.id;
    }

    if (!businessId) {
      // Last resort: first business
      const { data: biz } = await supabase
        .from('businesses')
        .select('id')
        .order('created_at', { ascending: true })
        .limit(1)
        .single();
      businessId = biz?.id;
    }

    // Create booking
    const bookingRow = {
      customer_name: customerName,
      customer_phone: customerPhone,
      customer_email: body.customerEmail || null,
      address,
      city,
      state: body.state || null,
      zip,
      full_address: fullAddress,
      quantity: body.quantity || null,
      access_type: body.accessType || null,
      stairs: body.stairs || null,
      elevator: body.elevator || null,
      description: body.description || null,
      detected_items: body.detectedItems || [],
      ai_detected_items: body.aiDetectedItems || [],
      photo_count: sessionPhotos?.length || 0,
      preferred_date: body.preferredDate || null,
      second_choice_date: body.secondChoiceDate || null,
      time_preference: body.timePreference || null,
      upload_session_id: sessionId,
      idempotency_key: idempotencyKey,
      test_run_id: testRunId,
    };

    // Try with business_id; fall back without if column doesn't exist
    let booking, bookingErr;
    if (businessId) {
      ({ data: booking, error: bookingErr } = await supabase
        .from('bookings')
        .insert({ ...bookingRow, business_id: businessId })
        .select('id')
        .single());

      if (bookingErr && bookingErr.message?.includes('business_id')) {
        ({ data: booking, error: bookingErr } = await supabase
          .from('bookings')
          .insert(bookingRow)
          .select('id')
          .single());
      }
    } else {
      ({ data: booking, error: bookingErr } = await supabase
        .from('bookings')
        .insert(bookingRow)
        .select('id')
        .single());
    }

    if (bookingErr) {
      console.error('Booking creation error:', bookingErr);
      workflowLog({
        workflow: 'request', step: 'booking_stored', outcome: 'failed', businessId,
        email: body.customerEmail || null, error: bookingErr.message || bookingErr,
      });
      if (bookingErr.code === '23505' && bookingErr.message?.includes('idempotency_key')) {
        const { data: retry } = await supabase
          .from('bookings')
          .select('id')
          .eq('idempotency_key', idempotencyKey)
          .single();
        if (retry) return jsonResponse({ bookingId: retry.id, idempotent: true });
      }
      return errorResponse('Failed to create booking', 500);
    }

    workflowLog({
      workflow: 'request', step: 'booking_stored', outcome: 'ok', businessId,
      email: body.customerEmail || null,
    });

    // Link session photos to booking
    if (sessionPhotos?.length > 0) {
      const photoRecords = sessionPhotos.map(p => ({
        booking_id: booking.id,
        storage_path: p.storage_path,
        file_name: p.file_name,
        content_type: p.content_type,
        size_bytes: p.size_bytes,
        sort_order: p.sort_order,
      }));

      const { error: linkErr } = await supabase
        .from('booking_photos')
        .insert(photoRecords);

      if (linkErr) {
        console.error('Photo linking error:', linkErr);
      }
    }

    // Set consumed_by_booking reference
    await supabase
      .from('upload_sessions')
      .update({ consumed_by_booking: booking.id })
      .eq('id', sessionId);

    // Audit log
    await supabase.from('audit_log').insert({
      booking_id: booking.id,
      business_id: businessId,
      event_type: 'booking_created',
      metadata: {
        ip_address: ip,
        session_id: sessionId,
        photo_count: sessionPhotos?.length || 0,
      },
    });

    // Contractor identity for both request emails. Both send from noreply@myrivet.io.
    let businessName = 'Your contractor';
    let bizRow = null;
    if (businessId) {
      const { data } = await supabase
        .from('businesses')
        .select('name, settings, owner_user_id')
        .eq('id', businessId)
        .single();
      bizRow = data;
      if (data?.name) businessName = data.name;
    }
    const branding = bizRow?.settings?.quoteFormConfig?.branding || {};
    const accent = /^#[0-9a-fA-F]{6}$/.test(branding.accentColor || '') ? branding.accentColor : '#2e7d5a';
    const tagline = String(branding.tagline || '').trim();
    const phone = String(branding.phone || '').trim();
    const fromAddress = `${mailDisplayName(businessName)} <noreply@myrivet.io>`;

    // Send confirmation email if customer provided an email address
    const customerEmail = body.customerEmail;
    if (customerEmail) {
      const resendKey = process.env.RESEND_API_KEY;
      const confirmationCode = `#${booking.id.slice(0, 8).toUpperCase()}`;
      const firstName = body.customerName ? body.customerName.split(' ')[0] : '';

      if (resendKey) {
        const confirmResp = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${resendKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: fromAddress,
            to: [customerEmail],
            subject: `Request received – ${confirmationCode}`,
            html: requestReceivedEmail({
              businessName, tagline, phone, accent, firstName, confirmationCode,
            }),
          }),
        }).catch(err => {
          console.error('Confirmation email failed (non-fatal):', err.message);
          return null;
        });
        workflowLog({
          workflow: 'request', step: 'customer_confirmed',
          outcome: confirmResp?.ok ? 'ok' : 'failed',
          businessId, email: customerEmail,
          error: confirmResp?.ok ? null : 'The request-received email was not accepted.',
        });
      } else {
        workflowLog({
          workflow: 'request', step: 'customer_confirmed', outcome: 'failed',
          businessId, email: customerEmail, error: 'RESEND_API_KEY is not set.',
        });
      }
    }

    // Fire-and-forget lead notification email to the business operator
    try {
      const qfc = bizRow?.settings?.quoteFormConfig;
      // Default is to notify — only skip if explicitly set to false
      const shouldNotify = qfc == null ? true : (qfc?.notifications?.emailOnRequest ?? true);
      if (shouldNotify) {
        let notifyEmail = qfc?.notifications?.notifyEmail;
        if (!notifyEmail && bizRow?.owner_user_id) {
          const { data: ownerData } = await supabase.auth.admin.getUserById(bizRow.owner_user_id);
          notifyEmail = ownerData?.user?.email;
        }
        if (notifyEmail) {
          const resendKey = process.env.RESEND_API_KEY;
          if (resendKey) {
            const alertResp = await fetch('https://api.resend.com/emails', {
              method: 'POST',
              headers: {
                'Authorization': `Bearer ${resendKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                from: fromAddress,
                to: [notifyEmail],
                subject: `New quote request from ${customerName} in ${city}`,
                html: newQuoteRequestEmail({
                  businessName, accent, customerName, city,
                  reviewUrl: `${process.env.URL || 'https://myrivet.io'}/admin`,
                }),
              }),
            }).catch(err => {
              console.error('Lead notification email failed (non-fatal):', err.message);
              return null;
            });
            workflowLog({
              workflow: 'request', step: 'contractor_alerted',
              outcome: alertResp?.ok ? 'ok' : 'failed',
              businessId, email: notifyEmail,
              error: alertResp?.ok ? null : 'The new-request email was not accepted.',
            });
          } else {
            workflowLog({
              workflow: 'request', step: 'contractor_alerted', outcome: 'failed',
              businessId, error: 'RESEND_API_KEY is not set.',
            });
          }
        } else {
          workflowLog({
            workflow: 'request', step: 'contractor_alerted', outcome: 'failed',
            businessId, error: 'No contractor email is configured.',
          });
        }
        if (businessId) {
          try {
            const push = await trackContractorEvent({
              profileId: businessId,
              eventName: NEW_QUOTE_REQUEST_EVENT,
              data: {
                customer_name: customerName,
                city,
                booking_id: booking.id,
              },
            });
            workflowLog({
              workflow: 'request',
              step: 'contractor_push',
              outcome: push.ok ? 'ok' : 'failed',
              businessId,
              error: push.ok ? null : (push.error || (push.skipped === 'missing_api_key'
                ? 'PUSHENGAGE_API_KEY is not set.'
                : 'The new-request event was not accepted.')),
            });
          } catch (err) {
            console.error('New-request event failed (non-fatal):', err.message);
            workflowLog({
              workflow: 'request', step: 'contractor_push', outcome: 'failed',
              businessId, error: err,
            });
          }
        }
      }
    } catch (err) {
      console.error('Lead notification lookup failed (non-fatal):', err.message);
    }

    // Fire-and-forget geocoding (non-blocking - failure does not affect booking creation)
    const siteUrl = process.env.URL || '';
    if (siteUrl && process.env.SHOP_LAT && process.env.SHOP_LNG) {
      fetch(`${siteUrl}/api/geocode-booking`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookingId: booking.id }),
      }).catch(err => console.error('Geocode fire-and-forget failed (non-fatal):', err.message));
    }

    // Return immediately — scoring runs separately via /api/process-handyman-booking.
    return jsonResponse({ bookingId: booking.id, businessId }, 201);
  } catch (e) {
    console.error('create-booking error:', e);
    workflowLog({ workflow: 'request', step: 'booking_stored', outcome: 'failed', error: e });
    return errorResponse('Server error', 500);
  }
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function mailDisplayName(name) {
  const safe = String(name || 'Your contractor').replace(/[<>"\r\n]/g, '').trim().slice(0, 80);
  return safe || 'Your contractor';
}

function requestReceivedEmail({ businessName, tagline, phone, accent, firstName, confirmationCode }) {
  const name = escapeHtml(businessName);
  const greeting = firstName ? ` ${escapeHtml(firstName)}` : '';
  const taglineHtml = tagline
    ? `<div style="color:${accent};font-size:12px;font-weight:600;margin-top:4px;">${escapeHtml(tagline)}</div>`
    : '';
  const phoneHtml = phone
    ? `<br>Questions? Call ${escapeHtml(phone)}.`
    : '';
  return `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;background:#ffffff;color:#1a2b23;">
      <div style="margin-bottom:28px;">
        <div style="font-size:20px;font-weight:800;color:${accent};">${name}</div>
        ${taglineHtml}
      </div>
      <h1 style="font-size:22px;font-weight:800;margin:0 0 12px;">Request received</h1>
      <p style="color:#5c6b62;font-size:14px;line-height:1.6;margin:0 0 24px;">
        Hi${greeting},<br><br>
        ${name} has your request and is reviewing it now. Most customers hear back within a few hours.
      </p>
      <div style="background:#f6f5f1;border-radius:10px;padding:16px 20px;margin-bottom:24px;">
        <div style="margin-bottom:8px;">
          <span style="color:#8b968e;font-size:13px;">Confirmation</span>
          <span style="float:right;color:${accent};font-family:monospace;font-weight:700;font-size:13px;">${escapeHtml(confirmationCode)}</span>
        </div>
        <div>
          <span style="color:#8b968e;font-size:13px;">Status</span>
          <span style="float:right;font-size:13px;font-weight:600;">Under review</span>
        </div>
      </div>
      <p style="color:#8b968e;font-size:12px;line-height:1.5;">
        Keep this confirmation number handy. ${name} may reference it when they reach out.${phoneHtml}
      </p>
    </div>
  `;
}

function newQuoteRequestEmail({ businessName, accent, customerName, city, reviewUrl }) {
  const where = city ? ` in ${escapeHtml(city)}` : '';
  return `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;background:#ffffff;color:#1a2b23;">
      <div style="font-size:18px;font-weight:800;color:${accent};margin-bottom:20px;">${escapeHtml(businessName)}</div>
      <h1 style="font-size:22px;font-weight:800;margin:0 0 12px;">New quote request</h1>
      <p style="color:#5c6b62;font-size:14px;line-height:1.6;margin:0 0 24px;">
        <strong style="color:#1a2b23;">${escapeHtml(customerName)}</strong> submitted a quote request${where}.
      </p>
      <a href="${escapeHtml(reviewUrl)}" style="display:inline-block;background:${accent};color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:700;">Review this request</a>
    </div>
  `;
}

export const config = { path: '/api/create-booking' };
