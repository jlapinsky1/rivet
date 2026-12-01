# Rivet — Claude Code Project Guide

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the full system design.

## Quick Reference

- **Stack**: React 18, TypeScript, Vite 5, Tailwind CSS, Supabase, Netlify Functions
- **Test**: `npm test` (vitest)
- **Sim**: `npm run sim` (Mason week clocks → `docs/SIMULATION.md`)
- **Mason SQL**: `npm run seed:sql` → `supabase/refresh-mason-production.sql`
- **Tune report**: `npm run tune-report -- --demo` (or live last 7 days). Monday 14:00 UTC: `weekly-tuning-report` emails `TUNING_REPORT_EMAIL`
- **Typecheck**: `npm run typecheck`
- **Build**: `npm run build`
- **Dev**: `npm run dev` (Vite) / `netlify dev` (with Functions)

## Critical Invariants (never violate)

| Tier | File | Owns | Never touches |
|------|------|------|---------------|
| **AI Prompt** | `extract.ts` / `netlify/functions/extract.ts` | Job classification + structured facts | Labor hours, costs, prices |
| **Deterministic Code** | `baselines.ts` + `estimator.ts` | Trade rules, labor/material ranges | Business-specific data |
| **Business Calibration** | `estimator.ts` (applyCalibration) | Per-business multipliers from actuals | Global baselines (never overwrite) |
| **Business Economics** | `types.ts` (BusinessEconomicsConfig) | Owner rates, margins, thresholds | Trade classifications or rules |

