import { getServiceClient, loadBusinessCalibration } from './supabase.js';
import { extractJobFactsStub } from '../../../src/estimator/extract';
import { estimateHandymanJob, applyCalibration } from '../../../src/estimator/estimator';
import { deriveRecommendation } from '../../../src/estimator/decision';
import { buildDecisionContext, parseTravelMiles } from '../../../src/estimator/weekContext';
import { economicsFromSettings } from '../../../src/estimator/economicsFromSettings';
import { ESTIMATOR_VERSION } from '../../../src/estimator/types';
import { PROMPT_VERSION, AI_MODEL } from '../../../src/estimator/extract';
import { evaluateTriggers } from './enrichmentOrchestrator.js';
import { ESTIMATE_STATE_ENABLED, ENRICHMENT_TIMEOUT_MS } from './estimateState.js';
import { workflowLog } from './workflowLog.js';

/**
 * PostgREST names the missing column when a newer insert hits an older database.
 * "Could not find the 'estimate_state' column of 'work_items' in the schema cache"
 */
export function missingWorkItemColumn(error) {
  const message = `${error?.message || ''}`;
  return message.match(/Could not find the '([^']+)' column/)?.[1]
    || message.match(/column "([^"]+)" of relation "work_items" does not exist/)?.[1]
    || null;
}

export function formatDbError(error) {
  return [error?.message, error?.details, error?.hint, error?.code].filter(Boolean).join(' | ');
}

async function signedBookingPhotoUrls(supabase, bookingId) {
  try {
    const { data: photos, error } = await supabase
      .from('booking_photos')
      .select('storage_path')
      .eq('booking_id', bookingId)
      .order('sort_order');
    if (error || !photos?.length) return [];
    const urls = await Promise.all(photos.map(async (photo) => {
      if (!photo.storage_path) return null;
      const signed = await supabase.storage.from('booking-photos').createSignedUrl(photo.storage_path, 604800);
      return signed?.data?.signedUrl || null;
    }));
    return urls.filter(Boolean);
  } catch (err) {
    console.error('booking photo urls failed:', err?.message || err);
    return [];
  }
}

async function insertWorkItem(supabase, row) {
  let payload = { ...row };
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const { data, error } = await supabase.from('work_items').insert(payload).select('id').single();
    if (!error) return data;
    const column = missingWorkItemColumn(error);
    if (!column || !Object.prototype.hasOwnProperty.call(payload, column)) {
      throw new Error(`work_items insert failed: ${formatDbError(error)}`);
    }
    console.error(`work_items insert skipped missing column ${column}`);
    const next = { ...payload };
    delete next[column];
    payload = next;
  }
  throw new Error('work_items insert failed');
}

/**
 * Process a booking into a work item. Callable directly from any function.
 */
