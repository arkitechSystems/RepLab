// "Continue with Google / Apple" — provider sign-in through Firebase Auth.
//
// Firebase is only the identity broker here: we sign the user in with the
// provider, take the resulting Firebase ID token, hand it to our server
// (POST /auth/social), and then sign straight back out of Firebase. Our own
// JWT access/refresh pair remains the only session.
//
// Native (iOS/Android): @capacitor-firebase/authentication drives the OS
// sign-in sheets (Google blocks its OAuth page inside WebViews, so a web
// redirect can't work there). Web: the same plugin's web implementation,
// which wraps the Firebase JS SDK popup. If the browser blocks the popup we ask
// people to allow it (isPopupBlocked).
//
// iPhone/iPad Home Screen icon: a popup can't report back there, so the whole
// page goes to Google or Apple and returns (usesRedirect). That only works when
// Firebase's sign-in page is on our own address, because browsers keep two
// sites' storage apart: server/firebaseAuthProxy.js serves it at /__/auth/, and
// https://replab-fitness.com/__/auth/handler is registered with Google and Apple.

import { Capacitor } from '@capacitor/core';

// Firebase web-app config. Only needed on web — native reads
// GoogleService-Info.plist / google-services.json instead. Values come from
// Firebase console → Project settings → Your apps → Web app.
const WEB_CONFIG = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'replabapp-c3a0d.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'replabapp-c3a0d',
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

// Hide the buttons on web until the Firebase web config is in the build, so
// production never shows buttons that can't work.
export function isSocialAuthAvailable() {
  if (Capacitor.isNativePlatform()) return true;
  return !!(WEB_CONFIG.apiKey && WEB_CONFIG.appId);
}

let pluginPromise = null;

// Loads (and on web, initializes Firebase for) the plugin. Call it on page
// mount so the click handler doesn't wait on a network import — Safari only
// allows the popup while the tap's user activation is still fresh.
//
// Resolves to { plugin } — NEVER to the plugin itself. A Capacitor plugin is
// a Proxy that answers every property, including `then`, so resolving a
// promise (or returning from an async function) with it makes JS treat it as
// a thenable and call plugin.then(), which never settles: the await hangs
// forever and no native call is made. That was the "stuck Google / Apple
// button" bug. Always unwrap with `(await preloadSocialAuth())?.plugin`.
export function preloadSocialAuth() {
  if (!isSocialAuthAvailable()) return Promise.resolve(null);
  if (!pluginPromise) {
    pluginPromise = (async () => {
      if (!Capacitor.isNativePlatform()) {
        const { initializeApp, getApps } = await import('firebase/app');
        if (getApps().length === 0) initializeApp(usesRedirect() ? { ...WEB_CONFIG, authDomain: REDIRECT_HOST } : WEB_CONFIG);
      }
      const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');
      if (!Capacitor.isNativePlatform()) {
        // Importing the plugin isn't enough: its web code and Firebase's own
        // setup (which contacts Google) otherwise wait for the first tap, and
        // Safari then blocks the window because it opens too long after it.
        // If this fails or takes over 5 seconds, a tap still tries on its own.
        const warmUp = (async () => {
          await FirebaseAuthentication.getCurrentUser();
          const { getAuth } = await import('firebase/auth');
          await getAuth().authStateReady();
        })().catch(() => {});
        await Promise.race([warmUp, new Promise((r) => { setTimeout(r, 5000); })]);
      }
      return { plugin: FirebaseAuthentication };
    })().catch((err) => {
      pluginPromise = null;
      throw err;
    });
  }
  return pluginPromise;
}

// True for "user closed the sheet / popup" across platforms, so the UI can
// stay quiet instead of showing an error for a deliberate cancel.
export function isSocialCancel(err) {
  const text = `${err?.code || ''} ${err?.message || ''}`;
  return /cancel|closed-by-user|popup-closed|1001|12501|SIGN_IN_CANCELLED/i.test(text);
}

// True when the browser refused to open the sign-in window (web only).
export function isPopupBlocked(err) {
  return /popup-blocked/i.test(`${err?.code || ''} ${err?.message || ''}`);
}

