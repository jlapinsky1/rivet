import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';

export type SupportAccount = {
  businessId: string;
  businessName: string;
  slug: string;
  vertical: string;
  createdAt: string;
  ownerEmail: string | null;
  ownerName: string | null;
};

function asVerificationType(value: unknown): 'magiclink' | 'invite' | 'email' {
  if (value === 'invite' || value === 'email' || value === 'magiclink') return value;
  return 'magiclink';
}

export function useSupportAccess(userId: string | null) {
  const [status, setStatus] = useState<'hidden' | 'ready'>('hidden');
  const [accounts, setAccounts] = useState<SupportAccount[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const opening = useRef(false);

  useEffect(() => {
    if (!userId) {
      setStatus('hidden');
      setAccounts([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const token = session?.access_token;
        if (!token) {
          if (!cancelled) setStatus('hidden');
          return;
        }
        const res = await fetch('/api/support-access', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (cancelled) return;
        if (!res.ok) {
          setStatus('hidden');
          setAccounts([]);
          return;
        }
        const body = await res.json().catch(() => null);
        if (!body || !Array.isArray(body.accounts)) {
          setStatus('hidden');
          setAccounts([]);
          return;
        }
        setAccounts(body.accounts);
        setStatus('ready');
      } catch {
        if (!cancelled) setStatus('hidden');
      }
    })();
    return () => { cancelled = true; };
  }, [userId]);

  const openAccount = useCallback(async (businessId: string) => {
    if (opening.current) return;
    opening.current = true;
    setOpeningId(businessId);
    setActionError(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) {
        setActionError('Sign in again, then open the account.');
        return;
      }
      const res = await fetch('/api/support-access', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ businessId }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.tokenHash) {
        const message = typeof body.error === 'string' ? body.error : 'Could not open that account.';
        setActionError(message.slice(0, 180));
        return;
      }
      const { error } = await supabase.auth.verifyOtp({
        token_hash: body.tokenHash,
        type: asVerificationType(body.verificationType),
      });
      if (error) setActionError('Could not open that account. Try again.');
    } catch {
      setActionError('Could not reach Rivet. Check your connection and try again.');
    } finally {
      opening.current = false;
      setOpeningId(null);
    }
  }, []);

  return { status, accounts, actionError, openingId, openAccount };
}
