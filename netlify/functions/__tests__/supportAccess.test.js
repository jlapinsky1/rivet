import { describe, it, expect } from 'vitest';
import {
  ownerAllowlist,
  isPlatformOwner,
  isUuid,
  ownerUserId,
  buildAccountList,
  magicLinkToken,
  handleSupportRequest,
} from '../_shared/supportAccess.js';

const OWNER = 'owner@rivet.test';
const BIZ = 'a0000000-0000-0000-0000-000000000001';
const OTP = '999111';
const ACTION = 'https://example.test/auth/v1/verify?token=secret-link';

function request({ method = 'GET', token = 'good-token', body, ip = '203.0.113.8' } = {}) {
  return {
    method,
    headers: new Headers({
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'x-forwarded-for': ip,
    }),
    json: async () => body,
  };
}

function supabaseStub(state) {
  return {
    auth: {
      getUser: async () => state.getUser,
      admin: {
        listUsers: async ({ page }) => {
          state.pages.push(page);
          return state.listUsers;
        },
        getUserById: async (id) => state.getUserById(id),
        generateLink: async (args) => {
          state.links.push(args);
          return state.linkResult;
        },
      },
    },
    from(table) {
      const chain = {
        select() { return chain; },
        order() { return chain; },
        eq() { return chain; },
        insert(row) {
          state.inserts.push({ table, row });
          chain.result = state.insertResult;
          return chain;
        },
        maybeSingle: async () => state.one[table],
        then(resolve, reject) {
          return Promise.resolve(chain.result || state.many[table]).then(resolve, reject);
        },
      };
      return chain;
    },
  };
}

function ownerState(overrides = {}) {
  return {
    pages: [],
    links: [],
    inserts: [],
    getUser: { data: { user: { id: 'actor-1', email: 'Owner@Rivet.test' } }, error: null },
    listUsers: {
      data: {
        users: [
          { id: 'user-mason', email: 'mason@shop.test', user_metadata: { display_name: 'Mason' } },
          { id: 'user-ada', email: 'ada@shop.test', user_metadata: { contact_name: 'Ada' } },
        ],
      },
      error: null,
    },
    many: {
      businesses: {
        data: [
          { id: BIZ, name: 'Zebra Co', slug: 'zebra', vertical: 'handyman', created_at: '2026-01-02T00:00:00Z', owner_user_id: 'user-ada' },
          { id: 'b0000000-0000-0000-0000-000000000002', name: 'Mason Home', slug: 'mason', vertical: 'junk_removal', created_at: '2026-01-01T00:00:00Z', owner_user_id: 'user-mason' },
        ],
        error: null,
      },
      business_memberships: {
        data: [
          { business_id: BIZ, user_id: 'user-ada', role: 'owner', created_at: '2026-01-02T00:00:00Z' },
          { business_id: 'b0000000-0000-0000-0000-000000000002', user_id: 'user-mason', role: 'owner', created_at: '2026-01-01T00:00:00Z' },
        ],
        error: null,
      },
    },
    one: {
      businesses: {
        data: { id: BIZ, name: 'Zebra Co', owner_user_id: 'user-ada' },
        error: null,
      },
    },
    getUserById: async () => ({ data: { user: { id: 'user-ada', email: 'Ada@Shop.test' } }, error: null }),
    linkResult: {
      data: {
        properties: {
          hashed_token: 'hashed-token-value',
          email_otp: OTP,
          verification_type: 'magiclink',
          action_link: ACTION,
        },
      },
      error: null,
    },
    insertResult: { data: null, error: null },
    ...overrides,
  };
}

async function call(state, req, { allow = true, allowlist = [OWNER] } = {}) {
  const rates = [];
  const res = await handleSupportRequest(req, {
    supabase: supabaseStub(state),
    allowlist,
    clientIp: '203.0.113.8',
    checkRateLimit: async (...args) => {
      rates.push(args);
      return allow;
    },
  });
  const body = await res.json();
  return { status: res.status, body, rates, cache: res.headers.get('cache-control') };
}