function splitName(displayName) {
  if (!displayName || typeof displayName !== 'string') return { firstName: '', lastName: '' };
  const parts = displayName.trim().split(/\s+/);
  return { firstName: parts.shift() || '', lastName: parts.join(' ') };
}

// Turns a completed plugin sign-in into what our server needs, then signs
// out of Firebase (best-effort) so no second session lingers on the device.
// keepSession leaves Firebase signed in — account deletion needs that for
// revokeAppleSignIn, which signs out itself afterwards.
async function finishSignIn(FirebaseAuthentication, result, provider, keepSession = false) {
  const { token } = await FirebaseAuthentication.getIdToken();
  // Apple only shares the name on the very first authorization; the native
  // plugin surfaces it as user.displayName. Google's name is also in the
  // ID token, which the server falls back to.
  const { firstName, lastName } = splitName(result?.user?.displayName);
  const credential = result?.credential || {};
  if (!keepSession) FirebaseAuthentication.signOut().catch(() => {});
  return {
    provider,
    idToken: token,
    firstName,
    lastName,
    // Used only by account deletion to revoke Sign in with Apple (see
    // revokeAppleSignIn). iOS returns an authorization code; web/Android
    // return an Apple access token.
    appleRevokeToken: provider === 'apple' ? (credential.authorizationCode || credential.accessToken || null) : null,
  };
}

function runProviderSignIn(FirebaseAuthentication, provider, mode) {
  if (provider === 'google') {
    return FirebaseAuthentication.signInWithGoogle(mode ? { mode } : undefined);
  }
  return FirebaseAuthentication.signInWithApple({ scopes: ['email', 'name'], ...(mode ? { mode } : {}) });
}

// Signs in with 'google' | 'apple'. Resolves to { provider, idToken,
// firstName, lastName, appleRevokeToken }. Pass { keepSession: true } only for
// the delete-account confirmation.
export async function signInWithProvider(provider, { keepSession = false } = {}) {
  const FirebaseAuthentication = (await preloadSocialAuth())?.plugin;
  if (!FirebaseAuthentication) throw new Error('Google and Apple sign-in are not available yet.');
  // Account deletion (keepSession) stays a popup: leaving the page would lose
  // the delete confirmation the person is in the middle of.
  if (!keepSession && usesRedirect()) {
    savePendingRedirect(provider);
    try {
      // Leaves the page, so this normally never returns; the answer is picked
      // up by finishRedirectSignIn when the page loads again.
      await runProviderSignIn(FirebaseAuthentication, provider, 'redirect');
    } catch (err) {
      savePendingRedirect(null);
      throw err;
    }
    return new Promise(() => {});
  }
  const mode = Capacitor.isNativePlatform() ? undefined : 'popup';
  const result = await runProviderSignIn(FirebaseAuthentication, provider, mode);
  return finishSignIn(FirebaseAuthentication, result, provider, keepSession);
}

const REDIRECT_HOST = 'replab-fitness.com';
function usesRedirect() {
  return isIosHomeScreen() && window.location.host === REDIRECT_HOST;
}

// Remembers that someone left for Google or Apple, so the page they come back
// to knows to finish the sign-in. Ignored after 10 minutes.
const PENDING_KEY = 'replab_social_redirect';
const PENDING_MAX_MS = 10 * 60_000;
function savePendingRedirect(provider) {
  try {
    if (provider) localStorage.setItem(PENDING_KEY, JSON.stringify({ provider, at: Date.now() }));
    else localStorage.removeItem(PENDING_KEY);
  } catch { /* storage unavailable */ }
}

// 'google' | 'apple' if someone is just back from that sign-in page, else null.
export function pendingRedirectProvider() {
  if (!usesRedirect()) return null;
  try {
    const { provider, at } = JSON.parse(localStorage.getItem(PENDING_KEY)) || {};
    const age = Date.now() - at;
    return ['google', 'apple'].includes(provider) && age >= 0 && age < PENDING_MAX_MS ? provider : null;
  } catch {
    return null;
  }
}

// Finishes a sign-in after coming back. Resolves to the same thing as
// signInWithProvider, or null if the person backed out.
export async function finishRedirectSignIn(provider) {
  savePendingRedirect(null);
  const FirebaseAuthentication = (await preloadSocialAuth())?.plugin;
  const result = await FirebaseAuthentication.getRedirectResult();
  if (!result?.user) return null;
  return finishSignIn(FirebaseAuthentication, result, provider);
}

