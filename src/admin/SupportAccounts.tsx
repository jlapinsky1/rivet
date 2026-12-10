import { useMemo, useState } from 'react';
import type { SupportAccount } from './useSupportAccess';

export function SupportAccounts({
  accounts,
  currentBusinessId,
  openingId,
  error,
  onOpen,
}: {
  accounts: SupportAccount[];
  currentBusinessId: string | null;
  openingId: string | null;
  error: string | null;
  onOpen: (businessId: string) => void;
}) {
  const [query, setQuery] = useState('');
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return accounts;
    return accounts.filter((account) => (
      account.businessName.toLowerCase().includes(q)
      || (account.ownerEmail || '').toLowerCase().includes(q)
    ));
  }, [accounts, query]);

  return (
    <div className="dashboard">
      <div className="work-header">
        <div>
          <h1 className="page-title">Client accounts</h1>
          <p className="page-subtitle">Open a client. Sign out when you're done, then sign back into your account.</p>
        </div>
      </div>
      {error && <div className="account-error" role="alert">{error}</div>}
      <label className="account-search">
        <span>Search</span>
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Business or email"
        />
      </label>
      {shown.length === 0 ? (
        <p className="account-empty">{accounts.length === 0 ? 'No accounts yet.' : 'No accounts match.'}</p>
      ) : (
        <ul className="account-list">
          {shown.map((account) => {
            const isCurrent = account.businessId === currentBusinessId;
            const opening = openingId === account.businessId;
            const disabled = Boolean(openingId) || isCurrent || !account.ownerEmail;
            const label = opening ? 'Opening…' : isCurrent ? 'This account' : !account.ownerEmail ? 'No login' : 'Open';
            return (
              <li key={account.businessId} className="account-row">
                <div className="account-row-main">
                  <strong>{account.businessName}</strong>
                  <span>{account.ownerEmail || 'No owner email'}</span>
                </div>
                <button type="button" className="account-open" disabled={disabled} onClick={() => onOpen(account.businessId)}>
                  {label}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