export async function processBooking(bookingId, businessId) {
  const supabase = getServiceClient();

  // Find booking — try with business_id filter, fall back without
  let booking = null;
  const { data: b1 } = await supabase
    .from('bookings')
    .select('*')
    .eq('id', bookingId)
    .eq('business_id', businessId)
    .single();

  if (b1) {
    booking = b1;
  } else {
    const { data: b2 } = await supabase
      .from('bookings')
      .select('*')
      .eq('id', bookingId)
      .single();
    booking = b2;
  }

  if (!booking) throw new Error(`Booking ${bookingId} not found`);

  const { data: existing } = await supabase
    .from('work_items')
    .select('id')
    .eq('business_id', businessId)
    .eq('description', booking.description || '')
    .eq('phone', booking.customer_phone || '')
    .limit(1)
    .maybeSingle();

  if (existing) return { workItemId: existing.id, alreadyProcessed: true };

  const { data: business } = await supabase
    .from('businesses')
    .select('settings, vertical')
    .eq('id', businessId)
    .single();

  if (business?.vertical && business.vertical !== 'handyman') {
    return { skipped: true, reason: 'not_handyman' };
  }

  const description = booking.description || 'Handyman job request';
  const extraction = extractJobFactsStub({
    description,
    customerNotes: booking.customer_notes || undefined,
  });

  const { data: siblingItems } = await supabase
    .from('work_items')
    .select('op_status, profit, hours_num, created_at, completed_at')
    .eq('business_id', businessId);

  const settings = business?.settings || {};
  const config = economicsFromSettings(settings, businessId);
  const ctx = buildDecisionContext(
    (siblingItems || []).map(row => ({
      opStatus: row.op_status,
      profit: row.profit,
      hoursNum: row.hours_num,
      createdAt: row.created_at,
      completedAt: row.completed_at,
    })),
    { weeklyGoal: config.weeklyEarningsGoal, weeklyHours: config.weeklyCapacityHours },
  );

  const miles = Number(booking.distance_miles) || parseTravelMiles(null);
  const estimate = estimateHandymanJob(extraction);
  const projectFamily = extraction.tradeContexts[0] || 'general_handyman';
  // Hierarchical lookup: assembly (most specific) → trade family → global fallback
  // Each level is only applied if that key has confidence >= 'low' (≥ 3 samples)
  const assemblyUsed = estimate.assemblyUsed ?? null;
  const calibration =
    (assemblyUsed ? await loadBusinessCalibration(supabase, businessId, assemblyUsed) : null)
    ?? await loadBusinessCalibration(supabase, businessId, projectFamily)
    ?? await loadBusinessCalibration(supabase, businessId, 'all');
  const economicJob = applyCalibration(estimate, config, calibration, miles, ctx);
  const decision = deriveRecommendation(economicJob, config, ctx, estimate.reliabilityTier);

  const runId = crypto.randomUUID();
  const displayPrice = decision.suggestedPrice ?? Math.round(economicJob.evaluatedPrice);
  const title = (description.split(/[.!\n]/)[0] || 'New handyman request').slice(0, 80);

  // Determine initial estimate state based on enrichment trigger policy
  let initialEstimateState = null;
  let enrichmentTimeoutAt = null;
  if (ESTIMATE_STATE_ENABLED) {
    const emptyItem = { enrichment_status: null, research_brief_meta: null, materials_bom_meta: null, materials_bom: null };
    const { shouldResearch, shouldBom } = evaluateTriggers(extraction, emptyItem);
    const willEnrich = shouldResearch || shouldBom;
    initialEstimateState = willEnrich ? 'pending_enrichment' : 'ready_initial';
    enrichmentTimeoutAt = willEnrich ? new Date(Date.now() + ENRICHMENT_TIMEOUT_MS).toISOString() : null;
  }

  const { error: runErr } = await supabase.from('estimation_runs').insert({
    id: runId,
    business_id: businessId,
    created_at: new Date().toISOString(),
    project_family: extraction.tradeContexts[0] || 'general_handyman',
    estimator_version: ESTIMATOR_VERSION,
    ai_model: AI_MODEL,
    prompt_version: PROMPT_VERSION,
    customer_inputs: { description, photos: [] },
    extraction,
    baseline_estimate: estimate,
    calibration_applied: calibration
      ? { laborMultiplier: calibration.laborMultiplier, materialMultiplier: calibration.materialMultiplier, sampleSize: calibration.sampleSize }
      : null,
    economic_job: economicJob,
    decision_context: ctx,
    recommendation: decision.recommendation,
    reasons: decision.reasons,
    confidence: economicJob.confidence,
  });

  if (runErr) console.error('estimation_runs insert failed:', runErr);

  const location = [booking.city, booking.state].filter(Boolean).join(', ') || booking.full_address || '';
  const photos = await signedBookingPhotoUrls(supabase, bookingId);
  let workItem;
  try {
    workItem = await insertWorkItem(supabase, {
      business_id: businessId,
      title,
      source: 'customer_request',
      customer_type: 'individual',
      customer_name: booking.customer_name,
      location,
      travel: `${miles} mi`,
      profit: Math.round(economicJob.contributionProfit.expected),
      hours: `${economicJob.laborHours.low.toFixed(0)}–${economicJob.laborHours.high.toFixed(0)} hrs`,
      hours_num: economicJob.laborHours.expected,
      rate: `$${Math.round(economicJob.contributionPerLaborHour.expected)}/hr`,
      rate_num: Math.round(economicJob.contributionPerLaborHour.expected),
      recommendation: decision.recommendation,
      confidence: Math.round(economicJob.confidence * 100),
      description,
      price: displayPrice,
      costs: Math.round(economicJob.totalDirectCost.expected),
      cost_breakdown: [
        { label: 'Materials', value: `$${Math.round(economicJob.materialCost.expected)}` },
        { label: 'Travel', value: `$${Math.round(economicJob.travelCost)}` },
      ],
      reasons: decision.reasons,
      photos,
      op_status: 'needs_review',
      billing_status: 'not_invoiced',
      preferred_date: booking.preferred_date,
      phone: booking.customer_phone,
      email: booking.customer_email,
      address: booking.full_address,
      service_type: 'Handyman',
      estimation_run_id: runId,
      source_booking_id: bookingId,
      extraction_result: extraction,
      ...(initialEstimateState ? {
        estimate_state: initialEstimateState,
        estimate_version: 1,
        enrichment_timeout_at: enrichmentTimeoutAt,
      } : {}),
    });
  } catch (err) {
    workflowLog({
      workflow: 'intake',
      step: 'work_item_created',
      outcome: 'failed',
      businessId,
      error: err,
    });
    throw err;
  }

  if (!runErr && workItem?.id) {
    await supabase.from('estimation_runs').update({ work_id: workItem.id }).eq('id', runId);
  }

  return { workItemId: workItem.id, runId, estimationRunId: runId, recommendation: decision.recommendation, estimateState: initialEstimateState };
}
