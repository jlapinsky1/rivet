import React, { useState, useEffect, useRef } from 'react';
import { useParams } from 'react-router-dom';
import { loadStripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useStripe, useElements } from '@stripe/react-stripe-js';
import './WorkItemQuote.css';

function DepositForm({ depositCents, onSuccess, onError }) {
  const stripe = useStripe();
  const elements = useElements();
  const [processing, setProcessing] = useState(false);
  const [localError, setLocalError] = useState(null);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!stripe || !elements) return;
    setProcessing(true);
    setLocalError(null);

    const { error } = await stripe.confirmPayment({
      elements,
      confirmParams: {
        return_url: window.location.href + '?deposit_return=1',
      },
      redirect: 'if_required',
    });

    if (error) {
      setLocalError(error.message || 'Payment failed.');
      onError(error.message);
      setProcessing(false);
    } else {
      onSuccess();
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <PaymentElement options={{ layout: 'tabs', wallets: { applePay: 'auto', googlePay: 'auto' } }} />
      {localError && <div className="wiq-error">{localError}</div>}
      <button type="submit" disabled={!stripe || processing} className="wiq-btn wiq-btn-pay">
        {processing ? 'Processing...' : `Pay Deposit ($${(depositCents / 100).toFixed(2)})`}
      </button>
      <div className="wiq-secured">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M12 2a5 5 0 0 0-5 5v2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2h-2V7a5 5 0 0 0-5-5zm-3 7V7a3 3 0 0 1 6 0v2H9z"/></svg>
        Secured by <strong>Stripe</strong>
      </div>
    </form>
  );
}

