import { useState, useEffect } from 'react';
import type { WorkItem } from './types';
import { navItems } from './types';
import { WorkDetailDrawer } from './WorkDetailDrawer';
import { WorkItemsProvider, useWorkItemsContext } from './WorkItemsContext';
import { HomeScreen, WorkScreen, ScheduleScreen, CustomersScreen, ReportsScreen, SettingsScreen } from './screens';
import { ChevronDown, ChevronRight, LifeBuoy, LogOut, Menu, Plus, Settings, Sparkles, TrendingUp } from 'lucide-react';
import { AskRivetPanel } from './AskRivetPanel';
import { useAskRivet } from './useAskRivet';
import { useAuth } from '../lib/AuthProvider';
import { SupportAccounts } from './SupportAccounts';
import { useSupportAccess } from './useSupportAccess';

function Sidebar({ active, setActive, mobileOpen, closeMobile, businessName, businessInitials, onSignOut, showAccounts }: {
  active: string;
  setActive: (label: string) => void;
  mobileOpen: boolean;
  closeMobile: () => void;
  businessName: string;
  businessInitials: string;
  onSignOut: () => void;
  showAccounts: boolean;
}) {
  return (
    <aside className={`sidebar ${mobileOpen ? 'mobile-open' : ''}`}>
      <div className="brand">
        <div className="brand-mark"><TrendingUp size={18} /></div>
        <span>Rivet</span>
      </div>
      {showAccounts ? (
        <button type="button" className="business-switcher" onClick={() => { setActive('Client accounts'); closeMobile(); }}>
          <div className="business-avatar">{businessInitials}</div>
          <div className="business-info">
            <strong>{businessName}</strong>
            <small>Pick a client account</small>
          </div>
          <ChevronDown size={16} className="switcher-chevron" />
        </button>
      ) : (
        <div className="business-switcher">
          <div className="business-avatar">{businessInitials}</div>
          <div className="business-info">
            <strong>{businessName}</strong>
            <small>Owner account</small>
          </div>
        </div>
      )}
      <nav>
        {navItems.map(({ label, icon: Icon, count }) => (
          <button key={label} className={active === label ? 'active' : ''} onClick={() => { setActive(label); closeMobile(); }}>
            <Icon size={19} />
            <span>{label}</span>
            {count && <b>{count}</b>}
          </button>
        ))}
      </nav>
      <div className="sidebar-bottom">
        <button onClick={() => { setActive('Settings'); closeMobile(); }} className={active === 'Settings' ? 'active' : ''}>
          <Settings size={19} />
          <span>Settings</span>
        </button>
        {showAccounts && (
          <button onClick={() => { setActive('Client accounts'); closeMobile(); }} className={active === 'Client accounts' ? 'active' : ''}>
            <LifeBuoy size={19} />
            <span>Client accounts</span>
          </button>
        )}
        <button onClick={onSignOut} className="sign-out-btn">
          <LogOut size={19} />
          <span>Sign Out</span>
        </button>
      </div>
    </aside>
  );
}

function MobileBottomNav({ active, setActive }: { active: string; setActive: (label: string) => void }) {
  // Work, Schedule, Customers, Reports (skip Home — Rivet chat replaces it on mobile)
  const items = navItems.slice(1, 5);
  return (
    <nav className="mobile-bottom-nav">
      <button className={active === 'Rivet' ? 'active' : ''} onClick={() => setActive('Rivet')}>
        <Sparkles size={20} />
        <span>Rivet</span>
      </button>
      {items.map(({ label, icon: Icon, count }) => (
        <button key={label} className={active === label ? 'active' : ''} onClick={() => setActive(label)}>
          <Icon size={20} />
          <span>{label}</span>
          {count && <b>{count}</b>}
        </button>
      ))}
    </nav>
  );
}

function DrawerWithRefresh({ item, onClose }: { item: WorkItem; onClose: () => void }) {
  const { refresh, workItems } = useWorkItemsContext();
  const live = workItems.find(w => w.id === item.id) || item;
  return <WorkDetailDrawer item={live} onClose={onClose} onActionComplete={refresh} />;
}

