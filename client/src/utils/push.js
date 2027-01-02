// Push notification bootstrap for Capacitor (iOS + Android).
//
// On web this is a no-op — `Capacitor.isNativePlatform()` is false in the
// browser, so we never request permission and never attempt to register.
// When bundled into the iOS or Android app via `npx cap sync`, the real
// plugin is wired up and this module starts behaving.
//
// Call initPushNotifications() once the user is authenticated. It's
// idempotent — guarded by a module-level flag — so re-running on every
// auth state change is safe and cheap.
//
// Single plugin: @capacitor-firebase/messaging handles permissions,
// registration, and FCM tokens on both platforms directly — no separate
// @capacitor/push-notifications plugin. (Previously we ran both, which
// meant they fought over the native foreground-notification handler; only
// one plugin can own it at a time.)
//
// Token flow:
//   - Android: getToken() returns an FCM token directly once Firebase is
//     configured; notification permission only gates the visible alert on
//     Android 13+, not FCM token generation. FCM's onNewToken (surfaced here
//     as 'tokenReceived') only fires when a token is first created or
//     rotated, NOT on every launch, so we pull with getToken() immediately
//     on init rather than waiting on that listener.
//   - iOS: the native plugin calls UIApplication.registerForRemoteNotifications()
//     as soon as it loads (every launch — this does NOT show a permission
//     prompt, it just opens the APNs channel). Once AppDelegate forwards the
//     resulting device token, the plugin sets it as the Firebase APNs token
//     and fires 'apnsTokenReceived' — since that reliably fires every launch,
//     we pull the FCM token via getToken() from that listener rather than
//     also doing an unconditional pull (which would just double the call).
//     'tokenReceived' is still wired up on both platforms to catch token
//     rotation after init.
//   - Prerequisites for iOS FCM: GoogleService-Info.plist must be in the
//     Xcode project and Firebase Messaging pod must be installed. See
//     _marketing/iOS-SUBMISSION-PLAYBOOK.md.

import { Capacitor } from '@capacitor/core';
import { api } from '../api';

let initialized = false;
let currentToken = null;
// iOS hands over its device token once per launch. Remember that, so signing
// in again after a logout (same launch) can ask Firebase for the token itself.
let apnsReady = false;

// The push token registered for the signed-in account, or null.
export function getPushToken() {
  return currentToken;
}

async function registerTokenOnServer(token, platform) {
  try {
    await api('/push/register', {
      method: 'POST',
      body: JSON.stringify({ pushToken: token, platform }),
    });
    currentToken = token;
  } catch (err) {
    if (import.meta.env.DEV) console.warn('[push] failed to register token with server:', err?.message || err);
  }
}

