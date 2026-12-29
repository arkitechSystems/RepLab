import { Capacitor } from '@capacitor/core';

// Production builds carry the Sentry and PostHog keys (client/.env.production),
// so a build opened on this PC (browser tests, vite preview) must not report as
// a real user. The phone apps also run on "localhost", hence the native check.
export function reportingAllowed(host = window.location.hostname, native = Capacitor.isNativePlatform()) {
  return native || !['localhost', '127.0.0.1', '[::1]'].includes(host);
}
