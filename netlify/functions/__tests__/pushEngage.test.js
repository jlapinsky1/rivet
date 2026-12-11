import { afterEach, describe, expect, it, vi } from 'vitest';
import { NEW_QUOTE_REQUEST_EVENT, sendJobAlert, trackContractorEvent } from '../_shared/pushEngage.js';

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.PUSHENGAGE_API_KEY;
});

describe('trackContractorEvent', () => {
  it('posts the quote-request event for the business profile', async () => {
    const calls = [];
    process.env.PUSHENGAGE_API_KEY = 'test-key';
    vi.stubGlobal('fetch', async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200 };
    });

    const result = await trackContractorEvent({
      profileId: 'biz-1',
      eventName: NEW_QUOTE_REQUEST_EVENT,
      data: { customer_name: 'Ada', city: 'Austin', booking_id: 'book-1' },
    });

    expect(result.ok).toBe(true);
    expect(calls[0].url).toBe('https://s2s.pushengage.com/api/v1/events');
    expect(calls[0].init.headers['Api-Key']).toBe('test-key');
    expect(JSON.parse(calls[0].init.body)).toEqual({
      event_name: 'new_quote_request',
      profile_id: 'biz-1',
      data: { customer_name: 'Ada', city: 'Austin', booking_id: 'book-1' },
    });
  });

  it('does not call PushEngage when the API key is missing', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const result = await trackContractorEvent({
      profileId: 'biz-1',
      eventName: NEW_QUOTE_REQUEST_EVENT,
    });

    expect(result).toEqual({ ok: false, skipped: 'missing_api_key' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('sendJobAlert', () => {
  it('sends the alert only to that business and opens the app', async () => {
    const calls = [];
    process.env.PUSHENGAGE_API_KEY = 'test-key';
    process.env.URL = 'https://myrivet.io';
    vi.stubGlobal('fetch', async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200 };
    });

    const result = await sendJobAlert({
      profileId: 'biz-1',
      customerName: 'Ada',
      city: 'Austin',
    });

    expect(result.ok).toBe(true);
    expect(calls[0].url).toBe('https://api.pushengage.com/apiv1/notifications');
    const body = new URLSearchParams(calls[0].init.body);
    expect(body.get('profile_id')).toBe('biz-1');
    expect(body.get('notification_title')).toBe('New quote request');
    expect(body.get('notification_message')).toBe('Ada in Austin');
    expect(body.get('notification_url')).toBe('https://myrivet.io/admin');
    expect(body.get('notification_type')).toBe('now');
  });

  it('does not send when there is no business to target', async () => {
    process.env.PUSHENGAGE_API_KEY = 'test-key';
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const result = await sendJobAlert({ profileId: '', customerName: 'Ada', city: 'Austin' });

    expect(result).toEqual({ ok: false, skipped: 'missing_target' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
