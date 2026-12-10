import { useState, useRef, useCallback, useEffect, type TouchEvent } from 'react';
import type { WorkItem, MaterialsBom, ResearchBrief, EnrichmentStatus, EstimateDelta } from './types';
import type { ReasonCode } from '../estimator/types';
import type { OwnerAction, DecisionSnapshot } from '../estimator/types';
import { createAdjustmentEntry, saveAdjustment, saveOwnerDecision } from '../estimator/persistence';
import { priceMoveReason, recReasonPrompt } from '../estimator/decisionFeedback';
import { useAuth } from '../lib/AuthProvider';
import { useWorkItemsContext } from './WorkItemsContext';
import { useGoalData } from './useGoalData';
import { useSettings } from './useSettings';
import { recCopy, recIcon, reasonGlyph, sourceLabel, StatusBadge, BillingBadge } from './components';
import { ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, Clock3, ExternalLink, Loader2, MapPin, Phone, Mail, FileText, Building2, User, X } from 'lucide-react';
import { useMaterialPricer } from '../hooks/useMaterialPricer';
import { getRepo } from '../utils/repository';
import { buildEstimate } from '../utils/estimateBuilder';
import { getSettings } from '../utils/storage';
import { CUSTOMER_TERMS } from '../utils/quoteSnapshot';
import { supabase } from '../lib/supabase';

const PRICE_REASON_LABELS: { code: ReasonCode; label: string }[] = [
  { code: 'SYSTEM_TOO_LOW', label: 'System estimate too low' },
  { code: 'SYSTEM_TOO_HIGH', label: 'System estimate too high' },
  { code: 'SCOPE_CHANGED', label: 'Scope changed' },
  { code: 'NEW_CUSTOMER_INFO', label: 'New customer info' },
  { code: 'OWNER_EXPERIENCE', label: 'My experience' },
  { code: 'MATERIAL_COST_DIFFERENT', label: 'Material cost different' },
  { code: 'SITE_CONDITION_DIFFERENT', label: 'Site condition different' },
  { code: 'OTHER', label: 'Other' },
];

const SCHEDULE_TIMES = ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00'];

function pad(n: number) {
  return String(n).padStart(2, '0');
}

