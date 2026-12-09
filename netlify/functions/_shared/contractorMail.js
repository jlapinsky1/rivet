export const MAIL_ADDRESS = 'noreply@myrivet.io';

export function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function mailDisplayName(name) {
  return String(name || '').replace(/[<>"\r\n]/g, '').trim().slice(0, 80);
}

export function contractorFrom(name) {
  const display = mailDisplayName(name) || 'Your contractor';
  return `${display} <${MAIL_ADDRESS}>`;
}

export async function businessBrandForId(supabase, businessId) {
  if (!businessId || typeof supabase?.from !== 'function') {
    return { name: '', phone: '', tagline: '' };
  }
  const { data } = await supabase
    .from('businesses')
    .select('name, settings')
    .eq('id', businessId)
    .maybeSingle();
  const branding = data?.settings?.quoteFormConfig?.branding || {};
  return {
    name: data?.name || '',
    phone: String(branding.phone || '').trim(),
    tagline: String(branding.tagline || '').trim(),
  };
}

export async function businessNameForId(supabase, businessId) {
  const brand = await businessBrandForId(supabase, businessId);
  return brand.name;
}

export async function businessNameForUser(supabase, userId) {
  if (!userId || typeof supabase?.from !== 'function') return '';
  const { data: membership } = await supabase
    .from('business_memberships')
    .select('business_id')
    .eq('user_id', userId)
    .limit(1)
    .maybeSingle();
  let businessId = membership?.business_id;
  if (!businessId) {
    const { data: client } = await supabase
      .from('commercial_clients')
      .select('business_id')
      .eq('user_id', userId)
      .maybeSingle();
    businessId = client?.business_id;
  }
  return businessNameForId(supabase, businessId);
}