// initPushNotifications(): SAFE for auto-call on auth. Never triggers the
// OS permission prompt — only attaches listeners and finishes registering
// if the user has ALREADY granted permission (via a previous explicit
// requestPushPermission() call). Apple guideline 4.5.4 requires push
// permission requests to follow a contextualized user action, so the
// prompt is gated behind requestPushPermission() below — call that from
// an "Enable Notifications" button with explanatory copy, NOT from app
// launch / auth state changes.
export async function initPushNotifications() {
  if (initialized) return;
  if (!Capacitor.isNativePlatform()) return; // web: no-op

  let FirebaseMessaging;
  try {
    ({ FirebaseMessaging } = await import('@capacitor-firebase/messaging'));
  } catch (err) {
    if (import.meta.env.DEV) console.warn('[push] plugin not available:', err?.message || err);
    return;
  }

  try {
    // ONLY check current status — never call requestPermissions() from this
    // path. If the user hasn't granted yet, exit silently; the explicit
    // requestPushPermission() function below is the only path that prompts.
    const perm = await FirebaseMessaging.checkPermissions();
    if (perm.receive !== 'granted') return;

    initialized = true;
    const platform = Capacitor.getPlatform(); // 'ios' | 'android'

    // Fires with a ready-to-use FCM token — on Android this is the primary
    // path; on iOS it's Firebase's token-refresh callback (fires once the
    // APNs token has been set, see apnsTokenReceived below).
    FirebaseMessaging.addListener('tokenReceived', (event) => {
      if (event?.token) registerTokenOnServer(event.token, platform);
    });

    if (platform === 'ios') {
      // Fires once AppDelegate forwards the APNs device token and the
      // plugin sets it on Messaging — pull the FCM token explicitly here.
      // registerForRemoteNotifications() runs on every launch (native plugin
      // init), so this reliably fires each time; events are also retained
      // until consumed, so a listener attached after the fact still gets it.
      const pullToken = async () => {
        try {
          const fcm = await FirebaseMessaging.getToken();
          if (fcm?.token) registerTokenOnServer(fcm.token, platform);
        } catch (err) {
          if (import.meta.env.DEV) console.warn('[push] getToken after APNs registration failed:', err?.message || err);
        }
      };
      if (apnsReady) pullToken();
      FirebaseMessaging.addListener('apnsTokenReceived', () => {
        apnsReady = true;
        pullToken();
      });
    } else {
      // Android has no APNs handshake to wait for, and FCM's onNewToken only
      // fires when a token is first created or rotated — not on every
      // launch — so a stable, already-issued token needs an explicit pull.
      try {
        const fcm = await FirebaseMessaging.getToken();
        if (fcm?.token) registerTokenOnServer(fcm.token, platform);
      } catch (err) {
        if (import.meta.env.DEV) console.warn('[push] initial getToken failed, relying on listeners:', err?.message || err);
      }
    }

    // Foreground receipt — no-op for now; we can wire an in-app toast later.
    FirebaseMessaging.addListener('notificationReceived', () => {});

    // User tapped the notification. Community likes open the feed at the
    // liked item (server/communityLikeNotifier.js); otherwise navigate to the
    // session if the payload carries templateId/date (server/pushScheduler.js).
    FirebaseMessaging.addListener('notificationActionPerformed', (action) => {
      const data = action?.notification?.data || {};
      if (data.kind === 'community_like' && /^[a-z]+-\d+$/.test(data.itemKey || '')) {
        if (typeof window !== 'undefined') window.location.assign(`/community?item=${data.itemKey}`);
      } else if (data.templateId && data.date) {
        const target = `/session/${data.templateId}/${data.date}`;
        if (typeof window !== 'undefined') window.location.assign(target);
      }
    });
  } catch (err) {
    if (import.meta.env.DEV) console.warn('[push] init failed:', err?.message || err);
  }
}

// requestPushPermission(): explicit user-initiated permission flow. CALL
// THIS from an "Enable Notifications" button (or similar) that has already
// shown the user explanatory copy ("Get reminders for your scheduled
// workouts"). Returns 'granted' / 'denied' / 'unavailable'. Apple guideline
// 4.5.4: the OS permission prompt must follow a contextualized user
// action, NOT fire automatically on app launch.
export async function requestPushPermission() {
  if (!Capacitor.isNativePlatform()) return 'unavailable';

  let FirebaseMessaging;
  try {
    ({ FirebaseMessaging } = await import('@capacitor-firebase/messaging'));
  } catch (err) {
    if (import.meta.env.DEV) console.warn('[push] plugin not available:', err?.message || err);
    return 'unavailable';
  }

  try {
    let perm = await FirebaseMessaging.checkPermissions();
    if (perm.receive === 'prompt' || perm.receive === 'prompt-with-rationale') {
      perm = await FirebaseMessaging.requestPermissions();
    }
    if (perm.receive !== 'granted') return perm.receive || 'denied';

    // Permission granted — drive initialization so listeners + token
    // registration happen. initPushNotifications() is idempotent.
    await initPushNotifications();
    return 'granted';
  } catch (err) {
    if (import.meta.env.DEV) console.warn('[push] requestPushPermission failed:', err?.message || err);
    return 'denied';
  }
}

export async function teardownPushNotifications() {
  if (!Capacitor.isNativePlatform()) {
    initialized = false;
    currentToken = null;
    return;
  }

  // The server forgets the token as part of POST /auth/logout (AuthContext).
  // Clear these first: signing in again right away must start fresh.
  initialized = false;
  currentToken = null;
  try {
    const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
    if (!initialized) await FirebaseMessaging.removeAllListeners();
  } catch (_) {}
}
