import { createContext, useContext, useState, useCallback, useEffect } from 'react';
import { api, setApiToken, getApiToken, setOnUnauthorized, setAuthTokens, clearAuthTokens, setRefreshToken } from '../api';
import { identify as analyticsIdentify, reset as analyticsReset, track } from '../utils/analytics';
import { initPushNotifications, teardownPushNotifications, getPushToken } from '../utils/push';
import { linkInstallToUser } from '../utils/installTracking';
import { getDeviceInfo, getClientPlatform } from '../utils/deviceInfo';

const AuthContext = createContext(null);

// Returns the path to redirect to, or null if the input is unsafe (off-origin,
// protocol-relative, or otherwise abusable). Used by the bridge-token flow,
// where `?redirect=...` is taken from the URL and must not point off-site.
function sanitizeRedirectPath(raw) {
  if (!raw || typeof raw !== 'string') return null;
  // Reject anything that isn't a normal absolute path on this origin.
  // - Must start with a single "/" (not "//" — that's a protocol-relative URL).
  // - Must NOT contain a "\" which some browsers normalize to "/" creating
  //   bypass surface.
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  try {
    const u = new URL(raw, window.location.origin);
    if (u.origin !== window.location.origin) return null;
    return u.pathname + u.search + u.hash;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => {
    try {
      const saved = localStorage.getItem('replab_user');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  const [token, setToken] = useState(() => getApiToken());

  const logout = useCallback(() => {
    // Fire-and-forget server-side revocation. /auth/logout bumps token_version
    // so the refresh token cached on this device can no longer mint new access
    // tokens. Don't await — a network blip must not trap the user mid-logout,
    // and local-state cleanup below should happen regardless of server result.
    // It also removes this phone's push token, so the next person to use the
    // phone doesn't get this account's notifications.
    const pushToken = getPushToken();
    api('/auth/logout', { method: 'POST', body: JSON.stringify(pushToken ? { pushToken } : {}) }).catch(() => {});

    // Tell the service worker to wipe its cache BEFORE we clear tokens. The
    // current worker (v7) caches only app files, but an older v6 worker still
    // active during the upgrade cached authed GETs by URL, which the next user
    // on a shared device could see. Best-effort: no controller = nothing cached.
    // (Saved data and queued saves are wiped by clearAuthTokens below.)
    try {
      if (typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_AUTH_CACHE' });
      }
    } catch (_) {}

    // Clears access token, refresh token, and cached user.
    clearAuthTokens();
    setToken(null);
    setUser(null);
    analyticsReset();
    teardownPushNotifications().catch(() => {});
  }, []);

  // Boot push notifications once we have an authenticated user. Safe no-op on
  // web (guarded by Capacitor.isNativePlatform). Idempotent — re-runs while
  // already initialized return immediately.
  useEffect(() => {
    if (!user) return;
    initPushNotifications().catch(() => {});
  }, [user]);

  // Attach the signed-in account to this native install (admin install ->
  // account conversion). Covers login, signup, and app start with a saved
  // session. No-op on web or once linked; retries on next run if it fails.
  useEffect(() => {
    if (!user || !token) return;
    linkInstallToUser();
  }, [user, token]);

  // Register 401 handler — clears auth state without page reload
  useEffect(() => {
    setOnUnauthorized(logout);
    return () => setOnUnauthorized(null);
  }, [logout]);

  // JWT bridge — pick up token from URL when redirected from trainer/admin dashboard
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const bridgeToken = params.get('authToken');
    const bridgeRefreshToken = params.get('refreshToken');
    const redirectPath = params.get('redirect');
    if (!bridgeToken) return;

    // Store the JWT pair and clean URL immediately. The bridge may or may not
    // include a refresh token — older bridges issued access-only. If there's
    // no refresh token, the session will end when the 15-min access token
    // expires and api.js fails to refresh.
    setApiToken(bridgeToken);
    setRefreshToken(bridgeRefreshToken || null);
    setToken(bridgeToken);
    window.history.replaceState({}, '', '/');

    // Fetch user data with the bridge token. AbortController prevents
    // "set state on unmounted component" if the user navigates mid-fetch.
    const controller = new AbortController();
    let redirectTimer;
    fetch('/auth/me', {
      headers: { 'Authorization': 'Bearer ' + bridgeToken },
      signal: controller.signal,
    })
      .then(r => {
        if (!r.ok) throw new Error(`/auth/me returned ${r.status}`);
        return r.json();
      })
      .then(data => {
        if (data.user) {
          try { localStorage.setItem('replab_user', JSON.stringify(data.user)); } catch {}
          setUser(data.user);
        }
      })
      .catch((err) => {
        if (err.name === 'AbortError') return;
        // Bridge token was rejected — clear it so the user lands on login instead
        // of in a half-authenticated state with a token but no user object.
        if (import.meta.env.DEV) console.warn('Bridge token auth failed:', err);
        clearAuthTokens();
        setToken(null);
      });

    // Open-redirect guard: only allow same-origin paths. Strip absolute URLs,
    // protocol-relative URLs (//evil.com), and anything that fails URL parse
    // against the current origin.
    const safePath = sanitizeRedirectPath(redirectPath);
    if (safePath) {
      redirectTimer = setTimeout(() => { window.location.replace(safePath); }, 50);
    }

    return () => {
      controller.abort();
      if (redirectTimer) clearTimeout(redirectTimer);
    };
  }, []);

  // Helper to set all auth state atomically, cleaning up on failure.
  // Accepts `{ accessToken, refreshToken, user }` from /auth/login, /auth/signup,
  // and /auth/demo. `token` (legacy alias of accessToken) is also accepted.
  function applyAuth(data) {
    try {
      setAuthTokens(data);
      try { localStorage.setItem('replab_user', JSON.stringify(data.user)); } catch {}
      setToken(data.accessToken ?? data.token ?? null);
      setUser(data.user);
    } catch {
      // If anything fails, clear everything to avoid partial state
      clearAuthTokens();
      setToken(null);
      setUser(null);
      throw new Error('Failed to save login state');
    }
  }

  const login = useCallback(async (identifier, password) => {
    const data = await api('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier, password }),
    });
    applyAuth(data);
    if (data?.user?.id != null) {
      analyticsIdentify(data.user.id, {
        email: data.user.email,
        username: data.user.username,
      });
    }
    track('login_completed', { userId: data?.user?.id, method: 'email' });
    return data;
  }, []);

  const signup = useCallback(async (identifier, password, extra = {}) => {
    const data = await api('/auth/signup', {
      method: 'POST',
      // platform: iOS app / Android app / website, for the admin dashboard.
      body: JSON.stringify({ identifier, password, platform: getClientPlatform(), ...extra }),
    });
    applyAuth(data);
    if (data?.user?.id != null) {
      analyticsIdentify(data.user.id, {
        email: data.user.email,
        username: data.user.username,
      });
    }
    track('signup_completed', { userId: data?.user?.id, method: 'email' });
    return data;
  }, []);

  // "Continue with Google / Apple". `social` is the result of
  // signInWithProvider() (utils/socialAuth). The server signs in an existing
  // user or creates one; data.isNewUser tells the caller which it was.
  const socialSignIn = useCallback(async (social) => {
    let utm = {};
    try { utm = JSON.parse(localStorage.getItem('replab_utm') || '{}'); } catch {}
    let timezone;
    try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { timezone = undefined; }
    const deviceInfo = await getDeviceInfo();

    const data = await api('/auth/social', {
      method: 'POST',
      body: JSON.stringify({
        idToken: social.idToken,
        firstName: social.firstName || undefined,
        lastName: social.lastName || undefined,
        timezone: timezone || undefined,
        utmSource: utm.utm_source || undefined,
        utmMedium: utm.utm_medium || undefined,
        utmCampaign: utm.utm_campaign || undefined,
        utmContent: utm.utm_content || undefined,
        utmTerm: utm.utm_term || undefined,
        deviceInfo: deviceInfo || undefined,
        platform: getClientPlatform(),
      }),
    });
    // A 409 LINK_REQUIRES_PASSWORD (verified email matches an account that
    // has a password) throws out of api() with err.data.linkToken; the caller
    // asks for the password and finishes via socialLink / socialLinkWithoutPassword.
    return finishSocialAuth(data, social.provider);
  }, []);

  function finishSocialAuth(data, provider) {
    applyAuth(data);
    if (data?.user?.id != null) {
      analyticsIdentify(data.user.id, {
        email: data.user.email,
        username: data.user.username,
      });
    }
    if (data?.isNewUser) {
      try { localStorage.removeItem('replab_utm'); } catch {}
      track('signup_completed', { userId: data?.user?.id, method: provider });
    } else {
      track('login_completed', { userId: data?.user?.id, method: provider });
    }
    return data;
  }

  // Connect Google/Apple to an existing password account by confirming its
  // password once — both sign-in methods keep working afterwards.
  const socialLink = useCallback(async (linkToken, password, provider) => {
    const data = await api('/auth/social/link', {
      method: 'POST',
      body: JSON.stringify({ linkToken, password }),
    });
    track('social_account_linked', { method: provider, keptPassword: true });
    return finishSocialAuth(data, provider);
  }, []);

  // "Forgot it": connect without the password, which turns the password off
  // and signs out other devices. A new one can be set in Profile.
  const socialLinkWithoutPassword = useCallback(async (linkToken, provider) => {
    const data = await api('/auth/social/link-without-password', {
      method: 'POST',
      body: JSON.stringify({ linkToken }),
    });
    track('social_account_linked', { method: provider, keptPassword: false });
    return finishSocialAuth(data, provider);
  }, []);

  // Add a password to a Google/Apple-only account. The server signs out other
  // devices and returns fresh tokens so this one stays signed in.
  const setPassword = useCallback(async (password) => {
    const data = await api('/auth/set-password', {
      method: 'PUT',
      body: JSON.stringify({ password }),
    });
    applyAuth(data);
    return data;
  }, []);

  const demo = useCallback(async () => {
    const data = await api('/auth/demo', { method: 'POST' });
    applyAuth(data);
    return data;
  }, []);

  const updateUser = useCallback((newUser) => {
    try { localStorage.setItem('replab_user', JSON.stringify(newUser)); } catch {}
    setUser(newUser);
  }, []);

  const isAuthenticated = !!token;

  return (
    <AuthContext.Provider value={{ user, token, login, signup, socialSignIn, socialLink, socialLinkWithoutPassword, setPassword, demo, logout, updateUser, isAuthenticated }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
