import { useState, useMemo, useEffect } from 'react';
import type { WorkItem, OperationalStatus } from './types';
import { settingsNav } from './types';
import { useCustomers } from '../hooks/useCustomers';
import { useWorkItemsContext } from './WorkItemsContext';
import { useSettings } from './useSettings';
import { useAuth } from '../lib/AuthProvider';
import { useGoalData } from './useGoalData';
import { MetricCard, WorkRecommendationCard, WorkRow, RecPill, StatusBadge, sourceLabel, shouldShowRecommendationPill } from './components';
import { DecisionLab, isDecisionLabEnabled } from './DecisionLab';
import {
  ArrowRight, Building2, ChevronDown, ChevronRight,
  Clock3, Copy, ExternalLink, Filter, MapPin, Phone, Mail, Plus, TrendingUp,
  User, Wallet, Zap, Briefcase, DollarSign, Target, Percent, Clock,
} from 'lucide-react';
import { getDefaultQuoteFormConfig, mergeQuoteFormConfig } from '../utils/quoteFormConfig';
import ServiceAreaAdmin from '../pages/ServiceAreaAdmin';

/* ===== HOME ===== */
export function HomeScreen({ onOpenItem }: { onOpenItem: (item: WorkItem) => void }) {
  const { workItems, loading } = useWorkItemsContext();
  const { settings } = useSettings();
  const goal = useGoalData(settings);
  const needsReview = workItems.filter((w) => w.opStatus === 'needs_review');
  const lead = needsReview[0];

  const fmt = (n: number) => '$' + n.toLocaleString();
  return (
    <div className="dashboard">
      <p className="dashboard-intro">Here's what matters today.</p>
      <section className="summary-grid">
        <MetricCard
          value={fmt(goal.earnedThisWeek)}
          label="Earned this week"
          detail={`${fmt(goal.weeklyTarget)} goal`}
          icon={TrendingUp}
          progress={goal.progressPct}
        />
        <MetricCard
          value={`${goal.availableHours} hrs`}
          label="Available this week"
          detail={`${goal.scheduledJobs} jobs scheduled`}
          icon={Clock3}
        />
        <MetricCard
          value={goal.earnedThisWeek >= goal.weeklyTarget ? 'Goal reached' : `$${Math.max(0, goal.weeklyTarget - goal.earnedThisWeek).toLocaleString()}`}
          label="Still needed this week"
          detail={goal.earnedThisWeek >= goal.weeklyTarget ? `${fmt(goal.weeklyTarget)} goal hit` : `${goal.availableHours} hrs remaining`}
          icon={Zap}
          accent
        />
        <MetricCard
          value={String(needsReview.length)}
          label="Need review"
          detail="Work requiring attention"
          icon={Briefcase}
        />
      </section>
      <div className="action-section">
        <div className="section-title-row">
          <div><span className="section-kicker">Your next best move</span><h2>Action needed</h2></div>
          {needsReview.length > 0 && <span className="attention-count">{needsReview.length} to review</span>}
        </div>
        {lead && <WorkRecommendationCard item={lead} onView={() => onOpenItem(lead)} />}
        {!lead && !loading && (
          <div className="empty-state">
            <p>No jobs need review right now.</p>
          </div>
        )}
        {needsReview.length > 1 && (
          <section className="leads-section">
            <div className="section-title-row">
              <div><span className="section-kicker">Keep moving</span><h2>Other work</h2></div>
            </div>
            <div className="lead-list">
              {needsReview.slice(1).map((item) => <WorkRow key={item.id} item={item} onClick={() => onOpenItem(item)} />)}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

/* ===== WORK ===== */
export function WorkScreen({ onOpenItem }: { onOpenItem: (item: WorkItem) => void }) {
  const { workItems, loading } = useWorkItemsContext();
  const [filter, setFilter] = useState<string>('All');
  const [showFilters, setShowFilters] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<string>('All');
  const [recFilter, setRecFilter] = useState<string>('All');

  const filters = ['All', 'Needs Review', 'Quoted', 'Approved', 'Scheduled', 'In Progress', 'Completed'];
  const statusMap: Record<string, OperationalStatus | null> = {
    'All': null, 'Needs Review': 'needs_review', 'Quoted': 'quoted', 'Approved': 'approved', 'Scheduled': 'scheduled', 'In Progress': 'in_progress', 'Completed': 'completed',
  };

  const filtered = workItems.filter((item) => {
    if (item.opStatus === 'declined') return false;
    const status = statusMap[filter];
    if (status && item.opStatus !== status) return false;
    if (sourceFilter !== 'All') {
      const sourceVal = sourceFilter === 'Customer Request' ? 'customer_request' : sourceFilter === 'Commercial Work Order' ? 'commercial_work_order' : 'owner_created';
      if (item.source !== sourceVal) return false;
    }
    if (recFilter !== 'All' && item.recommendation !== recFilter.toLowerCase()) return false;
    return true;
  });

  return (
    <div className="dashboard">
      <div className="work-header">
        <div>
          <h1 className="page-title">Work</h1>
          <p className="page-subtitle">Everything coming in and everything you're working on.</p>
        </div>
        <button className="btn-new-quote"><Plus size={17} /> New work</button>
      </div>
      <div className="work-filter-bar">
        <div className="quick-filters">
          {filters.map((f) => (
            <button key={f} className={`quick-filter ${filter === f ? 'active' : ''}`} onClick={() => setFilter(f)}>{f}</button>
          ))}
        </div>
        <button className={`filter-toggle ${showFilters ? 'active' : ''}`} onClick={() => setShowFilters(!showFilters)}>
          <Filter size={15} /> Filters {showFilters ? <ChevronDown size={15} className="flip" /> : <ChevronDown size={15} />}
        </button>
      </div>
      {showFilters && (
        <div className="filter-panel">
          <div className="filter-group">
            <label>Source</label>
            <div className="filter-chips">
              {['All', 'Customer Request', 'Commercial Work Order', 'Owner Created'].map((s) => (
                <button key={s} className={`filter-chip ${sourceFilter === s ? 'active' : ''}`} onClick={() => setSourceFilter(s)}>{s}</button>
              ))}
            </div>
          </div>
          <div className="filter-group">
            <label>Recommendation</label>
            <div className="filter-chips">
              {['All', 'Take', 'Review', 'Pass'].map((r) => (
                <button key={r} className={`filter-chip ${recFilter === r ? 'active' : ''}`} onClick={() => setRecFilter(r)}>{r}</button>
              ))}
            </div>
          </div>
        </div>
      )}
      <div className="work-list-section">
        <div className="work-list-header">
          <span>{filtered.length} work items</span>
        </div>
        <div className="lead-list">
          {filtered.map((item) => (
            <button key={item.id} className="work-list-row" onClick={() => onOpenItem(item)}>
              <div className="work-list-thumb">{item.photos[0] ? <img src={item.photos[0]} alt={item.title} loading="lazy" /> : <div className="work-list-thumb-placeholder" />}</div>
              <div className="work-list-main">
                <div className="work-list-top"><span className={`source-tag ${item.source === 'commercial_work_order' ? 'commercial' : 'residential'}`}>{sourceLabel(item.source)}</span></div>
                <strong>{item.title}</strong>
                <small>{item.customerName}{item.customerSub ? ` · ${item.customerSub}` : ''}</small>
              </div>
              <div className="work-list-econ">
                <span>${item.profit.toLocaleString()} after costs</span>
                <small>{item.hours}</small>
              </div>
              <div className="work-list-rec">
                {shouldShowRecommendationPill(item) && (
                  <RecPill rec={item.recommendation} compact sendPrice={item.suggestedPrice ?? item.price} lookFirst={item.lookFirst} />
                )}
              </div>
              <StatusBadge status={item.opStatus} />
              <ChevronRight className="lead-chevron" size={18} />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ===== SCHEDULE ===== */
export function ScheduleScreen({ onOpenItem }: { onOpenItem: (item: WorkItem) => void }) {
  const { workItems } = useWorkItemsContext();
  const scheduledItems = workItems.filter((w) => w.opStatus === 'scheduled');
  const days = [
    { day: 'WED', date: 10, items: scheduledItems.slice(0, 1).map(w => ({ title: w.title, time: '9:00 AM', duration: w.hours, customer: w.customerName })) },
    { day: 'THU', date: 11, items: scheduledItems.slice(1, 2).map(w => ({ title: w.title, time: '10:00 AM', duration: w.hours, customer: w.customerName })) },
    { day: 'FRI', date: 12, items: [] },
    { day: 'SAT', date: 13, items: [] },
  ];
  return (
    <div className="dashboard">
      <div className="work-header">
        <div>
          <h1 className="page-title">Schedule</h1>
          <p className="page-subtitle">When am I doing it?</p>
        </div>
      </div>
      <div className="schedule-week">
        {days.map((d) => (
          <div key={d.day} className={`schedule-day ${d.items.length === 0 ? 'empty' : ''}`}>
            <div className="schedule-day-header">
              <div className="schedule-date-lg"><strong>{d.day}</strong><span>{d.date}</span></div>
            </div>
            <div className="schedule-day-items">
              {d.items.map((item, i) => (
                <div key={i} className="schedule-card-item">
                  <strong>{item.title}</strong>
                  <small>{item.customer}</small>
                  <span className="schedule-time">{item.time} · {item.duration}</span>
                </div>
              ))}
              {d.items.length === 0 && <span className="schedule-empty">Open</span>}
            </div>
          </div>
        ))}
      </div>
      <div className="schedule-upcoming">
        <div className="section-title-row"><div><span className="section-kicker">Pipeline</span><h2>Approved & waiting to schedule</h2></div></div>
        <div className="lead-list">
          {workItems.filter((w: WorkItem) => w.opStatus === 'approved').map((item: WorkItem) => (
            <WorkRow key={item.id} item={item} onClick={() => onOpenItem(item)} />
          ))}
        </div>
      </div>
    </div>
  );
}

/* ===== CUSTOMERS ===== */
export function CustomersScreen() {
  const { individuals, companies } = useCustomers();
  const [tab, setTab] = useState<'All' | 'People' | 'Companies'>('All');
  return (
    <div className="dashboard">
      <div className="work-header">
        <div>
          <h1 className="page-title">Customers</h1>
          <p className="page-subtitle">Who do I work for?</p>
        </div>
        <button className="btn-new-quote"><Plus size={17} /> Add customer</button>
      </div>
      <div className="quick-filters">
        {(['All', 'People', 'Companies'] as const).map((t) => (
          <button key={t} className={`quick-filter ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>
      <div className="customers-grid">
        {(tab === 'All' || tab === 'People') && individuals.map((person) => (
          <div key={person.id} className="customer-card">
            <div className="customer-avatar">{person.name.split(' ').map((n) => n[0]).join('')}</div>
            <div className="customer-info">
              <strong>{person.name}</strong>
              <small><Phone size={12} /> {person.phone}</small>
              <small><Mail size={12} /> {person.email}</small>
              <small><MapPin size={12} /> {person.address}</small>
            </div>
            <div className="customer-stats">
              <div><span>{person.jobCount}</span><small>jobs</small></div>
              <div><span>${person.totalRevenue.toLocaleString()}</span><small>revenue</small></div>
            </div>
          </div>
        ))}
        {(tab === 'All' || tab === 'Companies') && companies.map((company) => (
          <div key={company.id} className="customer-card company-card">
            <div className="company-avatar"><Building2 size={22} /></div>
            <div className="customer-info">
              <strong>{company.name}</strong>
              <small><User size={12} /> {company.contactName} · {company.contactRole}</small>
              <small><Phone size={12} /> {company.phone}</small>
              <small><Mail size={12} /> {company.email}</small>
            </div>
            <div className="customer-stats">
              <div><span>{company.properties.length}</span><small>properties</small></div>
              <div><span>${company.totalRevenue.toLocaleString()}</span><small>revenue</small></div>
            </div>
            <div className="company-properties">
              {company.properties.map((prop) => (
                <div key={prop.id} className="property-row">
                  <div className="property-icon"><Building2 size={16} /></div>
                  <div className="property-info">
                    <strong>{prop.name}</strong>
                    <small>{prop.address}</small>
                  </div>
                  <div className="property-stats">
                    <span>{prop.unitCount} units</span>
                    <small>{prop.workOrderCount} work orders</small>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ===== REPORTS ===== */
export function ReportsScreen() {
  const reportMetrics = [
    { label: 'Revenue', value: '$0', detail: 'Last 30 days', icon: DollarSign },
    { label: 'Cash profit', value: '$0', detail: '--', icon: Wallet },
    { label: 'Profit / hour', value: '$0/hr', detail: 'Across all jobs', icon: Clock },
    { label: 'Goal performance', value: '0%', detail: 'No data yet', icon: Target },
    { label: 'Win rate', value: '0%', detail: 'Quotes accepted', icon: Percent },
    { label: 'Avg job value', value: '$0', detail: 'Per completed job', icon: TrendingUp },
    { label: 'Capacity utilization', value: '0%', detail: 'Of available hours', icon: Zap },
    { label: 'Pipeline value', value: '$0', detail: 'Pending quotes', icon: Briefcase },
  ];
  return (
    <div className="dashboard">
      <div className="work-header">
        <div>
          <h1 className="page-title">Reports</h1>
          <p className="page-subtitle">Am I making money?</p>
        </div>
      </div>
      <div className="report-filters">
        <div className="quick-filters">
          {['7 Days', '30 Days', '90 Days', 'This Year'].map((f, i) => (
            <button key={f} className={`quick-filter ${i === 1 ? 'active' : ''}`}>{f}</button>
          ))}
        </div>
        <button className="filter-toggle"><Filter size={15} /> Filters <ChevronDown size={15} /></button>
      </div>
      <div className="report-grid">
        {reportMetrics.map((m) => (
          <div key={m.label} className="report-card">
            <div className="report-icon"><m.icon size={18} /></div>
            <div className="report-value">{m.value}</div>
            <div className="report-label">{m.label}</div>
            <div className="report-detail">{m.detail}</div>
          </div>
        ))}
      </div>
      <div className="report-chart-section">
        <div className="section-title-row"><div><span className="section-kicker">Trends</span><h2>Revenue vs profit</h2></div></div>
        <div className="report-chart">
          {[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0].map((h, i) => (
            <div key={i} className="chart-bar-group">
              <div className="chart-bars">
                <div className="chart-bar revenue" style={{ height: `${h}%` }} />
                <div className="chart-bar profit" style={{ height: `${h * 0.6}%` }} />
              </div>
              <small>{i % 3 === 0 ? `W${i + 1}` : ''}</small>
            </div>
          ))}
        </div>
        <div className="chart-legend">
          <span><span className="legend-dot revenue" /> Revenue</span>
          <span><span className="legend-dot profit" /> Profit</span>
        </div>
      </div>
    </div>
  );
}

/* ===== SETTINGS ===== */
export function SettingsScreen({
  initialSection,
  onSectionMounted,
}: {
  initialSection?: string;
  onSectionMounted?: () => void;
} = {}) {
  const [activeSection, setActiveSection] = useState(initialSection ?? 'Business');
  const { settings, saving, error: saveError, save } = useSettings();
  const { user } = useAuth();

  // Apply agent-driven section navigation when initialSection changes.
  useEffect(() => {
    if (initialSection) {
      setActiveSection(initialSection);
      onSectionMounted?.();
    }
  }, [initialSection]); // eslint-disable-line react-hooks/exhaustive-deps

  function field(key: string, fallback: any = '') {
    return settings[key] ?? fallback;
  }

  function handleChange(key: string, value: any) {
    save({ [key]: value });
  }

  const labEnabled = useMemo(() => isDecisionLabEnabled(user?.email), [user?.email]);

  // Only show sections that have actual content built. Unbuilt placeholder sections
  // are excluded from the nav entirely so contractors don't see empty pages.
  const BUILT_SECTIONS = new Set([
    'Business', 'Profitability Planner', 'Pricing & Costs',
    'Quote Form', 'Service Area', 'Integrations', 'Decision Lab',
  ]);
  const visibleNav = useMemo(
    () => settingsNav.filter(s => BUILT_SECTIONS.has(s) && (s !== 'Decision Lab' || labEnabled)),
    [labEnabled], // eslint-disable-line react-hooks/exhaustive-deps
  );

  return (
    <div className="dashboard settings-dashboard">
      <div className="work-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">How should Rivet evaluate your business?</p>
          {saving && <small className="settings-saving">Saving...</small>}
          {saveError && <small className="settings-save-error">{saveError}</small>}
        </div>
      </div>
      <div className={`settings-layout ${activeSection === 'Decision Lab' ? 'lab-active' : ''}`}>
        <nav className="settings-nav">
          {visibleNav.map((section) => (
            <button key={section} className={activeSection === section ? 'active' : ''} onClick={() => setActiveSection(section)}>{section}</button>
          ))}
        </nav>
        <div className="settings-content">
          {activeSection === 'Decision Lab' && labEnabled && <DecisionLab />}
          {activeSection === 'Profitability Planner' && (
            <ProfitabilityPlanner settings={settings} onSave={save} />
          )}
          {activeSection === 'Business' && (
            <div className="settings-section">
              <h3>Business profile</h3>
              <div className="settings-field"><label>Business name</label><input type="text" value={field('businessName')} onChange={e => handleChange('businessName', e.target.value)} /></div>
              <div className="settings-field"><label>Home base address</label><input type="text" value={field('homeBaseAddress')} onChange={e => handleChange('homeBaseAddress', e.target.value)} placeholder="Your starting location for travel estimates" /></div>
              <div className="settings-field"><label>Phone</label><input type="text" value={field('phone')} onChange={e => handleChange('phone', e.target.value)} /></div>
              <div className="settings-field"><label>Email</label><input type="text" value={field('email')} onChange={e => handleChange('email', e.target.value)} /></div>
            </div>
          )}
          {activeSection === 'Pricing & Costs' && (
            <div className="settings-section">
              <h3>What does an hour of your time need to be worth?</h3>
              <div className="settings-field"><label>Minimum hourly rate</label><div className="price-input"><span>$</span><input type="number" value={field('minimumHourlyRate', 70)} onChange={e => handleChange('minimumHourlyRate', Number(e.target.value))} /><span>/hr</span></div></div>
              <div className="settings-field"><label>Smallest job worth leaving the house for</label><div className="price-input"><span>$</span><input type="number" value={field('minimumPrice', 175)} onChange={e => handleChange('minimumPrice', Number(e.target.value))} /><span>USD</span></div></div>
              <div className="settings-field"><label>Minimum profit per job</label><div className="price-input"><span>$</span><input type="number" value={field('minimumJobProfit', 75)} onChange={e => handleChange('minimumJobProfit', Number(e.target.value))} /><span>USD</span></div></div>
              <h4>Typical costs</h4>
              <div className="settings-field"><label>Labor rate (if you hire help)</label><div className="price-input"><span>$</span><input type="number" value={field('helperRate', 30)} onChange={e => handleChange('helperRate', Number(e.target.value))} /><span>/hr</span></div></div>
              <div className="settings-field">
                <label>Mileage rate</label>
                <div className="price-input"><span>$</span><input type="number" step="0.01" value={field('mileageRate', 0.70)} onChange={e => handleChange('mileageRate', Number(e.target.value))} /><span>/mi</span></div>
                <MileageCalculator currentRate={field('mileageRate', 0.70)} onUseRate={rate => handleChange('mileageRate', rate)} />
              </div>
              <div className="settings-field"><label>Material markup</label><div className="price-input"><input type="number" value={field('materialMarkup', 20)} onChange={e => handleChange('materialMarkup', Number(e.target.value))} /><span>%</span></div></div>
            </div>
          )}
          {activeSection === 'Quote Form' && (
            <QuoteFormSettings settings={settings} onSave={save} />
          )}
          {activeSection === 'Service Area' && (
            <ServiceAreaAdmin />
          )}
          {activeSection === 'Integrations' && (
            <IntegrationsSettings settings={settings} onSave={save} />
          )}
        </div>
      </div>
    </div>
  );
}

/* ===== QUOTE FORM SETTINGS ===== */
function QuoteFormSettings({ settings, onSave }: { settings: any; onSave: (updates: Record<string, any>) => void }) {
  const { business } = useAuth();
  const formVertical = (settings.vertical || business?.vertical) === 'handyman' ? 'handyman' : 'junk_removal';
  const qfc = mergeQuoteFormConfig(settings.quoteFormConfig || null, formVertical);
  const slug = settings.slug || business?.slug || 'your-business';
  const publicUrl = `${window.location.origin}/request/${slug}`;
  const [copied, setCopied] = useState(false);
  const [copiedEmbed, setCopiedEmbed] = useState<string | null>(null);

  const origin = window.location.origin;
  const popupSnippet = `<script src="${origin}/embed.js" data-business="${slug}" data-mode="popup"></script>`;
  const inlineSnippet = `<div id="rivet-quote"></div>\n<script src="${origin}/embed.js" data-business="${slug}"></script>`;
  const directLink = publicUrl;

  function copyEmbed(text: string, label: string) {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedEmbed(label);
      setTimeout(() => setCopiedEmbed(null), 2000);
    });
  }

  function updateConfig(path: string, value: any) {
    const parts = path.split('.');
    const updated = JSON.parse(JSON.stringify(qfc));
    let obj = updated;
    for (let i = 0; i < parts.length - 1; i++) {
      obj = obj[parts[i]];
    }
    obj[parts[parts.length - 1]] = value;
    onSave({ quoteFormConfig: updated });
  }

  function copyLink() {
    navigator.clipboard.writeText(publicUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <div className="settings-section" style={{ maxWidth: 600 }}>
      {/* Section A: Form Status */}
      <h3>Quote Request Form</h3>
      <div className="settings-field">
        <label>Form status</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button
            onClick={() => updateConfig('published', !qfc.published)}
            style={{
              padding: '6px 16px',
              borderRadius: 8,
              border: 'none',
              cursor: 'pointer',
              fontWeight: 600,
              fontSize: 13,
              backgroundColor: qfc.published ? '#22c55e' : '#374151',
              color: qfc.published ? '#fff' : '#9ca3af',
            }}
          >
            {qfc.published ? 'Published' : 'Unpublished'}
          </button>
          <span style={{ fontSize: 12, color: '#6b7280' }}>
            {qfc.published ? 'Customers can access your form' : 'Form is hidden from customers'}
          </span>
        </div>
      </div>

      {qfc.published && (
        <div className="settings-field">
          <label>Public URL</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <code style={{ flex: 1, fontSize: 12, color: '#d1d5db', background: '#1f2937', padding: '8px 12px', borderRadius: 8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {publicUrl}
            </code>
            <button onClick={copyLink} title="Copy link" style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid #374151', background: 'transparent', cursor: 'pointer', color: '#9ca3af', display: 'flex', alignItems: 'center', gap: 4 }}>
              <Copy size={14} />
              <span style={{ fontSize: 12 }}>{copied ? 'Copied!' : 'Copy'}</span>
            </button>
            <a href={publicUrl} target="_blank" rel="noopener noreferrer" title="Preview form" style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid #374151', background: 'transparent', color: '#9ca3af', display: 'flex', alignItems: 'center', gap: 4, textDecoration: 'none', fontSize: 12 }}>
              <ExternalLink size={14} />
              Preview
            </a>
          </div>
        </div>
      )}

      {qfc.published && (
        <>
          <h4 style={{ marginTop: 28 }}>Add to your website</h4>
          <p style={{ fontSize: 13, color: '#6b7280', marginBottom: 16, lineHeight: 1.5 }}>
            Paste one of these snippets into your website to let customers request quotes.
          </p>

          <div className="settings-field">
            <label>Option 1: Popup button</label>
            <p style={{ fontSize: 12, color: '#6b7280', margin: '0 0 8px' }}>
              Adds a "Request a Quote" button that opens the form in a popup.
            </p>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
              <code style={{ flex: 1, fontSize: 11, color: '#d1d5db', background: '#1f2937', padding: '10px 12px', borderRadius: 8, whiteSpace: 'pre-wrap', wordBreak: 'break-all', lineHeight: 1.5 }}>
                {popupSnippet}
              </code>
              <button onClick={() => copyEmbed(popupSnippet, 'popup')} style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid #374151', background: 'transparent', cursor: 'pointer', color: '#9ca3af', display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                <Copy size={14} />
                <span style={{ fontSize: 12 }}>{copiedEmbed === 'popup' ? 'Copied!' : 'Copy'}</span>
              </button>
            </div>
          </div>

          <div className="settings-field">
            <label>Option 2: Inline form</label>
            <p style={{ fontSize: 12, color: '#6b7280', margin: '0 0 8px' }}>
              Embeds the full form directly in your page.
            </p>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
              <code style={{ flex: 1, fontSize: 11, color: '#d1d5db', background: '#1f2937', padding: '10px 12px', borderRadius: 8, whiteSpace: 'pre-wrap', wordBreak: 'break-all', lineHeight: 1.5 }}>
                {inlineSnippet}
              </code>
              <button onClick={() => copyEmbed(inlineSnippet, 'inline')} style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid #374151', background: 'transparent', cursor: 'pointer', color: '#9ca3af', display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                <Copy size={14} />
                <span style={{ fontSize: 12 }}>{copiedEmbed === 'inline' ? 'Copied!' : 'Copy'}</span>
              </button>
            </div>
          </div>

          <div className="settings-field">
            <label>Option 3: Direct link</label>
            <p style={{ fontSize: 12, color: '#6b7280', margin: '0 0 8px' }}>
              Link directly to your hosted form page from any button or menu.
            </p>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <code style={{ flex: 1, fontSize: 11, color: '#d1d5db', background: '#1f2937', padding: '10px 12px', borderRadius: 8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {directLink}
              </code>
              <button onClick={() => copyEmbed(directLink, 'link')} style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid #374151', background: 'transparent', cursor: 'pointer', color: '#9ca3af', display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                <Copy size={14} />
                <span style={{ fontSize: 12 }}>{copiedEmbed === 'link' ? 'Copied!' : 'Copy'}</span>
              </button>
            </div>
          </div>
        </>
      )}

      {/* Section B: Branding */}
      <h4 style={{ marginTop: 28 }}>Branding</h4>
      <div className="settings-field">
        <label>Tagline</label>
        <input type="text" value={qfc.branding.tagline} onChange={e => updateConfig('branding.tagline', e.target.value)} placeholder="e.g. Licensed and insured" />
      </div>
      <div className="settings-field">
        <label>Accent color</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <input type="color" value={qfc.branding.accentColor} onChange={e => updateConfig('branding.accentColor', e.target.value)} style={{ width: 40, height: 32, padding: 0, border: 'none', cursor: 'pointer' }} />
          <input type="text" value={qfc.branding.accentColor} onChange={e => updateConfig('branding.accentColor', e.target.value)} placeholder="#22c55e" style={{ width: 100, fontFamily: 'monospace' }} />
        </div>
      </div>
      <div className="settings-field">
        <label>Phone number</label>
        <input type="text" value={qfc.branding.phone || ''} onChange={e => updateConfig('branding.phone', e.target.value || null)} placeholder="(555) 555-5555" />
      </div>
      <div className="settings-field">
        <label>CTA button text</label>
        <input type="text" value={qfc.branding.ctaText} onChange={e => updateConfig('branding.ctaText', e.target.value)} placeholder="Get Free Estimate" />
      </div>

      {/* Section C: Form Steps */}
      <h4 style={{ marginTop: 28 }}>Photos</h4>
      <div className="settings-field">
        <label>Require photos</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button
            onClick={() => updateConfig('steps.photos.enabled', !qfc.steps.photos.enabled)}
            style={{
              padding: '6px 16px',
              borderRadius: 8,
              border: 'none',
              cursor: 'pointer',
              fontWeight: 600,
              fontSize: 13,
              backgroundColor: qfc.steps.photos.enabled ? '#22c55e' : '#374151',
              color: qfc.steps.photos.enabled ? '#fff' : '#9ca3af',
            }}
          >
            {qfc.steps.photos.enabled ? 'On' : 'Off'}
          </button>
          {!qfc.steps.photos.enabled && (
            <span style={{ fontSize: 12, color: '#f59e0b' }}>Estimate confidence will be lower without photos</span>
          )}
        </div>
      </div>
      {qfc.steps.photos.enabled && (
        <div className="settings-field">
          <label>Minimum photos required</label>
          <div className="settings-inline">
            <input type="number" min={1} max={10} value={qfc.steps.photos.minPhotos} onChange={e => updateConfig('steps.photos.minPhotos', Math.max(1, Math.min(10, Number(e.target.value))))} style={{ width: 60 }} />
            <span>photos</span>
          </div>
        </div>
      )}

      {/* Section D: Field Configuration */}
      <h4 style={{ marginTop: 28 }}>Optional Fields</h4>
      {([
        ...(formVertical !== 'handyman' ? [
          { key: 'stairs', label: 'Stairs question' },
          { key: 'elevator', label: 'Elevator question' },
        ] : []),
        { key: 'description', label: 'Description field' },
        { key: 'secondChoiceDate', label: 'Second choice date' },
      ] as { key: string; label: string }[]).map(({ key, label }) => (
        <div key={key} className="settings-field">
          <label>{label}</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button
              onClick={() => updateConfig(`fields.${key}.enabled`, !(qfc.fields as any)[key].enabled)}
              style={{
                padding: '4px 12px',
                borderRadius: 6,
                border: 'none',
                cursor: 'pointer',
                fontWeight: 600,
                fontSize: 12,
                backgroundColor: (qfc.fields as any)[key].enabled ? '#22c55e' : '#374151',
                color: (qfc.fields as any)[key].enabled ? '#fff' : '#9ca3af',
              }}
            >
              {(qfc.fields as any)[key].enabled ? 'Shown' : 'Hidden'}
            </button>
            {(qfc.fields as any)[key].label !== undefined && (qfc.fields as any)[key].enabled && (
              <input
                type="text"
                value={(qfc.fields as any)[key].label}
                onChange={e => updateConfig(`fields.${key}.label`, e.target.value)}
                placeholder="Custom label"
                style={{ flex: 1, fontSize: 13 }}
              />
            )}
          </div>
        </div>
      ))}

      <h4 style={{ marginTop: 28 }}>Field Labels</h4>
      {formVertical !== 'handyman' && (
        <>
          <div className="settings-field">
            <label>Quantity question</label>
            <input type="text" value={qfc.fields.quantity.label} onChange={e => updateConfig('fields.quantity.label', e.target.value)} />
          </div>
          <div className="settings-field">
            <label>Access type question</label>
            <input type="text" value={qfc.fields.accessType.label} onChange={e => updateConfig('fields.accessType.label', e.target.value)} />
          </div>
        </>
      )}
      <div className="settings-field">
        <label>Time preference question</label>
        <input type="text" value={qfc.fields.timePreference.label} onChange={e => updateConfig('fields.timePreference.label', e.target.value)} />
      </div>

      {/* Section E: Lead Notifications */}
      <h4 style={{ marginTop: 28 }}>Lead Notifications</h4>
      <div className="settings-field">
        <label>Email me when a request arrives</label>
        <button
          onClick={() => updateConfig('notifications.emailOnRequest', !qfc.notifications.emailOnRequest)}
          style={{
            padding: '6px 16px',
            borderRadius: 8,
            border: 'none',
            cursor: 'pointer',
            fontWeight: 600,
            fontSize: 13,
            backgroundColor: qfc.notifications.emailOnRequest ? '#22c55e' : '#374151',
            color: qfc.notifications.emailOnRequest ? '#fff' : '#9ca3af',
          }}
        >
          {qfc.notifications.emailOnRequest ? 'On' : 'Off'}
        </button>
      </div>
      {qfc.notifications.emailOnRequest && (
        <div className="settings-field">
          <label>Notification email</label>
          <input type="email" value={qfc.notifications.notifyEmail || ''} onChange={e => updateConfig('notifications.notifyEmail', e.target.value || null)} placeholder="Defaults to your account email" />
        </div>
      )}

      {/* Section F: Confirmation */}
      <h4 style={{ marginTop: 28 }}>Confirmation Screen</h4>
      <div className="settings-field">
        <label>Headline</label>
        <input type="text" value={qfc.confirmation.headline} onChange={e => updateConfig('confirmation.headline', e.target.value)} />
      </div>
      <div className="settings-field">
        <label>Body text</label>
        <textarea value={qfc.confirmation.body} onChange={e => updateConfig('confirmation.body', e.target.value)} rows={3} style={{ width: '100%', resize: 'vertical' }} />
      </div>
    </div>
  );
}

/* ===== PROFITABILITY PLANNER ===== */
function ProfitabilityPlanner({ settings, onSave }: { settings: any; onSave: (u: Record<string, any>) => void }) {
  const [hours, setHours] = useState<number>(settings.weeklyHours ?? 35);
  const [weeklyGoal, setWeeklyGoal] = useState<number>(settings.weeklyGoal ?? 2500);
  const [margin, setMargin] = useState<number>(settings.minimumMargin ?? 55);
  const [saved, setSaved] = useState(false);

  const requiredWeeklyRevenue = margin > 0 ? Math.round(weeklyGoal / (margin / 100)) : 0;
  const ratePerHour = hours > 0 ? Math.round(requiredWeeklyRevenue / hours) : 0;
  const annualTakeHome = weeklyGoal * 52;

  function handleSave() {
    onSave({ weeklyHours: hours, weeklyGoal, minimumMargin: margin });
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  }

  return (
    <div className="planner-card">
      <div className="planner-header">
        <h3>Profitability Planner</h3>
      </div>
      <p className="planner-hint">Set your hours and income target. Rivet uses these to evaluate whether a job is worth taking.</p>

      <div className="planner-slider-row">
        <div className="planner-slider-top">
          <span className="planner-slider-label">Hours available per week</span>
          <span className="planner-slider-value">{hours} hrs</span>
        </div>
        <input type="range" className="planner-range" min={10} max={80} step={1} value={hours} onChange={e => setHours(Number(e.target.value))} />
      </div>

      <div className="planner-slider-row">
        <div className="planner-slider-top">
          <span className="planner-slider-label">Weekly take-home goal</span>
          <span className="planner-slider-value">${weeklyGoal.toLocaleString()}</span>
        </div>
        <input type="range" className="planner-range" min={500} max={10000} step={50} value={weeklyGoal} onChange={e => setWeeklyGoal(Number(e.target.value))} />
      </div>

      <div className="planner-slider-row">
        <div className="planner-slider-top">
          <span className="planner-slider-label">Minimum profit margin</span>
          <span className="planner-slider-value">{margin}%</span>
        </div>
        <input type="range" className="planner-range" min={20} max={75} step={1} value={margin} onChange={e => setMargin(Number(e.target.value))} />
      </div>

      <hr className="planner-divider" />

      <div className="planner-outputs">
        <div>
          <div className="planner-output-label">Take-home if you fill your week</div>
          <div className="planner-output-value">${weeklyGoal.toLocaleString()}<span className="planner-output-unit">/wk</span></div>
        </div>
        <div>
          <div className="planner-output-label">You need to bill</div>
          <div className="planner-output-value">${ratePerHour}<span className="planner-output-unit">/hr</span></div>
        </div>
        <div>
          <div className="planner-output-label">At this pace, yearly</div>
          <div className="planner-output-value">${Math.round(annualTakeHome / 1000)}K</div>
        </div>
      </div>

      <p className="planner-disclaimer">
        Assumes a full schedule every week. Actual take-home depends on job mix, travel, materials, downtime, and taxes.
      </p>

      <button className={`planner-save${saved ? ' saved' : ''}`} onClick={handleSave}>
        {saved ? 'Saved!' : 'Save these settings'}
      </button>
    </div>
  );
}

/* ===== MILEAGE CALCULATOR ===== */
/* ===== INTEGRATIONS SETTINGS ===== */
function IntegrationsSettings({ settings, onSave }: { settings: any; onSave: (u: Record<string, any>) => void }) {
  const isConnected = settings.stripeEnabled && settings.stripeAccountId;
  const isPending = settings.stripeAccountId && !settings.stripeEnabled;
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  // Check URL params for Stripe Connect callback result
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const stripeResult = params.get('stripe');
    if (stripeResult) {
      const url = new URL(window.location.href);
      url.searchParams.delete('stripe');
      window.history.replaceState({}, '', url.toString());
      if (stripeResult === 'success') {
        setFlash('Stripe connected! You can now collect payments.');
        window.location.reload();
      } else if (stripeResult === 'pending') {
        setFlash('Stripe is reviewing your account. Payments will be enabled once verification is complete.');
      } else if (stripeResult === 'refresh') {
        setFlash('Onboarding session expired. Click Connect to try again.');
      } else if (stripeResult === 'error') {
        setFlash('Something went wrong connecting Stripe. Please try again.');
      }
    }
  }, []);

  async function handleConnect() {
    setConnecting(true);
    try {
      const repo = (await import('../utils/repository')).getRepo();
      const result = await (await repo).stripeConnectStart();
      if (result?.alreadyConnected) {
        setFlash('Stripe is already connected.');
        window.location.reload();
        return;
      }
      if (result?.url) {
        window.location.href = result.url;
        return;
      }
      throw new Error('Stripe onboarding link was not returned.');
    } catch (err: any) {
      setFlash(err?.message || 'Unable to start Stripe onboarding. Please try again.');
      setConnecting(false);
    }
  }

  async function handleDisconnect() {
    if (!confirm('Disconnect Stripe? Customers will no longer be able to pay deposits online.')) return;
    setDisconnecting(true);
    try {
      const repo = (await import('../utils/repository')).getRepo();
      await (await repo).stripeConnectDisconnect();
      window.location.reload();
    } catch (err: any) {
      setFlash(err?.message || 'Unable to disconnect Stripe. Please try again.');
      setDisconnecting(false);
    }
  }

  return (
    <div className="settings-section">
      <h3>Payments</h3>
      <p className="settings-description">Collect deposits and accept card payments from customers.</p>

      {flash && <div className="settings-warning" style={{ marginBottom: 16 }}>{flash}</div>}

      <div className="stripe-connect-card">
        <div className="stripe-connect-row">
          <div className="stripe-connect-info">
            <span className="stripe-badge">stripe</span>
            {isConnected && <span className="stripe-status connected">Connected</span>}
            {isPending && <span className="stripe-status pending">Pending verification</span>}
            {!isConnected && !isPending && <span className="stripe-status">Not connected</span>}
          </div>
          {isConnected ? (
            <button className="btn-disconnect" onClick={handleDisconnect} disabled={disconnecting}>
              {disconnecting ? 'Disconnecting...' : 'Disconnect'}
            </button>
          ) : isPending ? (
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn-stripe-connect" onClick={handleConnect} disabled={connecting}>
                {connecting ? 'Redirecting...' : 'Continue Setup'}
              </button>
              <button className="btn-disconnect" onClick={handleDisconnect} disabled={disconnecting}>
                {disconnecting ? 'Resetting...' : 'Start Over'}
              </button>
            </div>
          ) : (
            <button className="btn-stripe-connect" onClick={handleConnect} disabled={connecting}>
              {connecting ? 'Redirecting...' : 'Connect with Stripe'}
            </button>
          )}
        </div>
        {isConnected && (
          <small className="settings-hint" style={{ marginTop: 12, display: 'block' }}>
            Payments go directly to your Stripe account. Rivet charges 1% per transaction with a $99/month minimum.
          </small>
        )}
        {isPending && (
          <small className="settings-hint" style={{ marginTop: 12, display: 'block' }}>
            Stripe is verifying your account. Once approved, you'll be able to collect payments. Click Continue Setup if you need to provide more information.
          </small>
        )}
        {!isConnected && !isPending && (
          <small className="settings-hint" style={{ marginTop: 12, display: 'block' }}>
            Connect your Stripe account to collect deposits and accept card payments. You'll be redirected to Stripe to set up securely.
            <br /><br />
            <strong>Pricing:</strong> 1% platform fee per transaction, $99/month minimum. If your 1% fees exceed $99 in a month, there's no additional charge. Standard Stripe processing fees (2.9% + 30c) apply separately and can be passed through to customers.
          </small>
        )}
      </div>

      {isConnected && (
        <div className="pay-settings">
          <div className="pay-row">
            <div className="pay-row-copy">
              <span className="pay-row-title">Require a deposit</span>
              <span className="pay-row-hint">Customers pay this before the estimate is accepted. The rest is due after the work.</span>
            </div>
            <label className="toggle-label pay-toggle">
              <input type="checkbox" checked={settings.requireDeposit ?? false} onChange={e => onSave({ requireDeposit: e.target.checked })} />
              <span className="toggle-track" />
            </label>
          </div>

          {(settings.requireDeposit ?? false) && (
            <div className="pay-row">
              <div className="pay-row-copy">
                <span className="pay-row-title">Deposit</span>
                <span className="pay-row-hint">Percent of the quote due up front.</span>
              </div>
              <label className="pay-percent">
                <input type="number" min={10} max={100} step={5} value={settings.depositPercent ?? 50} onChange={e => onSave({ depositPercent: Number(e.target.value) })} />
                <span>%</span>
              </label>
            </div>
          )}

          <div className="pay-row">
            <div className="pay-row-copy">
              <span className="pay-row-title">Add card fee to quotes</span>
              <span className="pay-row-hint">Adds a markup so the card fee does not come out of your price.</span>
            </div>
            <label className="toggle-label pay-toggle">
              <input type="checkbox" checked={settings.ccFeeMarkupEnabled ?? false} onChange={e => onSave({ ccFeeMarkupEnabled: e.target.checked })} />
              <span className="toggle-track" />
            </label>
          </div>

          {(settings.ccFeeMarkupEnabled ?? false) && (
            <div className="pay-row">
              <div className="pay-row-copy">
                <span className="pay-row-title">Card fee markup</span>
                <span className="pay-row-hint">3% covers a typical 2.9% + 30¢ card fee.</span>
              </div>
              <label className="pay-percent">
                <input type="number" min={0} max={10} step={0.1} value={settings.ccFeeMarkupPercent ?? 3} onChange={e => onSave({ ccFeeMarkupPercent: Number(e.target.value) })} />
                <span>%</span>
              </label>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const VEHICLE_PRESETS: Record<string, { mpg: number; maintenance: number }> = {
  'Work truck (diesel)': { mpg: 14, maintenance: 0.15 },
  'Work truck (gas)':   { mpg: 17, maintenance: 0.13 },
  'Cargo van':          { mpg: 18, maintenance: 0.11 },
  'SUV / truck':        { mpg: 22, maintenance: 0.10 },
  'Car':                { mpg: 32, maintenance: 0.08 },
  'Custom':             { mpg: 20, maintenance: 0.10 },
};

function MileageCalculator({ onUseRate }: { currentRate: number; onUseRate: (rate: number) => void }) {
  const [vehicle, setVehicle] = useState('Work truck (gas)');
  const [gasPrice, setGasPrice] = useState(3.50);
  const [mpg, setMpg] = useState(VEHICLE_PRESETS['Work truck (gas)'].mpg);
  const [maintenance, setMaintenance] = useState(VEHICLE_PRESETS['Work truck (gas)'].maintenance);
  const [applied, setApplied] = useState(false);

  function handleVehicleChange(v: string) {
    setVehicle(v);
    if (v !== 'Custom') {
      setMpg(VEHICLE_PRESETS[v].mpg);
      setMaintenance(VEHICLE_PRESETS[v].maintenance);
    }
  }

  const fuelPerMile = mpg > 0 ? gasPrice / mpg : 0;
  const totalPerMile = fuelPerMile + maintenance;
  const suggested = Math.ceil(totalPerMile * 100) / 100;

  function handleUse() {
    onUseRate(suggested);
    setApplied(true);
    setTimeout(() => setApplied(false), 2000);
  }

  return (
    <div className="mileage-calc">
      <h4>Calculate your actual rate</h4>
      <p className="mileage-calc-hint">Your mileage rate should cover real costs: fuel, wear, oil changes, tires. Enter your vehicle and local gas price to get a number grounded in reality.</p>
      <div className="mileage-calc-fields">
        <div>
          <label>Vehicle type</label>
          <select value={vehicle} onChange={e => handleVehicleChange(e.target.value)}>
            {Object.keys(VEHICLE_PRESETS).map(v => <option key={v}>{v}</option>)}
          </select>
        </div>
        <div>
          <label>Gas price ($/gallon)</label>
          <input type="number" step="0.01" min="1" max="10" value={gasPrice} onChange={e => setGasPrice(Number(e.target.value))} />
        </div>
        <div>
          <label>MPG</label>
          <input type="number" min="5" max="80" value={mpg} onChange={e => setMpg(Number(e.target.value))} />
        </div>
        <div>
          <label>Maintenance est. ($/mile)</label>
          <input type="number" step="0.01" min="0" max="1" value={maintenance} onChange={e => setMaintenance(Number(e.target.value))} />
        </div>
      </div>
      <div className="mileage-breakdown">
        <span>Fuel: ${fuelPerMile.toFixed(3)}/mi</span>
        <span>Maintenance: ${maintenance.toFixed(2)}/mi</span>
      </div>
      <div className="mileage-result">
        <div>
          <div className="mileage-result-label">Suggested mileage rate</div>
          <div className="mileage-result-value">${suggested.toFixed(2)}/mi</div>
        </div>
        <button className={`mileage-result-btn${applied ? ' applied' : ''}`} onClick={handleUse}>
          {applied ? 'Applied!' : 'Use this rate'}
        </button>
      </div>
    </div>
  );
}

/* ===== PLACEHOLDER for unbuilt screens ===== */
export function PlaceholderScreen({ title, subtitle, description }: { title: string; subtitle: string; description: string }) {
  return (
    <div className="dashboard">
      <div className="work-header">
        <div>
          <h1 className="page-title">{title}</h1>
          <p className="page-subtitle">{subtitle}</p>
        </div>
      </div>
      <div className="placeholder-page inline">
        <div className="placeholder-icon"><Briefcase size={28} /></div>
        <h2>{description}</h2>
      </div>
    </div>
  );
}
