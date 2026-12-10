/**
 * Rivet-owner access to customer accounts.
 *
 * RIVET_OWNER_EMAILS is a server-only allowlist. Callers who are not on it
 * get the same 404 as a missing route. Opening an account mints a one-time
 * Supabase magic-link token and returns it to the owner. It is not emailed.
 * The open is written to support_logins before the token is returned.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERIFICATION_TYPES = new Set(['magiclink', 'email', 'invite']);

export function ownerAllowlist(source = process.env.RIVET_OWNER_EMAILS) {
  return String(source || '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

export function isPlatformOwner(email, allowlist) {
  const normalized = String(email || '').trim().toLowerCase();
  return Boolean(normalized) && allowlist.includes(normalized);
}

export function isUuid(value) {
  return UUID.test(String(value || '').trim());
}

export function ownerUserId(business, memberships) {
  const owners = (memberships || [])
    .filter((row) => row.business_id === business.id && row.role === 'owner' && row.user_id)
    .slice()
    .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  return owners[0]?.user_id || business.owner_user_id || null;
}

export function buildAccountList({ businesses, memberships, users }) {
  const byId = new Map((users || []).map((user) => [user.id, user]));
  return (businesses || [])
    .map((business) => {
      const userId = ownerUserId(business, memberships);
      const user = userId ? byId.get(userId) : null;
      const meta = user?.user_metadata || {};
      return {
        businessId: business.id,
        businessName: business.name,
        slug: business.slug || '',
        vertical: business.vertical || '',
        createdAt: business.created_at,
        ownerEmail: user?.email || null,
        ownerName: meta.display_name || meta.contact_name || null,
      };
    })
    .sort((a, b) => a.businessName.localeCompare(b.businessName, undefined, { sensitivity: 'base' }));
}

export function magicLinkToken(linkData) {
  const props = linkData?.properties || {};
  const tokenHash = props.hashed_token || props.token_hash || '';
  if (!tokenHash) return null;
  const rawType = props.verification_type || 'magiclink';
  return {
    tokenHash,
    verificationType: VERIFICATION_TYPES.has(rawType) ? rawType : 'magiclink',
  };
}

export function supportResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}

async function listAllUsers(supabase) {
  const users = [];
  for (let page = 1; page <= 50; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const batch = data?.users || [];
    users.push(...batch);
    if (batch.length < 200) break;
  }
  return users;
}

export async function loadAccounts(supabase) {
  const { data: businesses, error: bizErr } = await supabase
    .from('businesses')
    .select('id, name, slug, vertical, created_at, owner_user_id')
    .order('name');
  if (bizErr) throw bizErr;

  const { data: memberships, error: memErr } = await supabase
    .from('business_memberships')
    .select('business_id, user_id, role, created_at')
    .eq('role', 'owner');
  if (memErr) throw memErr;

  const users = await listAllUsers(supabase);
  return buildAccountList({
    businesses: businesses || [],
    memberships: memberships || [],
    users,
  });
}

export async function openSupportLogin(supabase, { actor, businessId, ip }) {
  const { data: business, error: bizErr } = await supabase
    .from('businesses')
    .select('id, name, owner_user_id')
    .eq('id', businessId)
    .maybeSingle();
  if (bizErr) throw bizErr;
  if (!business) return { status: 404, body: { error: 'Account not found' } };

  const { data: memberships, error: memErr } = await supabase
    .from('business_memberships')
    .select('business_id, user_id, role, created_at')
    .eq('business_id', business.id)
    .eq('role', 'owner');
  if (memErr) throw memErr;

  const userId = ownerUserId(business, memberships || []);
  if (!userId) return { status: 404, body: { error: 'That account has no owner to sign in as.' } };

  const { data: userResult, error: userErr } = await supabase.auth.admin.getUserById(userId);
  if (userErr) throw userErr;
  const target = userResult?.user;
  const email = String(target?.email || '').trim().toLowerCase();
  if (!target?.id || !email) {
    return { status: 404, body: { error: 'That account has no owner to sign in as.' } };
  }

  let link;
  try {
    link = await supabase.auth.admin.generateLink({ type: 'magiclink', email });
  } catch {
    console.error('support-access link failed');
    return { status: 500, body: { error: 'Could not open that account.' } };
  }
  const token = magicLinkToken(link?.data);
  if (link?.error || !token) {
    console.error('support-access link failed', link?.error?.code || link?.error?.status || 'unknown');
    return { status: 500, body: { error: 'Could not open that account.' } };
  }

  const { error: auditErr } = await supabase.from('support_logins').insert({
    actor_user_id: actor.id,
    actor_email: String(actor.email || '').trim().toLowerCase(),
    target_user_id: target.id,
    target_email: email,
    business_id: business.id,
    ip: ip || null,
  });
  if (auditErr) {
    console.error('support-access audit failed', auditErr.code || 'unknown');
    return { status: 500, body: { error: 'Could not open that account.' } };
  }

  return {
    status: 200,
    body: {
      tokenHash: token.tokenHash,
      verificationType: token.verificationType,
      email,
      businessId: business.id,
      businessName: business.name,
    },
  };
}

function bearerUserToken(req) {
  const header = req.headers.get('authorization') || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token || null;
}

export async function handleSupportRequest(req, { supabase, allowlist, checkRateLimit, clientIp }) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return supportResponse({ error: 'Method not allowed' }, 405);
  }

  const token = bearerUserToken(req);
  if (!token) return supportResponse({ error: 'Unauthorized' }, 401);

  const { data, error } = await supabase.auth.getUser(token);
  const user = data?.user;
  if (error || !user?.id || !user.email) return supportResponse({ error: 'Unauthorized' }, 401);
  if (!isPlatformOwner(user.email, allowlist)) return supportResponse({ error: 'Not found' }, 404);

  const endpoint = req.method === 'GET' ? 'support-accounts' : 'support-login';
  const max = req.method === 'GET' ? 120 : 30;
  const allowed = await checkRateLimit(`support:${user.id}`, endpoint, 3600, max);
  if (!allowed) return supportResponse({ error: 'Too many attempts. Wait and try again.' }, 429);

  if (req.method === 'GET') {
    const accounts = await loadAccounts(supabase);
    return supportResponse({ accounts });
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return supportResponse({ error: 'Choose an account.' }, 400);
  }
  const businessId = String(body?.businessId || '').trim();
  if (!isUuid(businessId)) return supportResponse({ error: 'Choose an account.' }, 400);

  const result = await openSupportLogin(supabase, {
    actor: user,
    businessId,
    ip: clientIp,
  });
  return supportResponse(result.body, result.status);
}
