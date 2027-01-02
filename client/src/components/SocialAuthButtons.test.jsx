import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';

const plugin = { signInWithGoogle: vi.fn(), signInWithApple: vi.fn(), getIdToken: vi.fn(), signOut: vi.fn(), getCurrentUser: vi.fn() };
let finishSetup;
const authStateReady = vi.fn(() => new Promise((resolve) => { finishSetup = resolve; }));
vi.mock('firebase/auth', () => ({ getAuth: () => ({ authStateReady }) }));
vi.mock('firebase/app', () => ({ initializeApp: vi.fn(), getApps: () => [] }));
vi.mock('@capacitor-firebase/authentication', () => ({ FirebaseAuthentication: plugin }));
const socialSignIn = vi.fn();
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ socialSignIn }) }));
vi.mock('./ConnectAccountModal', () => ({ default: () => null }));

let SocialAuthButtons;
beforeAll(async () => {
  vi.stubEnv('VITE_FIREBASE_API_KEY', 'test-key');
  vi.stubEnv('VITE_FIREBASE_APP_ID', 'test-app');
  SocialAuthButtons = (await import('./SocialAuthButtons')).default;

  // Safari blocks the window when setup is still running at the tap, so the
  // buttons stay off until Firebase is ready.
  render(<SocialAuthButtons />);
  await vi.waitFor(() => expect(authStateReady).toHaveBeenCalled());
  expect(plugin.getCurrentUser).toHaveBeenCalled();
  expect(google()).toBeDisabled();
  await act(async () => { finishSetup(); });
  await vi.waitFor(() => expect(google()).toBeEnabled());
  cleanup();
});

const realOpen = vi.fn();

// A sign-in window the test finishes or closes by hand.
function openWindow() {
  const popup = { closed: false };
  realOpen.mockReturnValueOnce(popup);
  plugin.signInWithGoogle.mockImplementationOnce(() => new Promise((resolve, reject) => {
    Object.assign(popup, { resolve, reject });
    window.open('about:blank');
  }));
  return popup;
}
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const google = () => screen.getByRole('button', { name: 'Continue with Google' });

const onSignedIn = vi.fn();
const onError = vi.fn();
beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  window.open = realOpen;
  plugin.getIdToken.mockResolvedValue({ token: 'id-token' });
  plugin.signOut.mockResolvedValue();
  socialSignIn.mockResolvedValue({ isNewUser: true });
  render(<SocialAuthButtons onSignedIn={onSignedIn} onError={onError} />);
  await flush();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('SocialAuthButtons', () => {
  it('unlocks soon after someone closes the window, and a second try works', async () => {
    const first = openWindow();
    fireEvent.click(google());
    await flush();
    expect(google()).toBeDisabled();
    first.closed = true;
    await wait(2000);
    expect(google()).toBeEnabled();

    const second = openWindow();
    fireEvent.click(google());
    await flush();
    // Firebase reports the first window's close late: it must not unlock or complain.
    first.reject({ code: 'auth/cancelled-popup-request' });
    await flush();
    expect(google()).toBeDisabled();
    second.resolve({ user: { displayName: 'Jane Doe' } });
    await flush();
    expect(onSignedIn).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls.filter(([m]) => m)).toEqual([]);
  });

  it('still signs in when Google answers after the buttons unlocked', async () => {
    const popup = openWindow();
    fireEvent.click(google());
    await flush();
    popup.closed = true;
    await wait(3000);
    expect(google()).toBeEnabled();
    popup.resolve({ user: { displayName: 'Jane Doe' } });
    await flush();
    expect(socialSignIn).toHaveBeenCalledWith(expect.objectContaining({ provider: 'google', idToken: 'id-token', firstName: 'Jane' }));
    expect(onSignedIn).toHaveBeenCalledTimes(1);
  });

  it('stays locked while the window is in use', async () => {
    openWindow();
    fireEvent.click(google());
    await flush();
    await wait(60_000);
    expect(google()).toBeDisabled();
    expect(window.open).toBe(realOpen); // left as it was found
  });

  it('gives up with a message after 2 minutes, and a late answer still signs in', async () => {
    const popup = openWindow();
    fireEvent.click(google());
    await flush();
    await wait(119_000);
    expect(google()).toBeDisabled();
    await wait(2000);
    expect(google()).toBeEnabled();
    expect(onError).toHaveBeenLastCalledWith(expect.stringMatching(/didn't finish/i));
    popup.resolve({ user: { displayName: 'Jane Doe' } });
    await flush();
    expect(onSignedIn).toHaveBeenCalledTimes(1);
  });

  it('gives up 20 seconds after coming back from the sign-in tab', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    openWindow();
    fireEvent.click(google());
    await flush();
    await wait(180_000); // still on the Google tab
    expect(google()).toBeDisabled();
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await wait(21_000);
    expect(google()).toBeEnabled();
    expect(onError).toHaveBeenLastCalledWith(expect.stringMatching(/didn't finish/i));
    hidden.mockRestore();
  });

  it('says so when the browser blocks the window', async () => {
    plugin.signInWithGoogle.mockRejectedValueOnce({ code: 'auth/popup-blocked', message: 'Firebase: Error (auth/popup-blocked).' });
    fireEvent.click(google());
    await flush();
    expect(onError).toHaveBeenLastCalledWith(expect.stringMatching(/allow pop-ups/i));
    expect(google()).toBeEnabled();
  });
});