export default function RivetDashboard({ businessName, businessInitials, displayName, onSignOut }: {
  businessName: string;
  businessInitials: string;
  displayName?: string;
  onSignOut: () => void;
}) {
  // On mobile, default to the Rivet chat tab (PWA entry point)
  const [active, setActive] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 700px)').matches ? 'Rivet' : 'Home'
  );
  const [selectedItem, setSelectedItem] = useState<WorkItem | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [pendingSettingsSection, setPendingSettingsSection] = useState<string | undefined>();

  const askRivet = useAskRivet();
  const { user, business } = useAuth();
  const support = useSupportAccess(user?.id ?? null);

  // When the agent emits a navigate event, flip to the target screen and
  // optionally deep-link into a specific settings section.
  useEffect(() => {
    if (!askRivet.navigateTo) return;
    const { screen, section } = askRivet.navigateTo;
    setActive(screen);
    if (screen === 'Settings' && section) {
      setPendingSettingsSection(section);
    }
    askRivet.clearNavigate();
  }, [askRivet.navigateTo]); // eslint-disable-line react-hooks/exhaustive-deps

  const openItem = (item: WorkItem) => setSelectedItem(item);
  const closeItem = () => setSelectedItem(null);

  const showAccounts = support.status === 'ready';

  useEffect(() => {
    if (active === 'Client accounts' && !showAccounts) {
      setActive(window.matchMedia('(max-width: 700px)').matches ? 'Rivet' : 'Home');
    }
  }, [active, showAccounts]);

  const greeting = displayName || businessName.split(' ')[0] || 'there';
  const topbarTitle = active === 'Home' ? `Good morning, ${greeting}` : active;
  const topbarCrumb = active === 'Home' ? 'Today' : active;

  // On mobile, the Rivet chat tab renders the full-screen embedded panel
  const isMobileRivetTab = active === 'Rivet';

  return (
    <WorkItemsProvider>
      <div className="app-shell">
        <Sidebar
          active={active}
          setActive={setActive}
          mobileOpen={mobileOpen}
          closeMobile={() => setMobileOpen(false)}
          businessName={businessName}
          businessInitials={businessInitials}
          onSignOut={onSignOut}
          showAccounts={showAccounts}
        />
        {mobileOpen && <div className="mobile-overlay" onClick={() => setMobileOpen(false)} />}
        <main className="main-content">
          {!isMobileRivetTab && (
            <>
              <header className="topbar">
                <button className="mobile-menu" onClick={() => setMobileOpen(true)} aria-label="Open navigation"><Menu size={22} /></button>
                <div className="topbar-title">
                  {active === 'Home' && <div className="breadcrumb">Home <ChevronRight size={14} /> {topbarCrumb}</div>}
                  <h1>{topbarTitle}</h1>
                </div>
                <div className="topbar-actions">
                  {active === 'Home' && <button className="btn-new-quote"><Plus size={17} /> <span>New quote</span></button>}
                  <button className="avatar">{businessInitials}</button>
                </div>
              </header>
              <div className="main-scroll">
                {(active === 'Home' || (active === 'Client accounts' && !showAccounts)) && <HomeScreen onOpenItem={openItem} />}
                {active === 'Work' && <WorkScreen onOpenItem={openItem} />}
                {active === 'Schedule' && <ScheduleScreen onOpenItem={openItem} />}
                {active === 'Customers' && <CustomersScreen />}
                {active === 'Reports' && <ReportsScreen />}
                {active === 'Client accounts' && showAccounts && (
                  <SupportAccounts
                    accounts={support.accounts}
                    currentBusinessId={business?.businessId ?? null}
                    openingId={support.openingId}
                    error={support.actionError}
                    onOpen={support.openAccount}
                  />
                )}
                {active === 'Settings' && (
                  <SettingsScreen
                    initialSection={pendingSettingsSection}
                    onSectionMounted={() => setPendingSettingsSection(undefined)}
                  />
                )}
              </div>
            </>
          )}
          <MobileBottomNav active={active} setActive={setActive} />
        </main>
        {selectedItem && <DrawerWithRefresh item={selectedItem} onClose={closeItem} />}

        {/* Mobile embedded Rivet chat (full-screen, above bottom nav) */}
        {isMobileRivetTab && (
          <AskRivetPanel
            embedded
            isOpen
            messages={askRivet.messages}
            isStreaming={askRivet.isStreaming}
            thinkingLabel={askRivet.thinkingLabel}
            onSend={askRivet.sendMessage}
            onClose={() => {}}
            onNewConversation={askRivet.newConversation}
          />
        )}

        {/* Desktop: FAB + slide-in panel */}
        {!isMobileRivetTab && !askRivet.isOpen && (
          <button className="ask-rivet-fab" onClick={askRivet.open} aria-label="Ask Rivet">
            <span className="fab-star">✦</span>
            <span className="fab-label">Ask Rivet</span>
          </button>
        )}
        {!isMobileRivetTab && (
          <AskRivetPanel
            isOpen={askRivet.isOpen}
            messages={askRivet.messages}
            isStreaming={askRivet.isStreaming}
            thinkingLabel={askRivet.thinkingLabel}
            onSend={askRivet.sendMessage}
            onClose={askRivet.close}
            onNewConversation={askRivet.newConversation}
          />
        )}
      </div>
    </WorkItemsProvider>
  );
}