describe('platform owner allowlist', () => {
  it('parses emails and ignores everyone else', () => {
    const list = ownerAllowlist(' Owner@Rivet.test, ,second@rivet.test ');
    expect(list).toEqual(['owner@rivet.test', 'second@rivet.test']);
    expect(isPlatformOwner('OWNER@rivet.test', list)).toBe(true);
    expect(isPlatformOwner('mason@shop.test', list)).toBe(false);
    expect(isPlatformOwner('owner@rivet.test', [])).toBe(false);
  });
});

describe('account list', () => {
  it('uses the earliest owner membership and sorts by business name', () => {
    const accounts = buildAccountList({
      businesses: ownerState().many.businesses.data,
      memberships: [
        { business_id: BIZ, user_id: 'user-late', role: 'owner', created_at: '2026-06-01T00:00:00Z' },
        { business_id: BIZ, user_id: 'user-ada', role: 'owner', created_at: '2026-01-02T00:00:00Z' },
        { business_id: 'b0000000-0000-0000-0000-000000000002', user_id: 'user-mason', role: 'owner', created_at: '2026-01-01T00:00:00Z' },
      ],
      users: ownerState().listUsers.data.users.concat([
        { id: 'user-late', email: 'late@shop.test', user_metadata: {} },
      ]),
    });
    expect(accounts.map((row) => row.businessName)).toEqual(['Mason Home', 'Zebra Co']);
    expect(accounts[1].ownerEmail).toBe('ada@shop.test');
    expect(accounts[1].ownerName).toBe('Ada');
    expect(ownerUserId(
      { id: 'missing', owner_user_id: 'fallback-user' },
      [],
    )).toBe('fallback-user');
  });
});

describe('support access handler', () => {
  it('rejects anonymous and non-owner callers before listing accounts', async () => {
    const missing = await call(ownerState(), request({ token: '' }));
    expect(missing.status).toBe(401);

    const state = ownerState({
      getUser: { data: { user: { id: 'cust', email: 'mason@shop.test' } }, error: null },
    });
    state.many.businesses = null;
    const denied = await call(state, request());
    expect(denied.status).toBe(404);
    expect(state.pages).toEqual([]);
  });

  it('lists accounts for an allowlisted owner', async () => {
    const state = ownerState();
    const res = await call(state, request());
    expect(res.status).toBe(200);
    expect(res.cache).toBe('no-store');
    expect(res.body.accounts.map((row) => row.businessName)).toEqual(['Mason Home', 'Zebra Co']);
    expect(res.rates[0][1]).toBe('support-accounts');
  });

  it('returns a one-time token and records the open without the code or link', async () => {
    const state = ownerState();
    const res = await call(state, request({
      method: 'POST',
      body: { businessId: BIZ },
    }));
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      'businessId', 'businessName', 'email', 'tokenHash', 'verificationType',
    ]);
    expect(res.body.tokenHash).toBe('hashed-token-value');
    expect(res.body.email).toBe('ada@shop.test');
    expect(JSON.stringify(res.body)).not.toContain(OTP);
    expect(JSON.stringify(res.body)).not.toContain('secret-link');
    expect(state.links).toEqual([{ type: 'magiclink', email: 'ada@shop.test' }]);
    expect(state.inserts[0]).toEqual({
      table: 'support_logins',
      row: {
        actor_user_id: 'actor-1',
        actor_email: 'owner@rivet.test',
        target_user_id: 'user-ada',
        target_email: 'ada@shop.test',
        business_id: BIZ,
        ip: '203.0.113.8',
      },
    });
  });

  it('withholds the token when the audit row cannot be saved', async () => {
    const state = ownerState({ insertResult: { data: null, error: { code: '42P01' } } });
    const res = await call(state, request({ method: 'POST', body: { businessId: BIZ } }));
    expect(res.status).toBe(500);
    expect(res.body.tokenHash).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('hashed-token-value');
  });

  it('rate limits before minting a token', async () => {
    const state = ownerState();
    const res = await call(state, request({ method: 'POST', body: { businessId: BIZ } }), { allow: false });
    expect(res.status).toBe(429);
    expect(state.links).toEqual([]);
  });

  it('rejects a bad account id', async () => {
    const res = await call(ownerState(), request({ method: 'POST', body: { businessId: 'nope' } }));
    expect(res.status).toBe(400);
    expect(isUuid(BIZ)).toBe(true);
    expect(magicLinkToken({ properties: { hashed_token: 'abc', verification_type: 'nope' } }).verificationType).toBe('magiclink');
  });
});
