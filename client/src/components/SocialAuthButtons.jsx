import { useEffect, useRef, useState } from 'react';
import * as Sentry from '@sentry/react';
import { useAuth } from '../context/AuthContext';
import { friendlyError } from '../utils/errors';
import ConnectAccountModal from './ConnectAccountModal';
import {
  isSocialAuthAvailable,
  preloadSocialAuth,
  signInWithProvider,
  isSocialCancel,
  isPopupBlocked,
  watchPopupClose,
  startSignInTimer,
  isIosHomeScreen,
  pendingRedirectProvider,
  finishRedirectSignIn,
} from '../utils/socialAuth';

// "Continue with Apple" / "Continue with Google" for the Login and Signup
// pages. Handles the whole flow (provider sheet → POST /auth/social → auth
// state) and reports back through onSignedIn(data) / onError(message);
// data.isNewUser says whether an account was just created.
//
// Branding: Apple's HIG allows a white button on dark backgrounds (black
// logo + text, no smaller than the other sign-in buttons); Google's dark
// theme is #131314 fill, #8E918F 1px border, #E3E3E3 text, full-color "G".
// Both use the standard "Continue with …" labels.
// /auth/social's 4xx messages are written for users ("didn't share an
// email", "already exists…"), so show them as-is; everything else (Firebase
// errors, network, 5xx) goes through friendlyError.
function socialErrorMessage(err, fallback) {
  if (isPopupBlocked(err)) return 'Your browser blocked the sign-in window. Tap the button again. If it still happens, allow pop-ups for this site.';
  if (err?.status >= 400 && err?.status < 500 && err?.message) return err.message;
  return friendlyError(err, fallback);
}

function timeoutMessage(name) {
  if (isIosHomeScreen()) return `${name} sign-in didn't finish. Please try again. If it still happens, open replab-fitness.com in Safari, or use the RepLab app from the App Store.`;
  return `${name} sign-in didn't finish. Close the ${name} window if it's still open, then try again or sign in with your email.`;
}

