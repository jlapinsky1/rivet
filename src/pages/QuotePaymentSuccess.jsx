import { useMemo } from 'react';
import './WorkItemQuote.css';

export default function QuotePaymentSuccess() {
  const workItemId = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('workItemId');
  }, []);

  return (
    <div className="wiq-page">
      <div className="wiq-card wiq-center">
        <div className="wiq-check-circle">
          <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <h2>Payment received</h2>
        <p className="wiq-muted">
          Your payment went through. Your contractor has been notified and will follow up on scheduling.
        </p>
        {workItemId && (
          <div className="wiq-summary-box">
            <div className="wiq-muted">Reference</div>
            <strong>Job #{workItemId}</strong>
          </div>
        )}
      </div>
    </div>
  );
}