- AI never returns hours/costs/prices
- `ANTHROPIC_API_KEY` is server-side only (Netlify Function), never in browser
- Owner labor is an opportunity cost, NOT in `totalDirectCost`
- `EconomicJob` has dual profit views: `contributionProfit` (cash) and `ownerAdjustedProfit` (time-value, analytical only)
- Labor hours vs capacity hours are distinct: `contributionPerLaborHour` measures work productivity, `contributionPerCapacityHour` measures schedule productivity
- `minimumHourlyRate` = minimum contribution profit per labor hour (not stacked on ownerOpportunityRate)
- `weeklyEarningsGoal` and `requiredContributionPerCapacityHour` are contribution-profit metrics
- `estimatedQuoteRange` is market-rate pricing (laborHours * targetRate + directCosts) — NOT floored at minimumAcceptablePrice
- `minimumAcceptablePrice` is a scalar floor = max of all pricing floors (minimumJob, margin, absoluteProfit, laborProductivity, weeklyCapacityPace)
- `recommendedQuote` = `estimatedQuoteRange.expected` — can be below `minimumAcceptablePrice`
- When `evaluatedPrice < minimumAcceptablePrice`, Send the week-ask (`take_at_price`). Walk-away = max of min-job / margin / profit / labor floors (no week pace). Pass only if the job will not fit remaining hours.
- Truck copy is Send $X, Look first: {named check}, or Pass. Conservative low-end hours never force Look first.
- Week clock is live from this Monday–Sunday: completed (`completed_at` else `created_at`) + scheduled/in_progress/approved. Quoted / needs_review do not count. Not hardcoded to weekday names.
- Replay after engine changes: `npm run sim`. Refresh Mason in prod: `supabase/refresh-mason-production.sql` (Mason `business_id` only).
- Confidence and risk reasons are always preserved on PASS recommendations (economics don't hide estimation uncertainty)
- Feedback loop captures 4 parts every time: Rivet's estimate → human adjustments → owner decision (with situational snapshot + reason_code) → actual outcome
- Rec misses must be logged: Pass they take (`REC_OVERRIDE_PASS`), Send they decline (`REC_SHOULD_HAVE_PASSED` / `REC_DONT_WANT_CUSTOMER`), Look first they close (`REC_LOOK_FIRST_CLEAR` / `REC_SHOULD_HAVE_SENT`). Price moves log too-high / too-low from direction.
- `OwnerDecision.decisionSnapshot` captures time/capacity/financial/queue context at decision time (not estimation time)
- Weekly miss write-up: `npm run tune-report`. Scheduled `weekly-tuning-report` emails `TUNING_REPORT_EMAIL`. Tune from the report — do not invent hours.
- Calibration only from completed-job actuals, never from human estimate edits
- Unknown `jobFamily` → always Review, never auto-Pass
- Estimation runs are immutable, adjustments are append-only
- **All data is tenant-scoped** via `business_id` (UUID) + RLS policies
- UI fetches data via hooks (`useWorkItems`, `useCustomers`) — never from static imports
- All WorkItems are serviceType 'Handyman' (regression tested)
- App code never changes between demo and real accounts
- All baselines marked `needs_domain_validation`

## Key Files

```
src/lib/AuthProvider.tsx    — Supabase auth + business context provider
src/hooks/useWorkItems.ts   — Tenant-scoped work items from Supabase
src/hooks/useCustomers.ts   — Tenant-scoped customers/companies from Supabase
src/admin/RivetApp.tsx      — Login + dashboard entry (mounted at /login route)
src/admin/useWorkItems.ts   — Work items hook used by admin dashboard (also Supabase-backed)
src/admin/useAskRivet.ts    — Ask Rivet chat hook: SSE stream, navigate event → navigateTo/clearNavigate
src/admin/AskRivetPanel.tsx — Chat panel UI (messages, chips, thinking indicator, embedded mobile mode)
src/admin/RivetDashboard.tsx — Dashboard shell; watches navigateTo to flip screen + set pendingSettingsSection
src/admin/screens.tsx       — All screen + settings components; ProfitabilityPlanner (dark slider card),
                              MileageCalculator (inline in Pricing & Costs); IntegrationsSettings (Stripe Connect);
                              BUILT_SECTIONS gates nav visibility
src/estimator/              — Pipeline + weekContext, truckCopy, simulate, applyLiveRecommendations, decisionFeedback, tuningReport
src/estimator/__tests__     — estimator / decision / pipeline / week / sim / feedback / tuning
netlify/functions/weekly-tuning-report.ts — Monday miss rollup (email if TUNING_REPORT_EMAIL)
src/admin/DecisionLab.tsx   — Internal evaluation page (Settings > Decision Lab, access-gated)
src/admin/WorkDetailDrawer.tsx — Price editing + adjustment logging + owner decision recording (rec misses ask why)
src/demo/seed.ts            — Mason Home Services seed data (runs real pipeline, used by tests)
src/demo/customers.ts       — 13 residential + 2 commercial customers (test reference data)
netlify/functions/extract.ts — Server-side Claude API
supabase/migrations/020_multi_tenant.sql — Multi-tenant foundation (businesses, memberships, RLS)
supabase/migrations/021_handyman_tenant_tables.sql — work_items, customers, companies, properties
supabase/migrations/023_work_item_completed_at.sql — completed_at trigger
supabase/seed-mason-data.sql — Business + membership + customers + companies for demo account
supabase/refresh-mason-production.sql — Mason-only wipe + current engine inserts
supabase/seed-data.sql       — Inserts only (empty DB)
supabase/migrations/022_feedback_loop.sql — owner_decisions table + quoted_price on actual_outcomes
src/pages/WorkItemQuote.jsx   — Customer-facing quote acceptance page (/quote/w/:token)
src/pages/WorkItemQuote.css   — Quote page styles (Rivet green branding)
netlify/functions/send-work-item-quote.js    — Unified quote sending (UI + agent), dual auth
netlify/functions/get-work-item-quote.js     — Customer-safe quote DTO lookup by token
netlify/functions/accept-work-item-quote.js  — Accept quote (plain or Stripe deposit with 1% fee)
netlify/functions/stripe-connect-start.js    — Create standard connected account + onboarding link
netlify/functions/stripe-connect-callback.js — Return URL after Stripe onboarding
netlify/functions/stripe-connect-webhook.js  — Platform webhook (account.updated, deposit, invoice events)
netlify/functions/stripe-connect-disconnect.js — Remove Stripe link from business
netlify/functions/stripe-monthly-reconcile.js — Scheduled 1st-of-month: enforce $99 min (invoice difference if 1% fees < $99)
public/embed.js               — Drop-in embeddable quote form (inline + popup modes)
src/pages/VerticalQuoteForm.jsx — Quote request form (embed-aware via ?embed=1)
src/pages/HostedQuoteForm.jsx  — Route wrapper for /request/:slug
```

## Decision Lab

Internal-only evaluation page under Settings. Access-gated: `localStorage.rivet_lab = '1'` or `?lab=1` URL param.

Shows estimation runs table, full pipeline detail view, filters (customer, trade, recommendation, completed/pending, human-adjusted, confidence), export (JSON/CSV), and summary metrics (median errors, human-adjusted ratio, Rivet-vs-human accuracy).

## Demo Account (Mason Home Services)

Login: `mason@myrivet.io` — one-time code emailed from `/login`. Contractor sign-up is `/signup`. No password.

Seeded account treated identically to a real customer. No special code paths.

### Seed Order (Supabase SQL Editor):
1. `supabase/schema.sql` — estimation tables
2. `supabase/migrations/020_multi_tenant.sql` — businesses, memberships, RLS
3. `supabase/migrations/021_handyman_tenant_tables.sql` — work_items, customers, companies, properties
4. `supabase/migrations/023_work_item_completed_at.sql` — `completed_at` + trigger
5. `supabase/seed-demo-user.sql` — creates auth user
6. `supabase/seed-mason-data.sql` — business, membership, customers, companies, properties
7. Fresh engine rows: `npx tsx supabase/generate-seed-sql.ts` then `supabase/refresh-mason-production.sql` in production (Mason-only wipe + insert). First-time empty DB can use `supabase/seed-data.sql`.
8. Open dispatch jobs: `supabase/mason-open-dispatch.sql`. Leave `preferred_date` empty. A date of today drops off Jobs tomorrow and does not become completed. Completed rows only show on the day they were finished.

- Business UUID: `a0000000-0000-0000-0000-000000000001`
- 22 work items (10 pending + 12 completed) generated through real estimator pipeline
- 12 actual outcomes, multiple human adjustment entries with various reason codes
- All data scoped to Mason's business_id — never visible to other accounts