function toDateKey(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function startOfMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function formatClock(hhmm: string) {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  const suffix = h >= 12 ? 'PM' : 'AM';
  return `${h % 12 || 12}:${pad(m)} ${suffix}`;
}

function money(amount: number) {
  return `$${amount.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

function PhotoViewer({
  photos,
  index,
  title,
  onIndex,
  onClose,
}: {
  photos: string[];
  index: number;
  title: string;
  onIndex: (next: number) => void;
  onClose: () => void;
}) {
  const [fitted, setFitted] = useState(true);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const count = photos.length;
  const step = useCallback((delta: number) => {
    onIndex((index + delta + count) % count);
  }, [count, index, onIndex]);

  useEffect(() => { setFitted(true); }, [index]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowRight' && count > 1) step(1);
      if (event.key === 'ArrowLeft' && count > 1) step(-1);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [count, onClose, step]);

  function onTouchStart(event: TouchEvent) {
    const point = event.changedTouches[0];
    touch.current = { x: point.clientX, y: point.clientY };
  }

  function onTouchEnd(event: TouchEvent) {
    if (!touch.current || count < 2) return;
    const point = event.changedTouches[0];
    const dx = point.clientX - touch.current.x;
    const dy = point.clientY - touch.current.y;
    touch.current = null;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy)) return;
    step(dx < 0 ? 1 : -1);
  }

  return (
    <div
      className="photo-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={`${title} photos`}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="photo-viewer-bar">
        <span>{index + 1} of {count}</span>
        <button type="button" onClick={onClose}>Close</button>
      </div>
      <div
        className={`photo-viewer-stage${fitted ? '' : ' is-actual'}`}
        onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        <img
          src={photos[index]}
          alt={`${title} photo ${index + 1}`}
          onClick={(event) => {
            event.stopPropagation();
            setFitted((value) => !value);
          }}
        />
      </div>
      {count > 1 && (
        <>
          <button type="button" className="photo-viewer-nav prev" onClick={() => step(-1)} aria-label="Previous photo"><ChevronLeft size={22} /></button>
          <button type="button" className="photo-viewer-nav next" onClick={() => step(1)} aria-label="Next photo"><ChevronRight size={22} /></button>
        </>
      )}
    </div>
  );
}

function stageCallout(item: WorkItem, balanceDue: number | null, canInvoice: boolean): { tone: 'take' | 'take_at_price' | 'review' | 'pass'; label: string; sentence: string } | null {
  const when = parsePreferred(item.preferredDate);
  const whenLabel = when
    ? new Date(`${when.date}T${when.time || '00:00'}:00`).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: when.time ? 'numeric' : undefined, minute: when.time ? '2-digit' : undefined })
    : null;

  switch (item.opStatus) {
    case 'quoted':
      return { tone: 'review', label: 'Waiting on the customer', sentence: 'The estimate is out. Nothing to do until they accept it.' };
    case 'approved':
      if (item.depositConfirmedAt && balanceDue != null && balanceDue > 0) {
        return { tone: 'take', label: 'Deposit paid', sentence: `${money(item.depositAmount || 0)} is in. ${money(balanceDue)} is due after the work. Schedule it.` };
      }
      return { tone: 'take', label: 'Ready to schedule', sentence: 'They accepted. Put it on the calendar.' };
    case 'scheduled':
      return { tone: 'take', label: 'Scheduled', sentence: whenLabel ? `On the calendar for ${whenLabel}.` : 'On the calendar. Do the work, then send the invoice.' };
    case 'in_progress':
      return { tone: 'take', label: 'On the job', sentence: balanceDue != null && balanceDue > 0 ? `Finish the work, then send the remaining ${money(balanceDue)}.` : 'Finish the work, then send the invoice.' };
    case 'completed':
      if (item.billingStatus === 'paid') {
        return { tone: 'take', label: 'Paid', sentence: 'This job is done and paid. Nothing left to collect.' };
      }
      if (item.billingStatus === 'payment_pending') {
        return { tone: 'review', label: 'Invoice sent', sentence: 'Waiting on the customer to pay the link you already sent.' };
      }
      if (item.billingStatus === 'overdue') {
        return { tone: 'review', label: 'Invoice overdue', sentence: 'The invoice is already out and past due.' };
      }
      if (item.billingStatus === 'partially_paid' && !(balanceDue != null && balanceDue > 0)) {
        return { tone: 'review', label: 'Partly paid', sentence: 'A payment is already on this job. There is no remaining balance ready to bill from here.' };
      }
      if (canInvoice && balanceDue != null && balanceDue > 0) {
        return { tone: 'take_at_price', label: 'Balance due', sentence: `This job is complete. ${money(balanceDue)} is still unbilled.` };
      }
      if (canInvoice) {
        const openAmount = Number(item.quotedPrice ?? item.price);
        return { tone: 'take_at_price', label: 'Not invoiced', sentence: Number.isFinite(openAmount) && openAmount > 0 ? `This job is complete. ${money(openAmount)} has not been billed.` : 'This job is complete and has not been billed.' };
      }
      return { tone: 'take', label: 'Done', sentence: 'This job is complete. There is no invoice to send.' };
    case 'declined':
      return { tone: 'pass', label: 'Declined', sentence: 'This job is closed.' };
    default:
      return null;
  }
}

function parsePreferred(raw?: string) {
  if (!raw) return null;
  if (raw.includes('T')) {
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return null;
    return {
      date: toDateKey(date),
      time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
      month: startOfMonth(date),
    };
  }
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return { date: `${match[1]}-${match[2]}-${match[3]}`, time: '', month: startOfMonth(date) };
}

function calendarCells(month: Date) {
  const first = startOfMonth(month);
  const lead = first.getDay();
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells: { date: Date; inMonth: boolean }[] = [];
  for (let i = 0; i < lead; i++) {
    const date = new Date(first);
    date.setDate(date.getDate() - (lead - i));
    cells.push({ date, inMonth: false });
  }
  for (let day = 1; day <= days; day++) {
    cells.push({ date: new Date(month.getFullYear(), month.getMonth(), day), inMonth: true });
  }
  while (cells.length % 7 !== 0) {
    const date = new Date(cells[cells.length - 1].date);
    date.setDate(date.getDate() + 1);
    cells.push({ date, inMonth: false });
  }
  return cells;
}

type DrawerProps = {
  item: WorkItem;
  onClose: () => void;
  onActionComplete?: () => void;
};

export function WorkDetailDrawer({ item, onClose, onActionComplete }: DrawerProps) {
  const [price, setPrice] = useState(item.price);
  const [showAnalysis, setShowAnalysis] = useState(false);
  const [showReasonPicker, setShowReasonPicker] = useState(false);
  const [pendingPrice, setPendingPrice] = useState<number | null>(null);
  const previousPriceRef = useRef(item.price);
  const [actionPrompt, setActionPrompt] = useState<null | { intent: 'approve' | 'decline' }>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [quoteResult, setQuoteResult] = useState<null | { price: number; emailSent: boolean; commercial: boolean }>(null);
  const [paymentResult, setPaymentResult] = useState<null | { amount: number | null; emailSent: boolean }>(null);

  // Close-out form — shown for in_progress / approved / scheduled jobs
  const [showCloseOut, setShowCloseOut] = useState(false);
  const [closeOutHours, setCloseOutHours] = useState('');
  const [closeOutMaterials, setCloseOutMaterials] = useState('');
  const [closeOutRevenue, setCloseOutRevenue] = useState(String(item.price));
  const [closeOutNotes, setCloseOutNotes] = useState('');
  const [closeOutLoading, setCloseOutLoading] = useState(false);
  const [closeOutError, setCloseOutError] = useState<string | null>(null);
  const [showScheduleForm, setShowScheduleForm] = useState(false);
  const [scheduleDate, setScheduleDate] = useState('');
  const [scheduleTime, setScheduleTime] = useState('');
  const [calendarMonth, setCalendarMonth] = useState(() => startOfMonth(new Date()));
  const [customTimeOpen, setCustomTimeOpen] = useState(false);
  const [scheduleLoading, setScheduleLoading] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [paymentLoading, setPaymentLoading] = useState(false);

  const { business, user } = useAuth();
  const businessId = business?.businessId ?? 'default';
  const userId = user?.id ?? 'owner';

  // Contractor notes + scope analysis state
  const [contractorNotes, setContractorNotes] = useState(item.contractorNotes ?? '');
  const [scopeAnalysis, setScopeAnalysis] = useState(item.scopeAnalysis ?? null);
  const [scopeLoading, setScopeLoading] = useState(false);
  const [reviewOverride, setReviewOverride] = useState(false);
  const [photoIndex, setPhotoIndex] = useState<number | null>(null);

  // Materials BOM
  const [bom, setBom] = useState<MaterialsBom | null>(item.materialsBom ?? null);
  const [showBom, setShowBom] = useState(false);
  const { priceMaterials, loading: bomLoading } = useMaterialPricer(businessId);

  // Auto-generate scope analysis when a job still needs a quote and has no stored analysis
  useEffect(() => {
    if (item.opStatus === 'needs_review' && item.recommendation === 'review') {
      const needsInitialAnalysis = !item.scopeAnalysis;
      const needsRecheckFromFollowup = !!item.contractorNotes && !item.scopeAnalysis?.readyToQuote;
      if (needsInitialAnalysis || needsRecheckFromFollowup) {
        void refreshScope(item.contractorNotes ?? undefined);
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function refreshScope(notes?: string) {
    setScopeLoading(true);
    try {
      const res = await fetch(`${import.meta.env.VITE_AGENTS_URL ?? 'https://rivet-agents.onrender.com'}/agent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: 'refresh-scope',
          businessId,
          workItemId: item.id,
          ...(typeof notes === 'string' ? { contractorNotes: notes } : {}),
        }),
      });
      if (!res.ok) throw new Error(`Agent ${res.status}`);
      const data = await res.json();
      setScopeAnalysis(data.scopeAnalysis);
      if (typeof notes === 'string') {
        setContractorNotes(notes);
        await persistReviewInputs(notes, data.scopeAnalysis ?? null);
      } else if (data.scopeAnalysis) {
        await persistReviewInputs(contractorNotes, data.scopeAnalysis);
      }
      // If the agent says scope is clear, re-run the estimator with enriched info
      if (data.scopeAnalysis?.readyToQuote) {
        void reEstimate();
      }
    } catch (err) {
      console.error('refresh-scope failed:', err);
    } finally {
      setScopeLoading(false);
    }
  }

  async function persistReviewInputs(notes: string, analysis: WorkItem['scopeAnalysis'] | null) {
    const patch: Record<string, unknown> = {};
    const trimmed = notes.trim();
    if (trimmed && trimmed !== (item.contractorNotes ?? '')) {
      patch.contractor_notes = trimmed;
    }
    if (analysis) {
      patch.scope_analysis = analysis;
    }
    if (Object.keys(patch).length === 0) return;

    const { error } = await supabase
      .from('work_items')
      .update(patch)
      .eq('id', item.id)
      .eq('business_id', businessId);

    if (error) {
      console.error('Failed to persist review notes/scope:', error);
      return;
    }
    await refresh();
  }

  // Context for decision snapshot (captures "it was Thursday, 15h left, needed $1k")
  const { workItems, refresh } = useWorkItemsContext();

  async function reEstimate() {
    try {
      const res = await fetch('/api/re-estimate-job', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workItemId: item.id, businessId }),
      });
      if (!res.ok) throw new Error(`re-estimate ${res.status}`);
      await refresh();
    } catch (err) {
      console.error('re-estimate failed:', err);
    }
  }
  const { settings: businessSettings } = useSettings();
  const goal = useGoalData(businessSettings);

  const buildDecisionSnapshot = useCallback((): DecisionSnapshot => {
    const now = new Date();
    const weeklyGoal = goal.weeklyTarget || 2500;
    const weeklyHours = (businessSettings?.weeklyHours as number) || 35;

    // Queue = pending items excluding this one
    const pending = workItems.filter(w => w.opStatus === 'needs_review' && w.id !== item.id);
    const completed = workItems.filter(w => w.opStatus === 'completed');

    return {
      dayOfWeek: now.getDay(),
      weekNumber: Math.ceil((now.getTime() - new Date(now.getFullYear(), 0, 1).getTime()) / (7 * 24 * 60 * 60 * 1000)),
      hourOfDay: now.getHours(),
      remainingCapacityHours: goal.availableHours,
      hoursWorkedThisWeek: weeklyHours - goal.availableHours,
      jobsCompletedThisWeek: completed.length,
      weeklyEarningsToDate: goal.earnedThisWeek,
      weeklyEarningsGoal: weeklyGoal,
      gapToWeeklyGoal: weeklyGoal - goal.earnedThisWeek,
      requiredContributionPerCapacityHour: goal.neededPerHour,
      queueDepth: pending.length,
      queueTotalValue: pending.reduce((s, w) => s + w.price, 0),
      queueTotalHours: pending.reduce((s, w) => s + w.hoursNum, 0),
    };
  }, [workItems, goal, businessSettings, item.id]);

  const recordOwnerDecision = useCallback(async (
    action: OwnerAction,
    ownerPrice: number | null,
    quotedPrice: number | null,
    reasonCode?: ReasonCode,
  ) => {
    if (!item.estimationRunId) return;
    try {
      await saveOwnerDecision({
        id: crypto.randomUUID(),
        estimationRunId: item.estimationRunId,
        businessId,
        userId,
        rivetRecommendation: item.recommendation,
        ownerAction: action,
        rivetPrice: item.suggestedPrice ?? item.price,
        ownerPrice,
        quotedPrice,
        reasonCode,
        decisionSnapshot: buildDecisionSnapshot(),
        decidedAt: new Date().toISOString(),
      });
    } catch (err) {
      console.error('Failed to record owner decision:', err);
    }
  }, [item, buildDecisionSnapshot, businessId, userId]);

  async function executeCloseOut() {
    const hours = parseFloat(closeOutHours);
    if (!hours || hours <= 0) {
      setCloseOutError('Actual hours worked is required.');
      return;
    }
    setCloseOutLoading(true);
    setCloseOutError(null);
    try {
      const repo = await getRepo();
      await repo.recordWorkItemActuals(item.id, businessId, {
        actualLaborHours: hours,
        actualMaterialCost: closeOutMaterials ? parseFloat(closeOutMaterials) : undefined,
        finalRevenue: closeOutRevenue ? parseFloat(closeOutRevenue) : undefined,
        notes: closeOutNotes || undefined,
      });
      await refresh();
      onActionComplete?.();
      onClose();
    } catch (err: any) {
      setCloseOutError(err.message || 'Close-out failed');
    } finally {
      setCloseOutLoading(false);
    }
  }

  async function requestCustomerPayment() {
    setPaymentLoading(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const repo = await getRepo();
      const amount = Number(price || item.price);
      if (!Number.isFinite(amount) || amount <= 0) throw new Error('Enter a valid payment amount');
      const result = await repo.requestWorkItemPayment(item.id, amount);
      const sentAmount = Number.isFinite(result?.amountCents) ? result.amountCents / 100 : null;
      setPaymentResult({ amount: sentAmount, emailSent: result?.emailSent !== false });
      if (result?.checkoutUrl) {
        await navigator.clipboard.writeText(result.checkoutUrl).catch(() => {});
      }
      onActionComplete?.();
    } catch (err: any) {
      setActionError(err?.message || 'Failed to request payment');
    } finally {
      setPaymentLoading(false);
    }
  }

  function openSchedule() {
    const parsed = parsePreferred(item.preferredDate);
    setScheduleError(null);
    if (parsed) {
      setScheduleDate(parsed.date);
      setScheduleTime(parsed.time);
      setCalendarMonth(parsed.month);
      setCustomTimeOpen(Boolean(parsed.time) && !SCHEDULE_TIMES.includes(parsed.time));
    } else {
      setCalendarMonth(startOfMonth(new Date()));
      setCustomTimeOpen(false);
    }
    setShowScheduleForm(true);
  }

  async function executeSchedule() {
    if (!scheduleDate || !scheduleTime) {
      setScheduleError('Choose a day and a time.');
      return;
    }
    setScheduleLoading(true);
    setScheduleError(null);
    try {
      const when = new Date(`${scheduleDate}T${scheduleTime}:00`);
      if (Number.isNaN(when.getTime())) throw new Error('Choose a valid time.');
      const { error } = await supabase
        .from('work_items')
        .update({
          op_status: 'scheduled',
          preferred_date: when.toISOString(),
        })
        .eq('id', item.id)
        .eq('business_id', businessId);
      if (error) throw error;
      const label = when.toLocaleString(undefined, {
        weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
      });
      setShowScheduleForm(false);
      setActionSuccess(`Scheduled for ${label}.`);
      onActionComplete?.();
    } catch (err: any) {
      setScheduleError(err?.message || 'Failed to schedule job');
    } finally {
      setScheduleLoading(false);
    }
  }

  const logPriceAdjustment = useCallback((newPrice: number, reasonCode: ReasonCode) => {
    if (!item.estimationRunId || newPrice === previousPriceRef.current) return;
    const entry = createAdjustmentEntry({
      estimationRunId: item.estimationRunId,
      businessId,
      userId,
      field: 'price',
      systemValue: item.price,
      previousValue: previousPriceRef.current,
      newValue: newPrice,
      reasonCode,
    });
    saveAdjustment(entry).catch(console.error);
    previousPriceRef.current = newPrice;
  }, [item.estimationRunId, item.price, businessId, userId]);

  const estimatedProfit = price - item.costs;
  const priceStatus = price >= item.price ? 'take' : price >= item.price * 0.82 ? 'review' : 'pass';
  const priceMessage = priceStatus === 'take' ? 'Recommended price for this job.' : priceStatus === 'review' ? 'Below your target earnings rate.' : 'We recommend passing at this price.';
  const isCommercial = item.source === 'commercial_work_order';
  const canTakeDecisionActions = item.opStatus === 'needs_review';
  const canOperateJob = ['approved', 'scheduled', 'in_progress'].includes(item.opStatus);
  const balanceDue = item.depositConfirmedAt && item.depositAmount
    ? Math.round(((item.quotedPrice ?? item.price) - item.depositAmount) * 100) / 100
    : null;
  const invoiceAmount = balanceDue != null && balanceDue > 0
    ? balanceDue
    : Number(item.quotedPrice ?? item.price);
  const hasKnownRemainder = balanceDue != null && balanceDue > 0;
  const canInvoice = !isCommercial
    && !!item.email
    && Number.isFinite(invoiceAmount)
    && invoiceAmount > 0
    && item.billingStatus !== 'paid'
    && item.billingStatus !== 'payment_pending'
    && item.billingStatus !== 'overdue'
    && (item.billingStatus !== 'partially_paid' || hasKnownRemainder);
  // If agent says scope is ready OR owner manually overrides, make the job quotable in UI
  // (recommendation remains 'review' in DB for analysis/training).
  const effectiveRec = ((scopeAnalysis ?? item.scopeAnalysis)?.readyToQuote || reviewOverride)
    ? 'take' as const
    : item.recommendation;
  const copy = recCopy(effectiveRec, item.rate, item.suggestedPrice, item.price, item.lookFirst, item.walkAwayPrice);
  const jobSummary = (contractorNotes || item.contractorNotes || item.customerNotes || item.description || '').trim();
  const stage = stageCallout(item, balanceDue, canInvoice);
  const sentenceIsRedundant = !item.walkAwayPrice && (effectiveRec === 'take' || effectiveRec === 'take_at_price');

  // Mirrors getSendBlockForState from estimateState.js.
  // Hard-block mode is opt-in via VITE_ESTIMATE_STATE_HARD_BLOCK=true (default: shadow).
  const ESTIMATE_STATE_HARD_BLOCK = import.meta.env.VITE_ESTIMATE_STATE_HARD_BLOCK === 'true';
  const sendBlock = (() => {
    const state = item.estimateState;
    if (!state || state === 'ready_final' || state === 'ready_initial') return { blocked: false as const };
    if (state === 'pending_enrichment') {
      const es = item.enrichmentStatus;
      let msg = 'Finalizing estimate…';
      if (es) {
        const active = (s?: { status?: string }) => s?.status === 'pending' || s?.status === 'running';
        if (active(es.research)) msg = 'Analyzing scope…';
        else if (active(es.bom)) msg = 'Pricing materials…';
      }
      return ESTIMATE_STATE_HARD_BLOCK
        ? { blocked: true as const, reason: msg }
        : { blocked: false as const, shadowReason: msg };
    }
    if (state === 'ready_initial_with_warning') return { blocked: false as const, warning: 'Estimate still refining - sending now may underprice.' };
    if (state === 'failed_enrichment') return { blocked: false as const, warning: 'Enrichment failed - review manually before sending.' };
    return { blocked: false as const };
  })();

  const contactHref = item.phone
    ? `tel:${item.phone.replace(/\s/g, '')}`
    : item.email
      ? `mailto:${item.email}`
      : null;

  const ctaLabel = effectiveRec === 'review'
    ? (item.phone ? `Call ${item.phone}` : item.email ? `Email ${item.email}` : 'Contact Customer')
    : isCommercial
      ? `Accept Work Order - $${price.toLocaleString()}`
      : `Create Quote - $${price.toLocaleString()}`;

  function requestApprove() {
    if (recReasonPrompt(effectiveRec, 'approve')) {
      setActionPrompt({ intent: 'approve' });
      return;
    }
    void executeApprove();
  }

  function requestDecline() {
    void executeDecline();
  }

  async function executeApprove(reasonCode?: ReasonCode) {
    setActionLoading(true);
    setActionError(null);
    try {
      const repo = await getRepo();

      let emailSent = true;
      if (isCommercial) {
        // Commercial flow: bookings table + Stripe invoice
        const settings = getSettings();
        const booking = await repo.getBookingById(item.id);
        const estimateSnapshot = buildEstimate(booking, settings);
        const adminOverride = price !== estimateSnapshot.recommendedPrice
          ? {
              originalRecommendedPrice: estimateSnapshot.recommendedPrice,
              approvedPrice: price,
              reason: 'Owner adjusted price in Rivet dashboard',
              adjustedAt: new Date().toISOString(),
            }
          : undefined;
        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + 7);
        await repo.approveBooking(item.id, {
          approvedPrice: price,
          recommendedPrice: estimateSnapshot.recommendedPrice,
          estimateSnapshot,
          settingsSnapshot: settings,
          customerTerms: CUSTOMER_TERMS,
          expiresAt: expiresAt.toISOString(),
          ...(adminOverride && { adminOverride }),
          decisionContext: {
            recommendation: item.recommendation,
            confidence: item.confidence,
            reasons: item.reasons.map(r => r.text),
          },
        });
      } else {
        const result = await repo.sendWorkItemQuote(item.id, price);
        emailSent = result?.emailSent !== false;
      }

      // Record the owner's decision with full situational context
      const action: OwnerAction = price !== item.price ? 'approved_adjusted' : 'approved';
      await recordOwnerDecision(action, price, price, reasonCode);

      setQuoteResult({ price, emailSent, commercial: isCommercial });
      onActionComplete?.();
    } catch (err: any) {
      setActionError(err.message || 'Action failed');
    } finally {
      setActionLoading(false);
    }
  }

  async function executeDecline(reasonCode?: ReasonCode) {
    setActionLoading(true);
    setActionError(null);
    try {
      const repo = await getRepo();
      await repo.declineWorkItem(item.id);
      await recordOwnerDecision('declined', null, null, reasonCode);
      setActionSuccess('Job declined');
      setTimeout(() => {
        onClose();
        onActionComplete?.();
      }, 800);
    } catch (err: any) {
      setActionError(err.message || 'Failed to decline');
    } finally {
      setActionLoading(false);
    }
  }

  const pendingRecPrompt = actionPrompt ? recReasonPrompt(effectiveRec, actionPrompt.intent) : null;

  return (
    <div className="drawer-backdrop" onMouseDown={() => { if (!quoteResult && !paymentResult) onClose(); }}>
      <aside className="job-drawer" onMouseDown={(e) => e.stopPropagation()}>
        <button className="drawer-close" onClick={() => { if (!quoteResult && !paymentResult) onClose(); }} aria-label="Close details"><X size={20} /></button>
        <div className={`drawer-photo${item.photos.length > 1 ? ' has-many' : ''}`}>
          {item.photos.length > 0 ? (
            <div className="drawer-photo-strip">
              {item.photos.map((src, i) => (
                <button
                  type="button"
                  key={`${src}-${i}`}
                  className="drawer-photo-open"
                  onClick={() => setPhotoIndex(i)}
                  aria-label={`Open photo ${i + 1} of ${item.photos.length}`}
                >
                  <img src={src} alt="" />
                </button>
              ))}
            </div>
          ) : (
            <div className="drawer-photo-placeholder" />
          )}
          <div className="drawer-photo-tags">
            <span className={`source-tag ${isCommercial ? 'commercial' : 'residential'}`}>{sourceLabel(item.source)}</span>
            {item.workOrderNumber && <span className="wo-number">{item.workOrderNumber}</span>}
          </div>
        </div>
        <div className="drawer-header">
          <h2>{item.title}</h2>
          <div className="hero-meta">
            <span>{item.customerName}</span>
            {item.customerSub && <><span className="dot-sep" /><span>{item.customerSub}</span></>}
            <span className="dot-sep" />
            <span><MapPin size={13} /> {item.location}</span>
            <span className="dot-sep" />
            <span><Clock3 size={13} /> {item.travel}</span>
          </div>
          <div className="drawer-status-row">
            {(scopeAnalysis ?? item.scopeAnalysis)?.readyToQuote && item.opStatus === 'needs_review'
              ? <span className="status-badge quoted">Ready to Quote</span>
              : <StatusBadge status={item.opStatus} />}
            <BillingBadge status={item.billingStatus} />
            {item.researchBrief && (
              <span className="status-badge research-assist" title="AI research was used to enrich this job's scope">Research Assist</span>
            )}
            <EnrichmentStatusChips status={item.enrichmentStatus} />
          </div>
        </div>
        <div className="drawer-scroll">
          {/* Estimate state banners */}
          {(('reason' in sendBlock && sendBlock.reason) || ('shadowReason' in sendBlock && (sendBlock as any).shadowReason)) && (
            <div className={`estimate-state-banner pending${sendBlock.blocked ? ' hard-block' : ''}`}>
              <Loader2 size={14} className="spin" />
              {'reason' in sendBlock ? sendBlock.reason : (sendBlock as any).shadowReason}
            </div>
          )}
          {'warning' in sendBlock && sendBlock.warning && (
            <div className="estimate-state-banner warning">
              {sendBlock.warning}
            </div>
          )}

          {canTakeDecisionActions ? (
            <div className={`drawer-rec ${effectiveRec}`}>
              <div className="rec-badge-large">
                <span className="rec-icon-large">{recIcon(effectiveRec)}</span>
                <span className="rec-label-large">{copy.label.toUpperCase()}</span>
              </div>
              {!sentenceIsRedundant && <p>{copy.sentence}</p>}
              {jobSummary && <p>{jobSummary}</p>}
            </div>
          ) : stage ? (
            <div className={`drawer-rec ${stage.tone}`}>
              <div className="rec-badge-large">
                <span className="rec-icon-large">{recIcon(stage.tone)}</span>
                <span className="rec-label-large">{stage.label.toUpperCase()}</span>
              </div>
              <p>{stage.sentence}</p>
            </div>
          ) : null}

          {/* Quotable job: evaluation card */}
          {canTakeDecisionActions && effectiveRec !== 'review' && (
            <div className="detail-section quote-eval">
              <div className="eval-header">
                <span className="eval-eyebrow">Quote Evaluation</span>
                <span className={`eval-outcome-badge ${effectiveRec}`}>
                  {effectiveRec === 'take' ? 'Good to quote' : effectiveRec === 'take_at_price' ? 'Send this number' : 'Pass'}
                </span>
              </div>
              <div className="eval-price-block">
                <span className="eval-price-label">Recommended quote</span>
                <span className="eval-price">${(item.suggestedPrice ?? item.price).toLocaleString()}</span>
              </div>
              <div className="eval-secondary-row">
                <div className="eval-secondary-stat">
                  <span className="eval-stat-value">${estimatedProfit.toLocaleString()}</span>
                  <span className="eval-stat-label">After direct expenses</span>
                </div>
                <div className="eval-secondary-stat">
                  <span className="eval-stat-value">{price > 0 ? Math.round((estimatedProfit / price) * 100) : 0}%</span>
                  <span className="eval-stat-label">Profit margin</span>
                </div>
              </div>

              {/* Single outcome signal */}
              <div className="eval-signals">
                {effectiveRec === 'take' && (
                  <div className="eval-signal positive">
                    <span className="signal-glyph">✓</span>
                    <span>Meets your pricing goals</span>
                  </div>
                )}
                {effectiveRec === 'take_at_price' && (
                  <div className="eval-signal caution">
                    <span className="signal-glyph">!</span>
                    <span>Below your target rate, but covers your costs</span>
                  </div>
                )}
                {effectiveRec === 'pass' && (
                  <div className="eval-signal negative">
                    <span className="signal-glyph">×</span>
                    <span>Not worth taking at this price</span>
                  </div>
                )}
              </div>

              {/* Cost breakdown — collapsed */}
              {item.costBreakdown.length > 0 && (
                <>
                  <button className="eval-pricing-toggle" onClick={() => setShowAnalysis(!showAnalysis)}>
                    Cost breakdown <ChevronDown size={14} className={showAnalysis ? 'flip' : ''} />
                  </button>
                  {showAnalysis && (
                    <div className="eval-pricing-detail">
                      {item.costBreakdown.map((line) => (
                        <div key={line.label} className="analysis-row"><span>{line.label}</span><strong>{line.value ?? '-'}</strong></div>
                      ))}
                      {item.walkAwayPrice != null && item.walkAwayPrice < (item.suggestedPrice ?? item.price) && (
                        <div className="analysis-row"><span>Don't go below</span><strong>${item.walkAwayPrice.toLocaleString()}</strong></div>
                      )}
                    </div>
                  )}
                </>
              )}

              {/* Materials BOM */}
              <div className="bom-section">
                <div className="bom-header">
                  <button
                    className="eval-pricing-toggle"
                    onClick={() => {
                      if (!bom) return;
                      setShowBom(!showBom);
                    }}
                    disabled={!bom}
                  >
                    Materials list {bom && <ChevronDown size={14} className={showBom ? 'flip' : ''} />}
                  </button>
                  <button
                    className="bom-price-btn"
                    onClick={async () => {
                      const result = await priceMaterials(item.id);
                      if (result) { setBom(result); setShowBom(true); void reEstimate(); }
                    }}
                    disabled={bomLoading}
                  >
                    {bomLoading ? <><Loader2 size={13} className="spin" /> Pricing…</> : bom ? 'Refresh prices' : 'Price materials'}
                  </button>
                </div>
                {bom && showBom && (
                  <div className="bom-panel">
                    {bom.region && <p className="bom-region">Prices: {bom.region}</p>}
                    <table className="bom-table">
                      <thead>
                        <tr><th>Material</th><th>Qty</th><th>Unit $</th><th>Total</th><th></th></tr>
                      </thead>
                      <tbody>
                        {bom.materials.map((line, i) => (
                          <tr key={i} className={`bom-row confidence-${line.confidence}`}>
                            <td>
                              <span className="bom-name">{line.name}</span>
                              {line.description && <span className="bom-desc">{line.description}</span>}
                            </td>
                            <td>{line.quantity} {line.unit}</td>
                            <td>${line.unit_price_mid.toFixed(2)}</td>
                            <td>${line.total_mid.toFixed(2)}</td>
                            <td>
                              {line.source_url && (
                                <a href={line.source_url} target="_blank" rel="noopener noreferrer" className="bom-link">
                                  <ExternalLink size={12} />
                                </a>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="bom-total-row">
                          <td colSpan={3}>Estimated total</td>
                          <td>${bom.total_mid.toFixed(2)}</td>
                          <td></td>
                        </tr>
                        <tr className="bom-range-row">
                          <td colSpan={5}>Range: ${bom.total_low.toFixed(2)} – ${bom.total_high.toFixed(2)}</td>
                        </tr>
                      </tfoot>
                    </table>
                    {bom.notes && <p className="bom-notes">{bom.notes}</p>}
                  </div>
                )}
              </div>
            </div>
          )}

          {canTakeDecisionActions && (effectiveRec === 'take' || effectiveRec === 'take_at_price') && (item.considerations?.length ?? 0) > 0 && (
            <div className="detail-section quote-considerations">
              <div className="section-heading"><h3>A few other things to consider</h3></div>
              <p className="consider-note">These do not change the quote.</p>
              <ul className="reason-list">
                {item.considerations!.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Research Assist panel — shown whenever a brief exists */}
          {item.researchBrief && <ResearchAssistPanel brief={item.researchBrief} />}

          {/* Estimate delta panel — shown when enrichment improved the estimate */}
          {item.estimateDelta && item.estimateState === 'ready_final' && (
            <EstimateDeltaPanel delta={item.estimateDelta} />
          )}

          {/* Review job UI */}
          {canTakeDecisionActions && effectiveRec === 'review' && (
            <>
              <div className="detail-section review-contact-prompt">
                <div className="section-heading"><h3>Contact customer</h3></div>
                <p className="review-contact-note">Don't send a number yet. You need more info before you can price this.</p>
                {(contractorNotes || item.contractorNotes || item.customerNotes || item.scope) && (
                  <div className="review-customer-said">
                    <span className="context-label">{contractorNotes || item.contractorNotes ? 'Latest update' : 'What they said'}</span>
                    <p>{contractorNotes || item.contractorNotes || item.customerNotes || item.scope}</p>
                  </div>
                )}
                <div className="review-photo-note">
                  <span className="context-label">What they shared</span>
                  <p>{item.photos.length === 0
                    ? 'No photos attached.'
                    : item.photos.length === 1
                      ? '1 photo submitted. Not enough to scope this remotely.'
                      : `${item.photos.length} photos attached.`}
                  </p>
                </div>
              </div>
              {item.photos.length > 1 && (
                <div className="detail-section">
                  <div className="section-heading"><h3>Photos</h3><span>{item.photos.length} submitted</span></div>
                  <div className="photo-gallery">
                    {item.photos.map((src, i) => (
                      <button type="button" key={`${src}-${i}`} onClick={() => setPhotoIndex(i)} aria-label={`Open photo ${i + 1}`}>
                        <img src={src} alt="" loading="lazy" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {scopeAnalysis?.readyToQuote ? (
                <div className="detail-section scope-ready">
                  <div className="scope-ready-badge">Ready to quote</div>
                  {scopeAnalysis.context && (
                    <p className="review-contact-note">{scopeAnalysis.context}</p>
                  )}
                </div>
              ) : (
                <div className="detail-section">
                  <div className="section-heading"><h3>What to find out</h3></div>
                  {scopeLoading ? (
                    <div className="agent-loading">
                      <Loader2 size={15} className="spin" />
                      <span>Analyzing request...</span>
                    </div>
                  ) : scopeAnalysis && scopeAnalysis.questions.length > 0 ? (
                    <>
                      {scopeAnalysis.context && (
                        <p className="review-contact-note">{scopeAnalysis.context}</p>
                      )}
                      <ul className="reason-list">
                        {scopeAnalysis.questions.map((q, i) => (
                          <li key={i} className="caution">
                            <span className="reason-icon caution">{reasonGlyph('caution')}</span>
                            {q}
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                </div>
              )}
              <div className="detail-section">
                <div className="section-heading"><h3>Your notes</h3></div>
                <p className="review-contact-note">Add anything the customer told you. Rivet will review the full picture and either generate a quote or flag what's still needed.</p>
                <textarea
                  className="contractor-notes-input"
                  value={contractorNotes}
                  onChange={e => setContractorNotes(e.target.value)}
                  placeholder="e.g. Customer called back, said the deck boards on the east side are rotted but the frame is solid..."
                  rows={4}
                />
                <button
                  className="btn-save-notes"
                  onClick={() => refreshScope(contractorNotes)}
                  disabled={scopeLoading}
                >
                  {scopeLoading ? <><Loader2 size={14} className="spin" /> Reviewing...</> : 'Save & Recheck'}
                </button>
                {!scopeLoading && !scopeAnalysis?.readyToQuote && (
                  <div className="review-action-hint" style={{ marginTop: 12 }}>
                    <p className="review-hint-text">Still blocked? Use Quote Anyway in the action bar below.</p>
                  </div>
                )}
              </div>
            </>
          )}

          {/* Price editor */}
          {canTakeDecisionActions && effectiveRec !== 'review' && <div className="detail-section quote-editor">
            <div className="section-heading"><h3>Set your price</h3><span>Change it if needed</span></div>
            <label htmlFor="price" className="quote-label">Your {isCommercial ? 'invoice' : 'quote'} amount</label>
            <div className="price-input">
              <span>$</span>
              <input id="price" type="number" value={price} onChange={(e) => {
                const newPrice = Number(e.target.value);
                const prev = previousPriceRef.current;
                const changePercent = prev > 0 ? Math.abs(newPrice - prev) / prev : 0;
                const inferred = priceMoveReason(item.price, newPrice);

                setPrice(newPrice);

                if (!item.estimationRunId || newPrice === prev || !inferred) return;

                if (changePercent > 0.05) {
                  setPendingPrice(newPrice);
                  setShowReasonPicker(true);
                } else {
                  logPriceAdjustment(newPrice, inferred);
                }
              }} />
              <span>USD</span>
            </div>
            {showReasonPicker && pendingPrice !== null && (
              <div className="reason-picker">
                <p>Why are you changing the price? <strong>(required)</strong></p>
                <div className="reason-options">
                  {PRICE_REASON_LABELS.map(({ code, label }) => (
                    <button key={code} className="reason-option" onClick={() => {
                      logPriceAdjustment(pendingPrice, code);
                      setShowReasonPicker(false);
                      setPendingPrice(null);
                    }}>
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  className="reason-picker-back"
                  type="button"
                  onClick={() => {
                    // Revert price to previous value — user must pick a reason or undo
                    setPrice(previousPriceRef.current);
                    setShowReasonPicker(false);
                    setPendingPrice(null);
                  }}
                >
                  Revert price change
                </button>
              </div>
            )}
            <div className={`price-impact ${priceStatus}`}>
              <span className="impact-icon">{priceStatus === 'take' ? '\u2713' : priceStatus === 'review' ? '!' : '\u00d7'}</span>
              <div>
                <strong>{priceMessage}</strong>
                <small>${estimatedProfit.toLocaleString()} after direct expenses</small>
              </div>
            </div>
          </div>}

          {/* Customer/commercial details */}
          {isCommercial ? (
            <div className="detail-section">
              <div className="section-heading"><h3>Work order details</h3></div>
              <div className="context-grid">
                <div className="context-item"><span className="context-label"><Building2 size={14} /> Client</span><strong>{item.companyName}</strong></div>
                <div className="context-item"><span className="context-label"><Building2 size={14} /> Property</span><strong>{item.propertyName}</strong></div>
                <div className="context-item"><span className="context-label"><MapPin size={14} /> Unit</span><strong>{item.unitLabel}</strong></div>
                <div className="context-item"><span className="context-label"><FileText size={14} /> Work order</span><strong>{item.workOrderNumber}</strong></div>
                <div className="context-item"><span className="context-label"><User size={14} /> Requested by</span><strong>{item.requestedBy}<small>{item.requestedByRole}</small></strong></div>
                <div className="context-item"><span className="context-label"><Clock3 size={14} /> Requested date</span><strong>{item.requestedDate}</strong></div>
              </div>
              {item.scope && <div className="context-scope"><span className="context-label">Scope</span><p>{item.scope}</p></div>}
            </div>
          ) : (
            <div className="detail-section">
              <div className="section-heading"><h3>Customer details</h3></div>
              <div className="context-grid">
                <div className="context-item"><span className="context-label"><User size={14} /> Customer</span><strong>{item.customerName}</strong></div>
                {item.phone && <div className="context-item"><span className="context-label"><Phone size={14} /> Phone</span><strong>{item.phone}</strong></div>}
                {item.email && <div className="context-item"><span className="context-label"><Mail size={14} /> Email</span><strong>{item.email}</strong></div>}
                {item.address && <div className="context-item"><span className="context-label"><MapPin size={14} /> Service address</span><strong>{item.address}</strong></div>}
                {item.preferredDate && <div className="context-item"><span className="context-label"><Clock3 size={14} /> Preferred date</span><strong>{item.preferredDate}</strong></div>}
              </div>
              {item.customerNotes && <div className="context-scope"><span className="context-label">Customer notes</span><p>{item.customerNotes}</p></div>}
              {!canTakeDecisionActions && (contractorNotes || item.contractorNotes) && (
                <div className="context-scope"><span className="context-label">Notes</span><p>{contractorNotes || item.contractorNotes}</p></div>
              )}
            </div>
          )}

          {/* Photo gallery */}
          {item.photos.length > 1 && effectiveRec !== 'review' && (
            <div className="detail-section">
              <div className="section-heading"><h3>Photos</h3><span>{item.photos.length} photos</span></div>
              <div className="photo-gallery">
                {item.photos.map((src, i) => (
                  <button type="button" key={`${src}-${i}`} onClick={() => setPhotoIndex(i)} aria-label={`Open photo ${i + 1}`}>
                    <img src={src} alt="" loading="lazy" />
                  </button>
                ))}
              </div>
            </div>
          )}

        </div>

        {/* Action feedback */}
        {actionError && (
          <div className="drawer-action-feedback error">{actionError}</div>
        )}
        {actionSuccess && (
          <div className="drawer-action-feedback success">{actionSuccess}</div>
        )}

        {pendingRecPrompt && actionPrompt && (
          <div className="reason-picker action-reason-picker">
            <p>{pendingRecPrompt.title}</p>
            <div className="reason-options">
              {pendingRecPrompt.options.map(({ code, label }) => (
                <button
                  key={code}
                  className="reason-option"
                  disabled={actionLoading}
                  onClick={() => {
                    const intent = actionPrompt.intent;
                    setActionPrompt(null);
                    if (intent === 'approve') void executeApprove(code);
                    else void executeDecline(code);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <button className="reason-picker-back" type="button" onClick={() => setActionPrompt(null)} disabled={actionLoading}>
              Back
            </button>
          </div>
        )}

        {canOperateJob ? (
          <div className="drawer-actions triple">
            <button
              className="btn-secondary"
              onClick={openSchedule}
              disabled={scheduleLoading}
            >
              {item.opStatus === 'scheduled' ? 'Reschedule' : 'Schedule'}
            </button>
            <button
              className="btn-primary-cta review"
              onClick={requestCustomerPayment}
              disabled={paymentLoading || item.billingStatus === 'paid' || isCommercial}
            >
              {item.billingStatus === 'paid'
                ? 'Invoice Paid'
                : paymentLoading
                  ? 'Sending...'
                  : balanceDue != null && balanceDue > 0
                    ? `Send $${balanceDue.toLocaleString()}`
                    : 'Send Invoice'} <ArrowRight size={17} />
            </button>
            <button className="btn-primary-cta take" onClick={() => setShowCloseOut(true)}>
              Mark Complete <ArrowRight size={17} />
            </button>
          </div>
        ) : item.opStatus === 'completed' && canInvoice ? (
          <div className="drawer-actions">
            <button className="btn-secondary" onClick={onClose}>Close</button>
            <button
              className="btn-primary-cta review"
              onClick={requestCustomerPayment}
              disabled={paymentLoading}
            >
              {paymentLoading
                ? 'Sending...'
                : balanceDue != null && balanceDue > 0
                  ? `Send $${balanceDue.toLocaleString()}`
                  : 'Send Invoice'} <ArrowRight size={17} />
            </button>
          </div>
        ) : item.opStatus === 'quoted' ? (
          <div className="drawer-actions quoted-waiting">
            <p>Estimate sent. Waiting on the customer.</p>
          </div>
        ) : !canTakeDecisionActions ? (
          <div className="drawer-actions">
            <button className="btn-secondary" onClick={onClose}>
              Close
            </button>
          </div>
        ) : (
          <div className={`drawer-actions ${effectiveRec === 'review' && !reviewOverride ? 'triple' : ''}`}>
            <button className="btn-secondary" onClick={requestDecline} disabled={actionLoading || !!actionPrompt || showReasonPicker}>
              Decline
            </button>
            {effectiveRec === 'review' && !reviewOverride ? (
              <>
                {contactHref ? (
                  <a className={`btn-primary-cta ${effectiveRec}`} href={contactHref}>
                    {ctaLabel}<ArrowRight size={17} />
                  </a>
                ) : (
                  <button className={`btn-primary-cta ${effectiveRec}`} disabled>
                    Contact Customer
                  </button>
                )}
                <button
                  className="btn-primary-cta take"
                  type="button"
                  onClick={() => setReviewOverride(true)}
                  disabled={actionLoading || !!actionPrompt || showReasonPicker}
                >
                  Quote Anyway <ArrowRight size={17} />
                </button>
              </>
            ) : (
              <button
                className={`btn-primary-cta ${effectiveRec}${sendBlock.blocked ? ' cta-blocked' : ''}`}
                onClick={requestApprove}
                disabled={actionLoading || !!actionPrompt || showReasonPicker || sendBlock.blocked}
                title={sendBlock.blocked ? (sendBlock as any).reason : undefined}
              >
                {actionLoading ? (
                  <><Loader2 size={17} className="spin" /> Processing...</>
                ) : sendBlock.blocked ? (
                  <><Loader2 size={17} className="spin" /> {(sendBlock as any).reason ?? 'Finalizing…'}</>
                ) : showReasonPicker ? (
                  <>Pick a reason above first</>
                ) : (
                  <>{ctaLabel}<ArrowRight size={17} /></>
                )}
              </button>
            )}
          </div>
        )}
      </aside>
      {photoIndex != null && item.photos[photoIndex] && (
        <PhotoViewer
          photos={item.photos}
          index={photoIndex}
          title={item.title}
          onIndex={setPhotoIndex}
          onClose={() => setPhotoIndex(null)}
        />
      )}
      {quoteResult && (
        <div className="complete-modal-backdrop" onMouseDown={e => e.stopPropagation()}>
          <div className="complete-modal quote-sent-modal" role="dialog" aria-labelledby="quote-sent-title" onMouseDown={e => e.stopPropagation()}>
            <div className="quote-sent-mark" aria-hidden="true"><Check size={28} /></div>
            <h2 id="quote-sent-title">{quoteResult.commercial ? 'Work order accepted' : 'Estimate sent'}</h2>
            <p className="quote-sent-amount">${quoteResult.price.toLocaleString()}</p>
            <p className="complete-modal-lead">
              {item.customerName || 'The customer'} gets this from your business
              {item.email ? <> at <strong>{item.email}</strong></> : null}.
            </p>
            {quoteResult.emailSent ? (
              <p className="quote-sent-note">The job stays Quoted until they accept it.</p>
            ) : (
              <p className="closeout-error">The estimate was saved, but the email did not send.</p>
            )}
            <button className="btn-primary-cta take" type="button" onClick={() => { setQuoteResult(null); onClose(); }}>
              Done
            </button>
          </div>
        </div>
      )}
      {paymentResult && (
        <div className="complete-modal-backdrop" onMouseDown={e => e.stopPropagation()}>
          <div className="complete-modal quote-sent-modal" role="dialog" aria-labelledby="payment-sent-title" onMouseDown={e => e.stopPropagation()}>
            <div className="quote-sent-mark" aria-hidden="true"><Check size={28} /></div>
            <h2 id="payment-sent-title">{paymentResult.emailSent ? 'Invoice sent' : 'Invoice link ready'}</h2>
            {paymentResult.amount != null && (
              <p className="quote-sent-amount">
                ${paymentResult.amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </p>
            )}
            <p className="complete-modal-lead">
              {paymentResult.emailSent ? (
                <>
                  {item.customerName || 'The customer'} gets the payment link
                  {item.email ? <> at <strong>{item.email}</strong></> : null}.
                </>
              ) : (
                'The link was created, but the email did not send. It is on your clipboard if you want to send it yourself.'
              )}
            </p>
            {balanceDue != null && balanceDue > 0 && (
              <p className="quote-sent-note">This is the remaining balance after the deposit.</p>
            )}
            <button className="btn-primary-cta take" type="button" onClick={() => { setPaymentResult(null); onClose(); }}>
              Done
            </button>
          </div>
        </div>
      )}
      {showScheduleForm && (
        <ScheduleModal
          title={item.opStatus === 'scheduled' ? 'Reschedule job' : 'Schedule job'}
          customer={item.customerName}
          month={calendarMonth}
          selectedDate={scheduleDate}
          selectedTime={scheduleTime}
          customTimeOpen={customTimeOpen}
          error={scheduleError}
          loading={scheduleLoading}
          onClose={() => !scheduleLoading && setShowScheduleForm(false)}
          onMonth={setCalendarMonth}
          onDate={(key, month) => {
            setScheduleDate(key);
            setCalendarMonth(month);
          }}
          onTime={(time) => {
            setScheduleTime(time);
            setCustomTimeOpen(false);
          }}
          onCustomOpen={() => setCustomTimeOpen(true)}
          onCustomTime={setScheduleTime}
          onSave={executeSchedule}
        />
      )}
      {showCloseOut && (
        <div className="complete-modal-backdrop" onMouseDown={() => !closeOutLoading && setShowCloseOut(false)}>
          <div className="complete-modal" onMouseDown={e => e.stopPropagation()} role="dialog" aria-labelledby="complete-job-title">
            <div className="complete-modal-header">
              <h2 id="complete-job-title">Complete job</h2>
              <button className="drawer-close" type="button" onClick={() => setShowCloseOut(false)} aria-label="Close" disabled={closeOutLoading}>
                <X size={20} />
              </button>
            </div>
            <p className="complete-modal-lead">Add what actually happened. Saving this marks the job completed.</p>
            <label>
              Hours worked
              <input
                type="number"
                step="0.25"
                min="0.25"
                placeholder="3.5"
                value={closeOutHours}
                onChange={e => setCloseOutHours(e.target.value)}
                autoFocus
              />
            </label>
            <label>
              Materials cost
              <input
                type="number"
                step="1"
                min="0"
                placeholder={String(item.costs || 0)}
                value={closeOutMaterials}
                onChange={e => setCloseOutMaterials(e.target.value)}
              />
            </label>
            <label>
              Amount charged
              <input
                type="number"
                step="1"
                min="0"
                value={closeOutRevenue}
                onChange={e => setCloseOutRevenue(e.target.value)}
              />
            </label>
            <label>
              Notes
              <textarea
                rows={4}
                placeholder="Anything unusual about the job"
                value={closeOutNotes}
                onChange={e => setCloseOutNotes(e.target.value)}
              />
            </label>
            {closeOutError && <p className="closeout-error">{closeOutError}</p>}
            <div className="complete-modal-actions">
              <button className="btn-secondary" type="button" onClick={() => setShowCloseOut(false)} disabled={closeOutLoading}>
                Cancel
              </button>
              <button className="btn-primary-cta take" type="button" onClick={executeCloseOut} disabled={closeOutLoading || !closeOutHours}>
                {closeOutLoading ? <><Loader2 size={17} className="spin" /> Saving...</> : <>Complete job <ArrowRight size={17} /></>}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ScheduleModal({
  title, customer, month, selectedDate, selectedTime, customTimeOpen, error, loading,
  onClose, onMonth, onDate, onTime, onCustomOpen, onCustomTime, onSave,
}: {
  title: string;
  customer: string;
  month: Date;
  selectedDate: string;
  selectedTime: string;
  customTimeOpen: boolean;
  error: string | null;
  loading: boolean;
  onClose: () => void;
  onMonth: (month: Date) => void;
  onDate: (key: string, month: Date) => void;
  onTime: (time: string) => void;
  onCustomOpen: () => void;
  onCustomTime: (time: string) => void;
  onSave: () => void;
}) {
  const todayKey = toDateKey(new Date());
  const selected = selectedDate
    ? new Date(`${selectedDate}T${selectedTime || '00:00'}:00`)
    : null;
  const summary = selected && !Number.isNaN(selected.getTime()) && selectedTime
    ? selected.toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : selected && !Number.isNaN(selected.getTime())
      ? selected.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
      : 'Pick a day and a time';

  return (
    <div className="complete-modal-backdrop" onMouseDown={onClose}>
      <div className="complete-modal schedule-modal" onMouseDown={e => e.stopPropagation()} role="dialog" aria-labelledby="schedule-job-title">
        <div className="complete-modal-header">
          <div>
            <h2 id="schedule-job-title">{title}</h2>
            <p className="schedule-customer">{customer}</p>
          </div>
          <button className="drawer-close" type="button" onClick={onClose} aria-label="Close" disabled={loading}>
            <X size={20} />
          </button>
        </div>

        <div className="schedule-cal-head">
          <strong>{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</strong>
          <div className="schedule-cal-nav">
            <button type="button" aria-label="Previous month" onClick={() => onMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>
              <ChevronLeft size={18} />
            </button>
            <button type="button" aria-label="Next month" onClick={() => onMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>
              <ChevronRight size={18} />
            </button>
          </div>
        </div>

        <div className="schedule-calendar" role="grid">
          {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((label, i) => (
            <span key={`${label}-${i}`} className="schedule-dow">{label}</span>
          ))}
          {calendarCells(month).map(({ date, inMonth }) => {
            const key = toDateKey(date);
            const selectedDay = key === selectedDate;
            return (
              <button
                key={key}
                type="button"
                className={`schedule-day${inMonth ? '' : ' out'}${key === todayKey ? ' today' : ''}${selectedDay ? ' selected' : ''}`}
                aria-pressed={selectedDay}
                onClick={() => onDate(key, startOfMonth(date))}
              >
                {date.getDate()}
              </button>
            );
          })}
        </div>

        <div>
          <p className="schedule-time-label">Arrival time</p>
          <div className="schedule-times">
            {SCHEDULE_TIMES.map(time => (
              <button
                key={time}
                type="button"
                className={`schedule-time${selectedTime === time && !customTimeOpen ? ' selected' : ''}`}
                aria-pressed={selectedTime === time && !customTimeOpen}
                onClick={() => onTime(time)}
              >
                {formatClock(time)}
              </button>
            ))}
            <button
              type="button"
              className={`schedule-time${customTimeOpen ? ' selected' : ''}`}
              onClick={onCustomOpen}
            >
              Other
            </button>
          </div>
          {customTimeOpen && (
            <input
              className="schedule-custom-time"
              type="time"
              value={selectedTime}
              onChange={e => onCustomTime(e.target.value)}
            />
          )}
        </div>

        <p className="schedule-summary">{summary}</p>
        {error && <p className="closeout-error">{error}</p>}
        <div className="complete-modal-actions">
          <button className="btn-secondary" type="button" onClick={onClose} disabled={loading}>Cancel</button>
          <button className="btn-primary-cta take" type="button" onClick={onSave} disabled={loading || !selectedDate || !selectedTime}>
            {loading ? <><Loader2 size={17} className="spin" /> Saving...</> : <>Schedule job <ArrowRight size={17} /></>}
          </button>
        </div>
      </div>
    </div>
  );
}

function EnrichmentStatusChips({ status }: { status?: EnrichmentStatus }) {
  if (!status) return null;

  const chips: { label: string; cls: string }[] = [];

  for (const [stage, label] of [['research', 'Research'], ['bom', 'BOM pricing'], ['reestimate', 'Re-estimating']] as const) {
    const s = status[stage]?.status;
    if (!s || s === 'succeeded' || s === 'skipped') continue;
    if (s === 'pending' || s === 'running') chips.push({ label: `${label}…`, cls: 'enrichment-pending' });
    if (s === 'failed') chips.push({ label: `${label} failed`, cls: 'enrichment-failed' });
  }

  if (chips.length === 0) return null;

  return (
    <>
      {chips.map((c, i) => (
        <span key={i} className={`status-badge ${c.cls}`}>{c.label}</span>
      ))}
    </>
  );
}

function EstimateDeltaPanel({ delta }: { delta: EstimateDelta }) {
  const sign = delta.delta_amount >= 0 ? '+' : '';
  const cls = delta.delta_amount >= 0 ? 'positive' : 'negative';
  const reasonLabel = delta.reason_flags.includes('research') && delta.reason_flags.includes('bom')
    ? 'Research + material pricing'
    : delta.reason_flags.includes('research') ? 'AI research'
    : delta.reason_flags.includes('bom') ? 'Material pricing'
    : 'Re-estimate';

  return (
    <div className={`detail-section estimate-delta-panel ${cls}`}>
      <div className="section-heading"><h3>Estimate updated</h3><span>{reasonLabel}</span></div>
      <div className="delta-row">
        <div className="delta-stat">
          <span className="eval-stat-label">Was</span>
          <span className="eval-stat-value">${delta.previous_price.toLocaleString()}</span>
        </div>
        <ArrowRight size={16} className="delta-arrow" />
        <div className="delta-stat">
          <span className="eval-stat-label">Now</span>
          <span className="eval-stat-value">${delta.new_price.toLocaleString()}</span>
        </div>
        <div className={`delta-change ${cls}`}>
          {sign}${Math.abs(delta.delta_amount).toLocaleString()} ({sign}{delta.delta_pct}%)
        </div>
      </div>
    </div>
  );
}

function ResearchAssistPanel({ brief }: { brief: ResearchBrief }) {
  const [expanded, setExpanded] = useState(false);
  const topAssumptions = brief.taskSequence.slice(0, 3);
  const topUnknowns = brief.criticalUnknowns.slice(0, 3);

  return (
    <div className="detail-section research-assist-panel">
      <div className="section-heading">
        <h3>Research Assist</h3>
        <button className="eval-pricing-toggle" onClick={() => setExpanded(!expanded)}>
          {brief.probableJobArchetype} <ChevronDown size={14} className={expanded ? 'flip' : ''} />
        </button>
      </div>
      {topAssumptions.length > 0 && (
        <div className="research-assumptions">
          <span className="context-label">Likely scope</span>
          <ul className="reason-list">
            {topAssumptions.map((step, i) => (
              <li key={i} className="check">
                <span className="reason-icon check">{reasonGlyph('check')}</span>
                {step}
              </li>
            ))}
          </ul>
        </div>
      )}
      {topUnknowns.length > 0 && (
        <div className="research-unknowns">
          <span className="context-label">Confirm before quoting</span>
          <ul className="reason-list">
            {topUnknowns.map((q, i) => (
              <li key={i} className="caution">
                <span className="reason-icon caution">{reasonGlyph('caution')}</span>
                {q}
              </li>
            ))}
          </ul>
        </div>
      )}
      {expanded && (
        <>
          {brief.hiddenWorkCandidates.length > 0 && (
            <div className="research-hidden-work">
              <span className="context-label">Often missed</span>
              <ul className="reason-list">
                {brief.hiddenWorkCandidates.map((item, i) => (
                  <li key={i} className="caution">
                    <span className="reason-icon caution">{reasonGlyph('caution')}</span>
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {brief.scopeRisks.length > 0 && (
            <div className="research-risks">
              <span className="context-label">Scope risks</span>
              <ul className="reason-list">
                {brief.scopeRisks.map((risk, i) => (
                  <li key={i} className="x">
                    <span className="reason-icon x">{reasonGlyph('x')}</span>
                    {risk}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {brief.confidenceNotes && (
            <p className="review-contact-note">{brief.confidenceNotes}</p>
          )}
        </>
      )}
    </div>
  );
}