export default function WorkItemQuote() {
  const { token } = useParams();
  const [state, setState] = useState('loading'); // loading | not_found | view | deposit | accepted | expired
  const [data, setData] = useState(null);
  const [paymentInfo, setPaymentInfo] = useState(null);
  const [stripePromise, setStripePromise] = useState(null);
  const [error, setError] = useState(null);
  const pollRef = useRef(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`/api/work-item-quote?token=${encodeURIComponent(token)}`);
        if (!res.ok) { setState('not_found'); return; }
        const d = await res.json();
        setData(d);

        if (d.quote.accepted || d.deposit.alreadyPaid) {
          setState('accepted');
        } else if (d.quote.isExpired) {
          setState('expired');
        } else if (new URLSearchParams(window.location.search).get('deposit_return') === '1') {
          setState('accepted');
        } else {
          setState('view');
        }

        // Load Stripe if deposit is required - pass connected account for Connect
        if (d.deposit.stripePublishableKey) {
          const opts = d.deposit.stripeAccountId ? { stripeAccount: d.deposit.stripeAccountId } : {};
          setStripePromise(loadStripe(d.deposit.stripePublishableKey, opts));
        }
      } catch {
        setState('not_found');
      }
    })();
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [token]);

  async function handleAccept() {
    setError(null);
    setState('loading');
    try {
      const res = await fetch('/api/accept-work-item-quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const result = await res.json();
      if (!res.ok) { setError(result.error || 'Failed to accept'); setState('view'); return; }

      if (result.mode === 'deposit' && result.clientSecret) {
        setPaymentInfo(result);
        setState('deposit');
      } else {
        setState('accepted');
      }
    } catch {
      setError('Network error. Please try again.');
      setState('view');
    }
  }

  async function handlePaymentSuccess() {
    try {
      const res = await fetch('/api/accept-work-item-quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok || result.mode === 'deposit') {
        setError(result.error || 'The card was charged, but the job did not update. Open this page again.');
        setState('view');
        return;
      }
      setState('accepted');
    } catch {
      setError('The card was charged, but the job did not update. Open this page again.');
      setState('view');
    }
  }

  const { workItem, quote, business, deposit } = data || {};
  const price = workItem?.price || 0;
  const depositPercent = deposit?.percent || 50;
  const depositCents = paymentInfo?.depositCents || Math.floor(Math.round(price * 100) * depositPercent / 100);
  const remainingCents = Math.round(price * 100) - depositCents;
  const expDate = quote?.expiresAt
    ? new Date(quote.expiresAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
    : null;

  // --- Loading ---
  if (state === 'loading') {
    return (
      <div className="wiq-page">
        <div className="wiq-card wiq-center">
          <div className="wiq-spinner" />
        </div>
      </div>
    );
  }

  // --- Not found ---
  if (state === 'not_found') {
    return (
      <div className="wiq-page">
        <div className="wiq-card wiq-center">
          <h2>Quote Not Found</h2>
          <p className="wiq-muted">This quote link may be expired or invalid.</p>
        </div>
      </div>
    );
  }

  // --- Expired ---
  if (state === 'expired') {
    return (
      <div className="wiq-page">
        <div className="wiq-card wiq-center">
          <h2>Quote Expired</h2>
          <p className="wiq-muted">This quote is no longer available. Please contact {business?.name} for an updated price.</p>
        </div>
      </div>
    );
  }

  // --- Accepted ---
  if (state === 'accepted') {
    return (
      <div className="wiq-page">
        <div className="wiq-card wiq-center">
          <div className="wiq-check-circle">
            <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5 13l4 4L19 7"/></svg>
          </div>
          <h2>Estimate Accepted!</h2>
          <p className="wiq-muted">
            {deposit?.required
              ? 'Your deposit was received and your job is confirmed.'
              : `${business?.name} has been notified and will be in touch to schedule.`}
          </p>
          {workItem && (
            <div className="wiq-summary-box">
              <strong>{workItem.title}</strong>
              <div className="wiq-price-lg">${price.toLocaleString()}</div>
              {workItem.address && <div className="wiq-muted">{workItem.address}</div>}
            </div>
          )}
          {deposit?.required && paymentInfo && (
            <div className="wiq-deposit-receipt">
              <div className="wiq-receipt-row"><span>Deposit paid</span><span className="wiq-green">${(depositCents / 100).toFixed(2)}</span></div>
              <div className="wiq-receipt-row"><span>Remaining (due after service)</span><span>${(remainingCents / 100).toFixed(2)}</span></div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // --- Deposit payment ---
  if (state === 'deposit' && paymentInfo && stripePromise) {
    return (
      <div className="wiq-page">
        <div className="wiq-header">
          <div className="wiq-brand">{business?.name}</div>
        </div>
        <div className="wiq-card">
          <h3>Pay Deposit</h3>
          <div className="wiq-deposit-split">
            <div className="wiq-receipt-row"><span>Deposit due now</span><span className="wiq-green">${(depositCents / 100).toFixed(2)}</span></div>
            <div className="wiq-receipt-row"><span>Remaining after service</span><span>${(remainingCents / 100).toFixed(2)}</span></div>
          </div>
          <Elements stripe={stripePromise} options={{ clientSecret: paymentInfo.clientSecret, appearance: { theme: 'stripe' } }}>
            <DepositForm depositCents={depositCents} onSuccess={handlePaymentSuccess} onError={setError} />
          </Elements>
        </div>
        {error && <div className="wiq-card wiq-error">{error}</div>}
      </div>
    );
  }

  // --- Quote view ---
  return (
    <div className="wiq-page">
      <div className="wiq-header">
        <div className="wiq-brand">{business?.name}</div>
        <p className="wiq-muted">Hi {workItem?.customerName?.split(' ')[0] || 'there'}, here's your estimate</p>
      </div>

      {/* Price card */}
      <div className="wiq-price-card">
        <div className="wiq-price-label">Estimated price</div>
        <div className="wiq-price-amount">${price.toLocaleString()}</div>
        {deposit?.required && (
          <div className="wiq-deposit-note">
            <div className="wiq-deposit-split">
              <div className="wiq-receipt-row"><span>Deposit due today ({depositPercent}%)</span><span className="wiq-green">${(depositCents / 100).toFixed(2)}</span></div>
              <div className="wiq-receipt-row"><span>Remaining after service</span><span>${(remainingCents / 100).toFixed(2)}</span></div>
            </div>
          </div>
        )}
      </div>

      {/* Job details */}
      <div className="wiq-card">
        <h3>Job Details</h3>
        <div className="wiq-detail-row"><span className="wiq-muted">Service</span><span>{workItem?.title}</span></div>
        {workItem?.description && <p className="wiq-description">{workItem.description}</p>}
        {workItem?.address && <div className="wiq-detail-row"><span className="wiq-muted">Address</span><span>{workItem.address}</span></div>}
        {workItem?.preferredDate && <div className="wiq-detail-row"><span className="wiq-muted">Preferred date</span><span>{workItem.preferredDate}</span></div>}
      </div>

      {/* Expiry */}
      {expDate && <p className="wiq-expiry">This estimate is valid until {expDate}</p>}

      {/* Error */}
      {error && <div className="wiq-card wiq-error">{error}</div>}

      {/* Accept button */}
      <button onClick={handleAccept} className="wiq-btn wiq-btn-accept">
        {deposit?.required ? 'Accept & Pay Deposit' : 'Accept Estimate'}
      </button>

      <p className="wiq-footer">Questions? Reply to the email from {business?.name}.</p>
    </div>
  );
}
