/**
 * Tags the signed-in phone with its business id so a new job can alert that
 * phone when the app is closed. The on-page opt-in stays off.
 */
const APP_ID = 'ba460153-b210-4b63-82ca-ce48ee9d57f5';
const SDK_SRC = 'https://clientcdn.pushengage.com/sdks/pushengage-web-sdk.js';
const ASKED_KEY = 'rivet.push.asked';

let profileId = '';
let listening = false;
let started = false;
let waiting = false;

function loadSdk() {
  if (started || typeof document === 'undefined') return;
  started = true;
  window.PushEngage = window.PushEngage || [];
  window._peq = window._peq || [];
  window.PushEngage.push(['init', {
    appId: APP_ID,
    disabledDefaultPrompt: true,
  }]);
  if (document.querySelector(`script[src="${SDK_SRC}"]`)) return;
  const script = document.createElement('script');
  script.src = SDK_SRC;
  script.async = true;
  document.head.appendChild(script);
}

function tagProfile() {
  if (!profileId || typeof window === 'undefined') return;
  const pe = window.PushEngage;
  if (!pe || typeof pe.push !== 'function') return;
  pe.push(['add-to-profile', profileId]);
}

function permission() {
  try {
    return window.Notification.permission;
  } catch {
    return '';
  }
}

function allowBackgroundAlerts() {
  const current = permission();
  if (current === 'denied' || current === '') return;
  if (current === 'granted') {
    tagProfile();
    return;
  }
  try {
    if (window.localStorage.getItem(ASKED_KEY) === '1') return;
    window.localStorage.setItem(ASKED_KEY, '1');
  } catch {
    return;
  }
  window.PushEngage.push(['subscribe']);
}

function whenReady() {
  if (waiting) return;
  waiting = true;
  let tries = 0;
  const timer = window.setInterval(() => {
    tries += 1;
    const pe = window.PushEngage;
    const ready = pe && typeof pe.setProfileId === 'function';
    if (!ready && tries < 40) return;
    window.clearInterval(timer);
    waiting = false;
    if (ready) allowBackgroundAlerts();
  }, 250);
}

export function identifyContractor(businessId) {
  profileId = businessId ? String(businessId) : '';
  if (!profileId || typeof window === 'undefined') return;
  loadSdk();
  if (!listening) {
    listening = true;
    window.addEventListener('PushEngage.onSubscriptionChange', tagProfile);
  }
  whenReady();
}
