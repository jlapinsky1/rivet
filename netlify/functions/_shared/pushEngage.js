/**
 * Server-side event for the same moment as the contractor's new-request email.
 * The site API key stays in PUSHENGAGE_API_KEY. profile_id is the business id.
 */
export const NEW_QUOTE_REQUEST_EVENT = 'new_quote_request';

const TRACK_URL = 'https://s2s.pushengage.com/api/v1/events';

function eventData(data) {
  if (!data || typeof data !== 'object') return undefined;
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,254}$/.test(key)) continue;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) out[key] = trimmed.slice(0, 500);
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value;
    } else if (typeof value === 'boolean') {
      out[key] = value;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

export async function trackContractorEvent({ profileId, eventName, data }) {
  const apiKey = process.env.PUSHENGAGE_API_KEY;
  const profile = String(profileId || '').trim();
  const name = String(eventName || '').trim().slice(0, 64);
  if (!apiKey || !profile || !name || name.startsWith('PushEngage.')) {
    return { ok: false, skipped: !apiKey ? 'missing_api_key' : 'missing_target' };
  }

  const body = { event_name: name, profile_id: profile };
  const payload = eventData(data);
  if (payload) body.data = payload;

  try {
    const res = await fetch(TRACK_URL, {
      method: 'POST',
      headers: {
        'Api-Key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err?.message || 'PushEngage request failed' };
  }
}
