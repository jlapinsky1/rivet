import { afterEach, describe, expect, it, vi } from 'vitest';
import { NEW_QUOTE_REQUEST_EVENT, trackContractorEvent } from '../_shared/pushEngage.js';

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
