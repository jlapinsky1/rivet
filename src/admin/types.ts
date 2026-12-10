import type { LucideIcon } from 'lucide-react';
import { BarChart3, Briefcase, CalendarDays, Home, Users } from 'lucide-react';

export type Recommendation = 'take' | 'take_at_price' | 'review' | 'pass';
export type WorkSource = 'customer_request' | 'commercial_work_order' | 'owner_created';
export type CustomerType = 'individual' | 'organization';
export type OperationalStatus = 'needs_review' | 'quoted' | 'approved' | 'scheduled' | 'in_progress' | 'completed' | 'declined';
export type BillingStatus = 'not_invoiced' | 'deposit_pending' | 'payment_pending' | 'partially_paid' | 'paid' | 'overdue';

export type ReasonItem = { icon: 'check' | 'caution' | 'x'; text: string };

export type EstimateLine = { label: string; value: string | null };

export type MaterialLine = {
  name: string;
  description?: string;
  quantity: number;
  unit: string;
  unit_price_low: number;
  unit_price_mid: number;
  unit_price_high: number;
  total_mid: number;
  source_url?: string;
  confidence: 'high' | 'medium' | 'low';
};

export type MaterialsBom = {
  materials: MaterialLine[];
  total_low: number;
  total_mid: number;
  total_high: number;
  region?: string;
  notes?: string;
};

export type ResearchBriefMaterial = {
  item: string;
  lowQty?: number;
  highQty?: number;
  unit?: string;
  unitCostHint?: string;
};

export type EnrichmentStageStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped';

export type EnrichmentStage = {
  status: EnrichmentStageStatus;
  enqueued_at?: string;
  started_at?: string;
  completed_at?: string;
  last_error?: string | null;
};

export type EnrichmentStatus = {
  research?: EnrichmentStage;
  bom?: EnrichmentStage;
  reestimate?: EnrichmentStage;
};

export type EstimateState =
  | 'pending_enrichment'
  | 'ready_initial'
  | 'ready_final'
  | 'ready_initial_with_warning'
  | 'failed_enrichment';

export type EstimateDelta = {
  previous_price: number;
  new_price: number;
  delta_amount: number;
  delta_pct: number;
  previous_hours: number | null;
  new_hours: number | null;
  reason_flags: string[];
  recorded_at: string;
};

export type ResearchBrief = {
  probableJobArchetype: string;
  taskSequence: string[];
  materialsLikely: ResearchBriefMaterial[];
  laborComplexityBand: 'low' | 'standard' | 'high';
  scopeRisks: string[];
  hiddenWorkCandidates: string[];
  criticalUnknowns: string[];
  confidenceNotes: string;
  sourceSummary: { types: string[]; overallConfidence: number };
};

export type WorkItem = {
  id: number;
  title: string;
  source: WorkSource;
  customerType: CustomerType;
  customerName: string;
  customerSub?: string;
  location: string;
  travel: string;
  profit: number;
  hours: string;
  hoursNum: number;
  rate: string;
  rateNum: number;
  recommendation: Recommendation;
  intakeRecommendation?: Recommendation;
  suggestedPrice?: number;
  walkAwayPrice?: number;
  lookFirst?: string;
  /** Extra facts on a quoted job. They do not hold the number. */
  considerations?: string[];
  confidence: number;
  description: string;
  price: number;
  quotedPrice?: number;
  depositAmount?: number;
  depositConfirmedAt?: string;
  costs: number;
  costBreakdown: EstimateLine[];
  reasons: ReasonItem[];
  photos: string[];
  opStatus: OperationalStatus;
  billingStatus: BillingStatus;
  preferredDate?: string;
  phone?: string;
  email?: string;
  address?: string;
  customerNotes?: string;
  companyName?: string;
  propertyName?: string;
  unitLabel?: string;
  workOrderNumber?: string;
  requestedBy?: string;
  requestedByRole?: string;
  requestedDate?: string;
  scope?: string;
  serviceType: string;
  estimationRunId?: string;
  createdAt?: string;
  completedAt?: string;
  scopeAnalysis?: { readyToQuote: boolean; questions: string[]; context: string };
  contractorNotes?: string;
  materialsBom?: MaterialsBom;
  researchBrief?: ResearchBrief;
  enrichmentStatus?: EnrichmentStatus;
  estimateState?: EstimateState;
  estimateVersion?: number;
  estimateDelta?: EstimateDelta;
  estimateFinalizedAt?: string;
  /** When false, this job does not move this week's earned $ or hours left. */
  countsTowardCurrentWeek?: boolean;
};

export type Company = {
  id: number;
  name: string;
  contactName: string;
  contactRole: string;
  phone: string;
  email: string;
  totalRevenue: number;
  properties: Property[];
};

export type Property = {
  id: number;
  name: string;
  address: string;
  unitCount: number;
  workOrderCount: number;
  units: string[];
};

export type IndividualCustomer = {
  id: number;
  name: string;
  phone: string;
  email: string;
  address: string;
  jobCount: number;
  totalRevenue: number;
};

// ─── Static seed data (for tests only - UI fetches from Supabase) ───

import { demoWorkItems } from '../demo/seed';
import { demoIndividuals, demoCompanies } from '../demo/customers';

/** @deprecated Use useWorkItems hook for UI. Kept for pipeline regression tests. */
export const workItems: WorkItem[] = demoWorkItems;
/** @deprecated Use useCustomers hook for UI. Kept for tests. */
export const companies: Company[] = demoCompanies;
/** @deprecated Use useCustomers hook for UI. Kept for tests. */
export const individuals: IndividualCustomer[] = demoIndividuals;

export const navItems: { label: string; icon: LucideIcon; count?: number }[] = [
  { label: 'Home', icon: Home },
  { label: 'Work', icon: Briefcase },
  { label: 'Schedule', icon: CalendarDays },
  { label: 'Customers', icon: Users },
  { label: 'Reports', icon: BarChart3 },
];

export const settingsNav = [
  'Business',
  'Profitability Planner',
  'Pricing & Costs',
  'Services',
  'Decision Rules',
  'Quote Form',
  'Service Area',
  'Commercial',
  'Notifications',
  'Integrations',
  'Advanced Engine',
  'Billing / Subscription',
  'Decision Lab',
];