export default function SocialAuthButtons({ onSignedIn, onError, radius = 2 }) {
  const { socialSignIn } = useAuth();
  // 'apple' | 'google' | null. Starts busy when someone is just back from that
  // sign-in page (Home Screen icon), until finishReturn below is done.
  const [busy, setBusy] = useState(pendingRedirectProvider);
  // Set when the provider's email matches an account that has a password:
  // { linkToken, provider, email } → ConnectAccountModal asks for it once.
  const [linkPrompt, setLinkPrompt] = useState(null);
  const attemptRef = useRef(0); // the latest tap; an older one must not touch the buttons
  const handlersRef = useRef({ onSignedIn, onError });
  handlersRef.current = { onSignedIn, onError };
  const available = isSocialAuthAvailable();

  async function finish(social) {
    let data;
    try {
      data = await socialSignIn(social);
    } catch (err) {
      if (err?.status === 409 && err?.data?.code === 'LINK_REQUIRES_PASSWORD' && err.data.linkToken) {
        setLinkPrompt({ linkToken: err.data.linkToken, provider: err.data.provider || social.provider, email: err.data.email });
        return;
      }
      throw err;
    }
    handlersRef.current.onSignedIn?.(data);
  }

  // Load everything the tap needs first, and keep the buttons off until then:
  // Safari blocks the sign-in window unless it opens right after the tap.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!available) return undefined;
    let mounted = true;
    preloadSocialAuth().catch(() => {}).finally(() => { if (mounted) setReady(true); });
    return () => { mounted = false; };
  }, [available]);

  // Back from Google or Apple's page (Home Screen icon only): finish signing in.
  async function finishReturn(provider) {
    const attempt = ++attemptRef.current;
    const name = provider === 'apple' ? 'Apple' : 'Google';
    const report = (message) => { if (attemptRef.current === attempt) handlersRef.current.onError?.(message); };
    const unlock = () => { if (attemptRef.current === attempt) setBusy(null); };
    const stopTimer = startSignInTimer(() => {
      unlock();
      report(timeoutMessage(name));
      Sentry.captureMessage('Social sign-in timed out', { level: 'warning', tags: { provider, stage: 'return', homeScreen: 'true' } });
    }, 30_000);
    try {
      const social = await finishRedirectSignIn(provider);
      if (social) await finish(social);
    } catch (err) {
      if (!isSocialCancel(err)) report(socialErrorMessage(err, `We couldn't sign you in with ${name}. Please try again.`));
    } finally {
      stopTimer();
      unlock();
    }
  }
  useEffect(() => {
    const provider = pendingRedirectProvider();
    if (provider) finishReturn(provider);
    // Swiping back from the sign-in page can restore this page as it was left,
    // with the button still spinning.
    const onPageShow = (e) => { if (e.persisted) { attemptRef.current += 1; setBusy(null); } };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the page opens
  }, []);

  async function handleClick(provider) {
    if (busy) return;
    const attempt = ++attemptRef.current;
    const setMyBusy = (value) => { if (attemptRef.current === attempt) setBusy(value); };
    handlersRef.current.onError?.('');
    setBusy(provider);
    const name = provider === 'apple' ? 'Apple' : 'Google';
    const stopWatching = watchPopupClose(() => setMyBusy(null));
    let stage = 'window'; // 'window' until the provider answers, then 'server'
    // Only unlocks the buttons and says so: a late answer still signs in.
    const stopTimer = startSignInTimer(() => {
      if (attemptRef.current !== attempt) return;
      setMyBusy(null);
      handlersRef.current.onError?.(timeoutMessage(name));
      Sentry.captureMessage('Social sign-in timed out', { level: 'warning', tags: { provider, stage, homeScreen: String(isIosHomeScreen()) } });
    });
    try {
      const social = await signInWithProvider(provider).finally(stopWatching);
      stage = 'server';
      setMyBusy(provider);
      await finish(social);
    } catch (err) {
      if (!isSocialCancel(err) && attemptRef.current === attempt) {
        handlersRef.current.onError?.(socialErrorMessage(err, `We couldn't sign you in with ${name}. Please try again.`));
      }
    } finally {
      stopTimer();
      setMyBusy(null);
    }
  }

  if (!available) return null;

  const base = {
    width: '100%',
    height: 48,
    borderRadius: radius,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    fontSize: 15,
    fontWeight: 600,
    fontFamily: 'inherit',
    cursor: 'pointer',
    transition: 'transform 0.1s, opacity 0.2s',
  };
  const spinner = <span className="replab-spinner inline-block" style={{ width: 18, height: 18 }} />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <button
        type="button"
        onClick={() => handleClick('apple')}
        disabled={!ready || !!busy}
        aria-label="Continue with Apple"
        className="active:scale-[0.98]"
        style={{ ...base, background: '#fff', color: '#000', border: 'none', opacity: !ready || (busy && busy !== 'apple') ? 0.5 : 1 }}
      >
        {busy === 'apple' ? spinner : (
          <>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
            </svg>
            Continue with Apple
          </>
        )}
      </button>

      <button
        type="button"
        onClick={() => handleClick('google')}
        disabled={!ready || !!busy}
        aria-label="Continue with Google"
        className="active:scale-[0.98]"
        style={{ ...base, background: '#131314', color: '#E3E3E3', border: '1px solid #8E918F', opacity: !ready || (busy && busy !== 'google') ? 0.5 : 1 }}
      >
        {busy === 'google' ? spinner : (
          <>
            <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
              <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
              <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
              <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
              <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
            </svg>
            Continue with Google
          </>
        )}
      </button>

      {/* "or" divider between the social buttons and the email form */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, margin: '8px 0 4px' }}>
        <div style={{ flex: 1, height: 1, background: 'rgba(255,255,255,0.1)' }} />
        <span style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.3em', color: 'rgba(255,255,255,0.35)' }}>or</span>
        <div style={{ flex: 1, height: 1, background: 'rgba(255,255,255,0.1)' }} />
      </div>

      {linkPrompt && (
        <ConnectAccountModal
          {...linkPrompt}
          onCancel={() => setLinkPrompt(null)}
          onSignedIn={(data) => {
            setLinkPrompt(null);
            handlersRef.current.onSignedIn?.(data);
          }}
        />
      )}
    </div>
  );
}
