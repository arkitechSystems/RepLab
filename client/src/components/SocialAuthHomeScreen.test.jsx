// Google / Apple sign-in from an iPhone Home Screen icon: the page leaves for
// the sign-in page and finishes when it loads again.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const plugin = { signInWithGoogle: vi.fn(), signInWithApple: vi.fn(), getRedirectResult: vi.fn(), getIdToken: vi.fn(), signOut: vi.fn(), getCurrentUser: vi.fn() };
const initializeApp = vi.fn();
vi.mock('firebase/auth', () => ({ getAuth: () => ({ authStateReady: () => Promise.resolve() }) }));
vi.mock('firebase/app', () => ({ initializeApp, getApps: () => [] }));
vi.mock('@capacitor-firebase/authentication', () => ({ FirebaseAuthentication: plugin }));
const socialSignIn = vi.fn();
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ socialSignIn }) }));
vi.mock('./ConnectAccountModal', () => ({ default: () => null }));

const KEY = 'replab_social_redirect';
const realLocation = window.location;
const onSignedIn = vi.fn();
const onError = vi.fn();
const google = () => screen.getByRole('button', { name: 'Continue with Google' });
async function open({ host = 'replab-fitness.com', standalone = true } = {}) {
  vi.resetModules();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...realLocation, host } });
  Object.defineProperty(navigator, 'standalone', { configurable: true, value: standalone });
  const Buttons = (await import('./SocialAuthButtons')).default;
  render(<Buttons onSignedIn={onSignedIn} onError={onError} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.stubEnv('VITE_FIREBASE_API_KEY', 'test-key');
  vi.stubEnv('VITE_FIREBASE_APP_ID', 'test-app');
  plugin.getCurrentUser.mockResolvedValue({});
  plugin.getIdToken.mockResolvedValue({ token: 'id-token' });
  plugin.signOut.mockResolvedValue();
  socialSignIn.mockResolvedValue({ isNewUser: false });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
  delete navigator.standalone;
});

describe('sign-in from a Home Screen icon', () => {
  it('leaves for Google through our own address', async () => {
    plugin.signInWithGoogle.mockReturnValue(new Promise(() => {}));
    await open();
    await waitFor(() => expect(google()).toBeEnabled());
    expect(initializeApp.mock.calls[0][0].authDomain).toBe('replab-fitness.com');
    fireEvent.click(google());
    await waitFor(() => expect(plugin.signInWithGoogle).toHaveBeenCalledWith({ mode: 'redirect' }));
    expect(JSON.parse(localStorage.getItem(KEY)).provider).toBe('google');
  });

  it('finishes signing in when the page comes back', async () => {
    localStorage.setItem(KEY, JSON.stringify({ provider: 'google', at: Date.now() }));
    plugin.getRedirectResult.mockResolvedValue({ user: { displayName: 'Jane Doe' } });
    await open();
    expect(google()).toBeDisabled();
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(socialSignIn.mock.calls[0][0]).toMatchObject({ provider: 'google', idToken: 'id-token', firstName: 'Jane' });
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('just shows the buttons again after backing out', async () => {
    localStorage.setItem(KEY, JSON.stringify({ provider: 'google', at: Date.now() }));
    plugin.getRedirectResult.mockResolvedValue({ user: null });
    await open();
    await waitFor(() => expect(google()).toBeEnabled());
    expect(socialSignIn).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('ignores an old visit, and keeps the window in normal tabs and on other addresses', async () => {
    localStorage.setItem(KEY, JSON.stringify({ provider: 'google', at: Date.now() - 11 * 60_000 }));
    await open();
    await waitFor(() => expect(google()).toBeEnabled());
    expect(plugin.getRedirectResult).not.toHaveBeenCalled();
    for (const where of [{ standalone: false }, { host: 'willfit.onrender.com' }]) {
      cleanup();
      initializeApp.mockClear();
      plugin.signInWithGoogle.mockReset().mockResolvedValue({ user: {} });
      await open(where);
      await waitFor(() => expect(google()).toBeEnabled());
      expect(initializeApp.mock.calls[0][0].authDomain).toBe('replabapp-c3a0d.firebaseapp.com');
      fireEvent.click(google());
      await waitFor(() => expect(plugin.signInWithGoogle).toHaveBeenCalledWith({ mode: 'popup' }));
    }
  });
});
