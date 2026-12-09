/**
 * Internal only. Tags the signed-in Rivet phone with its business id so a
 * quote-request event reaches that phone. Nothing here is shown to the contractor.
 */
let profileId = '';
let listening = false;

function applyProfile() {
  if (!profileId || typeof window === 'undefined') return;
  const pe = window.PushEngage;
  if (!pe || typeof pe.push !== 'function') return;
  const id = profileId;
  pe.push(function () {
    if (typeof pe.setProfileId !== 'function') return;
    pe.setProfileId(id).catch(() => {});
  });
}

export function identifyContractor(businessId) {
  profileId = businessId ? String(businessId) : '';
  if (typeof window !== 'undefined' && !listening) {
    listening = true;
    window.addEventListener('PushEngage.onSubscriptionChange', applyProfile);
  }
  applyProfile();
}