// Firebase takes about 8 seconds to report that someone closed the sign-in
// window. Call this just before signInWithProvider: it notes the window Firebase
// opens and calls onClosed 1.5 seconds after it closes, so the buttons can be
// used again. A completed sign-in closes the window too and still finishes.
// Returns a function that stops watching. Does nothing in the apps, where the
// phone's own sign-in sheet reports a cancel right away.
export function watchPopupClose(onClosed) {
  if (Capacitor.isNativePlatform()) return () => {};
  const realOpen = window.open;
  let poll = null;
  let timer = null;
  const noteWindow = (...args) => {
    restore();
    const popup = realOpen.apply(window, args);
    if (popup) {
      poll = setInterval(() => {
        if (!popup.closed) return;
        clearInterval(poll);
        timer = setTimeout(onClosed, 1500);
      }, 250);
    }
    return popup;
  };
  function restore() {
    if (window.open === noteWindow) window.open = realOpen;
  }
  window.open = noteWindow;
  return () => {
    restore();
    clearInterval(poll);
    clearTimeout(timer);
  };
}

// Opened from a Home Screen icon on iPhone or iPad. Firebase can't see a
// sign-in window there, so sign-in uses a full-page redirect (usesRedirect).
export function isIosHomeScreen() {
  return !Capacitor.isNativePlatform() && typeof navigator !== 'undefined' && navigator.standalone === true;
}

// Sign-in has no time limit of its own, so a lost answer left the button
// spinning forever. Calls onTimeout once if nothing has come back:
//  - 2 minutes after the tap (time for a password and a 2-step code), or
//  - 20 seconds after coming back to this tab. On a phone the sign-in page is
//    its own tab, so being back here means it finished or was abandoned.
// Returns a function that stops the clock.
export const SIGN_IN_TIMEOUT_MS = 120_000;
export const BACK_ON_PAGE_TIMEOUT_MS = 20_000;
export function startSignInTimer(onTimeout, limitMs = SIGN_IN_TIMEOUT_MS) {
  const deadline = Date.now() + limitMs;
  let timer;
  const arm = (ms) => {
    clearTimeout(timer);
    // While the person is still on the sign-in tab, wait until they're back.
    timer = setTimeout(() => { if (!document.hidden) { stop(); onTimeout(); } }, ms);
  };
  const onVisible = () => {
    if (!document.hidden) arm(Math.max(Math.min(deadline - Date.now(), BACK_ON_PAGE_TIMEOUT_MS), 5000));
  };
  function stop() {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisible);
  }
  if (!Capacitor.isNativePlatform()) document.addEventListener('visibilitychange', onVisible);
  arm(limitMs);
  return stop;
}

// Apple requires apps that offer Sign in with Apple to revoke the user's
// Apple tokens when they delete their account. Call right after the server
// confirms deletion, using the result of signInWithProvider('apple',
// { keepSession: true }) from the delete confirmation — Firebase's revoke
// call needs that Firebase session. Also removes the Firebase Auth user
// record and signs out. Every step is best-effort: the RepLab account is
// already deleted by the time this runs.
export async function finishSocialAccountDeletion(appleRevokeToken) {
  const FirebaseAuthentication = (await preloadSocialAuth().catch(() => null))?.plugin;
  if (!FirebaseAuthentication) return;
  if (appleRevokeToken) {
    await FirebaseAuthentication.revokeAccessToken({ token: appleRevokeToken }).catch((err) => {
      if (import.meta.env.DEV) console.warn('Apple token revoke failed:', err);
    });
  }
  await FirebaseAuthentication.deleteUser().catch(() => {});
  await FirebaseAuthentication.signOut().catch(() => {});
}

// Drops a Firebase session kept by { keepSession: true } when the deletion
// didn't go through (server error, user backed out).
export async function signOutSocial() {
  const FirebaseAuthentication = (await preloadSocialAuth().catch(() => null))?.plugin;
  if (FirebaseAuthentication) await FirebaseAuthentication.signOut().catch(() => {});
}
