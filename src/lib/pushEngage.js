/**
 * Internal only. Tags the signed-in Rivet phone with its business id so a
 * quote-request event reaches that phone. The prompt stays off the sign-in
 * screen, where it was covering the email field.
 */
const APP_ID = 'ba460153-b210-4b63-82ca-ce48ee9d57f5';
const SDK_SRC = 'https://clientcdn.pushengage.com/sdks/pushengage-web-sdk.js';

let profileId = '';
let listening = false;
let started = false;

function loadSdk() {
  if (started || typeof document === 'undefined') return;
  started = true;
  window.PushEngage = window.PushEngage || [];
  window._peq = window._peq || [];
  window.PushEngage.push(['init', { appId: APP_ID }]);
  if (document.querySelector(`script[src="${SDK_SRC}"]`)) return;
  const script = document.createElement('script');
  script.src = SDK_SRC;
  script.async = true;
  document.head.appendChild(script);
}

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
  if (!profileId || typeof window === 'undefined') return;
  loadSdk();
  if (!listening) {
    listening = true;
    window.addEventListener('PushEngage.onSubscriptionChange', applyProfile);
  }
  applyProfile();
}
