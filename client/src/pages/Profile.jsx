import { useState, useEffect, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { useAuth } from '../context/AuthContext';
import { useConfirm } from '../context/ConfirmContext';
import { api, setApiToken, setAuthTokens, getApiToken } from '../api';
import { getPendingSaveCount } from '../queries/queryClient';
import { loadPathOrSaved } from '../queries/data';
import MyClientsCard from '../components/MyClientsCard';
import { offlineMessage } from '../queries/edits';
import { useToast } from '../context/ToastContext';
import StickyHeader from '../components/StickyHeader';
import { useHelpChat } from '../context/HelpChatContext';
import SplashScreen from '../components/SplashScreen';
import useFocusTrap from '../hooks/useFocusTrap';
import { APP_VERSION } from '../version';
import { getWorkoutColor } from '../utils/workoutColors';
import { signInWithProvider, finishSocialAccountDeletion, signOutSocial, isSocialCancel } from '../utils/socialAuth';
import PasswordInput from '../components/PasswordInput';
import BlockedPeople from '../components/BlockedPeople';

import { useFeatureFlag, FF_COMMUNITY } from '../utils/featureFlags';
import { COMMUNITY_SHARE_CATEGORIES, applyCommunityToggle } from '../utils/communitySharing';

// Touch-reactive ticker for the Personal Records strip. Scrolls left at a
// steady speed; while a finger is down it freezes and the user can drag the
// strip left/right to read it. On release we pause for 1s, then ramp the
// scroll speed from 0 back to full over the next 2s so the resume feels
// gentle rather than snapping back into motion.
//
// Driven entirely by requestAnimationFrame + transform — no React state in
// the hot path, so it doesn't re-render every frame.
function PRTicker({ items }) {
  const containerRef = useRef(null);
  const trackRef = useRef(null);
  const posRef = useRef(0);            // current translateX in px (negative = scrolled left)
  const pausedRef = useRef(false);     // true while finger is down
  const rampStartRef = useRef(0);      // timestamp when speed ramp began (0 = at full speed)
  const lastFrameRef = useRef(0);      // last rAF timestamp
  const halfWidthRef = useRef(0);      // width of one copy of `items` (track has two)
  const dragStartXRef = useRef(0);
  const dragStartPosRef = useRef(0);
  const resumeTimerRef = useRef(null);

  const SPEED = 50;          // px/sec — full scroll speed
  const PAUSE_AFTER_MS = 1000; // wait this long after release before ramping
  const RAMP_MS = 2000;        // ramp from 0 to full over this period

  // Measure one copy's width whenever items change so the wrap-around point
  // is right after layout.
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    halfWidthRef.current = track.scrollWidth / 2;
  }, [items]);

  useEffect(() => {
    let raf;
    const tick = (now) => {
      const last = lastFrameRef.current || now;
      const dt = (now - last) / 1000;
      lastFrameRef.current = now;

      if (!pausedRef.current && halfWidthRef.current > 0) {
        let speedFactor = 1;
        if (rampStartRef.current) {
          const elapsed = now - rampStartRef.current;
          if (elapsed >= RAMP_MS) {
            rampStartRef.current = 0;
            speedFactor = 1;
          } else {
            // ease-out: starts slow, accelerates smoothly
            const t = elapsed / RAMP_MS;
            speedFactor = t * t;
          }
        }
        posRef.current -= SPEED * speedFactor * dt;
        // Wrap: when we've scrolled one full copy off the left, jump forward
        // by one copy so the second copy seamlessly takes the lead.
        if (posRef.current <= -halfWidthRef.current) {
          posRef.current += halfWidthRef.current;
        }
      }

      const track = trackRef.current;
      if (track) track.style.transform = `translateX(${posRef.current}px)`;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const onPointerDown = (e) => {
    pausedRef.current = true;
    rampStartRef.current = 0; // cancel any in-progress ramp
    dragStartXRef.current = e.clientX;
    dragStartPosRef.current = posRef.current;
    if (resumeTimerRef.current) {
      clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e) => {
    if (!pausedRef.current) return;
    const dx = e.clientX - dragStartXRef.current;
    let next = dragStartPosRef.current + dx;
    // Keep position within one half-width window so the seamless loop holds
    // even after big drags.
    const half = halfWidthRef.current || 1;
    while (next <= -half) next += half;
    while (next > 0) next -= half;
    posRef.current = next;
    const track = trackRef.current;
    if (track) track.style.transform = `translateX(${posRef.current}px)`;
  };

  const onPointerUp = (e) => {
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    // Hold position for PAUSE_AFTER_MS, then begin the speed ramp.
    if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current);
    resumeTimerRef.current = setTimeout(() => {
      pausedRef.current = false;
      rampStartRef.current = performance.now();
      resumeTimerRef.current = null;
    }, PAUSE_AFTER_MS);
  };

  return (
    <div
      ref={containerRef}
      style={{ overflow: 'hidden', whiteSpace: 'nowrap', touchAction: 'pan-y', cursor: 'grab' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <div
        ref={trackRef}
        style={{ display: 'inline-block', fontSize: '12px', willChange: 'transform' }}
      >
        {[...items, ...items].map((pr, i) => (
          <span key={i}>
            <span style={{ color: '#ef4444', fontWeight: 700 }}>{pr.muscle} PR</span>
            <span style={{ color: 'rgba(255,255,255,0.5)', fontWeight: 300 }}>
              {` — ${pr.exercise} — ${pr.weight > 0 ? `${pr.weight} LBS` : 'BW'} × ${pr.reps}`}
            </span>
            <span style={{ color: 'rgba(255,255,255,0.1)', margin: '0 16px' }}>|</span>
          </span>
        ))}
      </div>
    </div>
  );
}

// Normalize a phone from the stored +1XXXXXXXXXX form (or any 10/11-digit
// variant) to the user-friendly "(XXX) XXX-XXXX". Falls back to the raw
// value for anything that doesn't look like a US 10-digit number.
function formatPhoneDisplay(raw) {
  if (!raw) return '';
  const digits = String(raw).replace(/\D/g, '');
  const ten = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  if (ten.length !== 10) return raw;
  return `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`;
}

function MetricInput({ label, value, unit, onChange }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-wf-gray-400 text-sm">{label}</span>
      <div className="flex items-center gap-1.5">
        <input
          type="number"
          inputMode="decimal"
          aria-label={unit ? `${label} (${unit})` : label}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
          placeholder="—"
          className="w-20 glass-input rounded-lg px-2 py-1.5 text-white text-sm text-right font-medium focus:outline-none transition-all placeholder:text-wf-gray-600"
        />
        {unit && <span className="text-wf-gray-500 text-xs w-6">{unit}</span>}
      </div>
    </div>
  );
}

// Split height entry: two boxes for feet + inches that combine into a single
// total-inches number (the on-disk format). Local string state lets the user
// blank a box while editing without us forcing it back to "0".
function HeightInput({ label, value, onChange }) {
  const totalInches = value ?? null;
  const derivedFeet = totalInches != null ? Math.floor(totalInches / 12) : '';
  const derivedInches = totalInches != null ? totalInches % 12 : '';
  const [feetStr, setFeetStr] = useState(String(derivedFeet));
  const [inchesStr, setInchesStr] = useState(String(derivedInches));

  // Sync local state when the parent value changes (e.g., metrics fetched
  // from the server after first render).
  useEffect(() => {
    setFeetStr(totalInches != null ? String(Math.floor(totalInches / 12)) : '');
    setInchesStr(totalInches != null ? String(totalInches % 12) : '');
  }, [totalInches]);

  const commit = (nextFeetStr, nextInchesStr) => {
    if (nextFeetStr === '' && nextInchesStr === '') {
      onChange(null);
      return;
    }
    const f = Number(nextFeetStr) || 0;
    const i = Number(nextInchesStr) || 0;
    onChange(f * 12 + i);
  };

  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-wf-gray-400 text-sm">{label}</span>
      <div className="flex items-center gap-1.5">
        <input
          type="number"
          inputMode="numeric"
          min="0"
          max="9"
          aria-label={`${label} feet`}
          value={feetStr}
          onChange={(e) => { const v = e.target.value; setFeetStr(v); commit(v, inchesStr); }}
          placeholder="—"
          className="w-12 glass-input rounded-lg px-2 py-1.5 text-white text-sm text-right font-medium focus:outline-none transition-all placeholder:text-wf-gray-600"
        />
        <span className="text-wf-gray-500 text-xs">ft</span>
        <input
          type="number"
          inputMode="numeric"
          min="0"
          max="11"
          aria-label={`${label} inches`}
          value={inchesStr}
          onChange={(e) => { const v = e.target.value; setInchesStr(v); commit(feetStr, v); }}
          placeholder="—"
          className="w-12 glass-input rounded-lg px-2 py-1.5 text-white text-sm text-right font-medium focus:outline-none transition-all placeholder:text-wf-gray-600"
        />
        <span className="text-wf-gray-500 text-xs">in</span>
      </div>
    </div>
  );
}

export default function Profile() {
  const communityUnlocked = useFeatureFlag(FF_COMMUNITY);
  const { user, logout, updateUser, setPassword: setAccountPassword } = useAuth();
  const confirmDialog = useConfirm();
  const showToast = useToast();
  const navigate = useNavigate();
  const { openHelp } = useHelpChat();
  const [metrics, setMetrics] = useState({
    height: null,
    weight: null,
    bodyFat: null,
    maxBench: null,
    maxSquat: null,
    maxDeadlift: null,
  });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [showSplash, setShowSplash] = useState(false);
  const [sessions, setSessions] = useState([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [theme, setTheme] = useState(() => localStorage.getItem('wf-theme') || 'dark');
  const [bibleVersesOn, setBibleVersesOn] = useState(() => localStorage.getItem('wf-bible-verses') !== 'off');
  // Visual placeholder until i18n is wired. Persists across reloads so the
  // pill on the landing page and this dropdown stay aligned once they're real.
  const [languagePref, setLanguagePref] = useState(() => localStorage.getItem('replab_locale') || 'en');
  // RepLab Community sharing — stored server-side (GET/PUT /community/settings)
  // because the feed is built on the server; defaults to everything on.
  // `all` is the master toggle; the rest are per-category (master off/on
  // switches them all — see applyCommunityToggle).
  const [communitySharing, setCommunitySharing] = useState({ all: true, pr: true, program: true, programComplete: true, streak: true });
  const [communitySharingSaving, setCommunitySharingSaving] = useState(false);
  const [communitySharingError, setCommunitySharingError] = useState('');
  // "Likes on my activity" push toggle — server-side (GET/PUT
  // /community/notifications) since the server decides whether to send.
  const [likePushesOn, setLikePushesOn] = useState(true);
  const [likePushesSaving, setLikePushesSaving] = useState(false);
  // Category key being switched off, while the Remove/Keep prompt is open.
  const [sharingOffPrompt, setSharingOffPrompt] = useState(null);
  const sharingOffTrapRef = useFocusTrap(!!sharingOffPrompt);
  // Workout-session defaults — keys shared with WorkoutSession.jsx so the
  // toggle here is the same value the session reads on mount. Any in-session
  // override (lock buttons, gear menu) writes back to the same key.
  // Full-screen mode default — when ON, opening a workout session auto-opens
  // the first exercise in full-screen. Per-session toggle in the in-session
  // gear popover overrides for that session only. Shared key with
  // WorkoutSession.jsx: `wf-default-fullscreen-mode`.
  const [defaultFullScreenMode, setDefaultFullScreenMode] = useState(() => {
    try { return JSON.parse(localStorage.getItem('wf-default-fullscreen-mode')) ?? false; } catch { return false; }
  });
  const [defaultPinWorkoutTimer, setDefaultPinWorkoutTimer] = useState(() => {
    try { return JSON.parse(localStorage.getItem('wf-default-pin-workout-timer')) ?? false; } catch { return false; }
  });
  const [defaultPinRestTimer, setDefaultPinRestTimer] = useState(() => {
    try { return JSON.parse(localStorage.getItem('wf-default-pin-rest-timer')) ?? true; } catch { return true; }
  });
  // Default ON — the rest timer pops out into its floating card at session
  // start so it's available as the user scrolls. Shared key with
  // WorkoutSession.jsx: `wf-default-float-rest-timer`.
  const [defaultFloatRestTimer, setDefaultFloatRestTimer] = useState(() => {
    try { return JSON.parse(localStorage.getItem('wf-default-float-rest-timer')) ?? true; } catch { return true; }
  });
  // Default OFF for new users — keeps the workout view minimal on first run.
  // Users who want goal-weight / goal-reps / set-type columns can opt in
  // here, and that choice persists for subsequent sessions via the same
  // localStorage key WorkoutSession.jsx reads.
  // Starting rest length for each new workout session (seconds, 15–180 in
  // 15s steps, default 1:30). In-session ±15s / dropdown changes don't write
  // back here. Shared key with WorkoutSession.jsx: `wf-default-rest-duration`.
  const [defaultRestDuration, setDefaultRestDuration] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem('wf-default-rest-duration'));
      if (Number.isInteger(s) && s >= 15 && s <= 180 && s % 15 === 0) return s;
    } catch {}
    return 90;
  });
  const [defaultShowGoalWeight, setDefaultShowGoalWeight] = useState(() => {
    try { return JSON.parse(localStorage.getItem('wf-default-show-goal-weight')) ?? false; } catch { return false; }
  });
  const [defaultShowGoalReps, setDefaultShowGoalReps] = useState(() => {
    try { return JSON.parse(localStorage.getItem('wf-default-show-goal-reps')) ?? false; } catch { return false; }
  });
  const [defaultShowSetType, setDefaultShowSetType] = useState(() => {
    try { return JSON.parse(localStorage.getItem('replab_show_set_type')) ?? false; } catch { return false; }
  });
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordChanged, setPasswordChanged] = useState(false);
  const [showPhotoMenu, setShowPhotoMenu] = useState(false);
  const photoMenuTrapRef = useFocusTrap(showPhotoMenu);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const fileInputRef = useRef(null);
  // Stats & Streak card moved to /test/brainstorm.
  // Body-part PRs feed the Personal Records ticker (between Member Info and the Alpha banner below).
  const [bodyPartPRs, setBodyPartPRs] = useState([]);

  useEffect(() => { window.scrollTo(0, 0); }, []);

  useEffect(() => {
    localStorage.setItem('wf-theme', theme);
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem('wf-bible-verses', bibleVersesOn ? 'on' : 'off');
  }, [bibleVersesOn]);

  useEffect(() => {
    const controller = new AbortController();
    loadPathOrSaved('/community/settings', { signal: controller.signal })
      .then((s) => { if (s && typeof s === 'object') setCommunitySharing(s); })
      .catch(() => {});
    loadPathOrSaved('/community/notifications', { signal: controller.signal })
      .then((s) => { if (typeof s?.likes === 'boolean') setLikePushesOn(s.likes); })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  async function toggleLikePushes() {
    if (likePushesSaving) return;
    const next = !likePushesOn;
    setLikePushesOn(next);
    setLikePushesSaving(true);
    setCommunitySharingError('');
    try {
      const updated = await api('/community/notifications', {
        method: 'PUT',
        body: JSON.stringify({ likes: next }),
      });
      if (typeof updated?.likes === 'boolean') setLikePushesOn(updated.likes);
    } catch (err) {
      setLikePushesOn(!next);
      setCommunitySharingError(offlineMessage(err, "Couldn't save your notification setting. Please try again."));
    } finally {
      setLikePushesSaving(false);
    }
  }

  async function saveCommunitySharing(category, enabled, removePast = false) {
    const previous = communitySharing;
    setCommunitySharing((s) => applyCommunityToggle(s, category, enabled));
    setCommunitySharingSaving(true);
    setCommunitySharingError('');
    try {
      const updated = await api('/community/settings', {
        method: 'PUT',
        body: JSON.stringify({ category, enabled, removePast }),
      });
      if (updated && typeof updated === 'object') setCommunitySharing(updated);
    } catch (err) {
      setCommunitySharing(previous);
      setCommunitySharingError(offlineMessage(err, "Couldn't save your sharing setting. Please try again."));
    } finally {
      setCommunitySharingSaving(false);
    }
  }

  // Turning on saves immediately; turning off first asks whether to remove
  // or keep what's already been shared (cancel leaves the toggle on).
  function handleCommunityToggle(category) {
    if (communitySharingSaving) return;
    if (communitySharing[category]) {
      setSharingOffPrompt(category);
    } else {
      saveCommunitySharing(category, true);
    }
  }

  function confirmSharingOff(removePast) {
    const category = sharingOffPrompt;
    setSharingOffPrompt(null);
    if (category) saveCommunitySharing(category, false, removePast);
  }

  // Persist workout-session defaults. WorkoutSession.jsx reads these same
  // keys at mount so each new session inherits the latest preference.
  useEffect(() => {
    localStorage.setItem('wf-default-fullscreen-mode', JSON.stringify(defaultFullScreenMode));
  }, [defaultFullScreenMode]);
  useEffect(() => {
    localStorage.setItem('wf-default-pin-workout-timer', JSON.stringify(defaultPinWorkoutTimer));
  }, [defaultPinWorkoutTimer]);
  useEffect(() => {
    localStorage.setItem('wf-default-pin-rest-timer', JSON.stringify(defaultPinRestTimer));
  }, [defaultPinRestTimer]);
  useEffect(() => {
    localStorage.setItem('wf-default-rest-duration', JSON.stringify(defaultRestDuration));
  }, [defaultRestDuration]);
  useEffect(() => {
    localStorage.setItem('wf-default-float-rest-timer', JSON.stringify(defaultFloatRestTimer));
  }, [defaultFloatRestTimer]);
  useEffect(() => {
    localStorage.setItem('wf-default-show-goal-weight', JSON.stringify(defaultShowGoalWeight));
  }, [defaultShowGoalWeight]);
  useEffect(() => {
    localStorage.setItem('wf-default-show-goal-reps', JSON.stringify(defaultShowGoalReps));
  }, [defaultShowGoalReps]);
  useEffect(() => {
    localStorage.setItem('replab_show_set_type', JSON.stringify(defaultShowSetType));
  }, [defaultShowSetType]);

  useEffect(() => {
    const controller = new AbortController();
    const opts = { signal: controller.signal };
    loadPathOrSaved('/metrics', opts)
      .then(setMetrics)
      .catch((err) => { if (err.name !== 'AbortError' && import.meta.env.DEV) console.error(err); });

    loadPathOrSaved('/sessions', opts)
      .then(setSessions)
      .catch((err) => { if (err.name !== 'AbortError' && import.meta.env.DEV) console.error(err); })
      .finally(() => setSessionsLoading(false));
    loadPathOrSaved('/pbs/by-body-part', opts)
      .then((data) => setBodyPartPRs(Array.isArray(data) ? data : []))
      .catch((err) => { if (err.name !== 'AbortError' && import.meta.env.DEV) console.error(err); });
    return () => controller.abort();
  }, []);

  function updateMetric(field, value) {
    setMetrics((prev) => ({ ...prev, [field]: value }));
  }

  async function handleSaveMetrics() {
    setSaving(true);
    try {
      const result = await api('/metrics', {
        method: 'PUT',
        body: JSON.stringify(metrics),
      });
      setMetrics(result);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      if (import.meta.env.DEV) console.error(err);
      showToast(offlineMessage(err, "Couldn't save. Please try again."), 'error');
    } finally {
      setSaving(false);
    }
  }

  // Logging out wipes this device's saved data, including workout changes
  // that haven't reached the server yet — warn first (migration decision log).
  async function handleLogout() {
    const pending = getPendingSaveCount();
    if (pending > 0) {
      const ok = await confirmDialog({
        title: 'Changes not synced yet',
        message: `You have ${pending === 1 ? '1 workout change' : `${pending} workout changes`} that haven't synced yet. If you log out now, ${pending === 1 ? 'it' : 'they'} will be lost.`,
        confirmLabel: 'Log out anyway',
        cancelLabel: 'Stay logged in',
        danger: true,
      });
      if (!ok) return;
    }
    logout();
    navigate('/login');
  }

  const [showDeleteAccount, setShowDeleteAccount] = useState(false);
  const deleteAccountTrapRef = useFocusTrap(showDeleteAccount);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  // Google/Apple-only accounts have no password, so deletion is confirmed by
  // a fresh provider sign-in instead (server checks it's linked to this
  // account). Holds the signInWithProvider result until the delete runs.
  const socialOnly = user?.hasPassword === false;
  const [deleteSocial, setDeleteSocial] = useState(null);
  const [confirmingSocial, setConfirmingSocial] = useState(null); // 'apple' | 'google' | null

  function closeDeleteAccount() {
    setShowDeleteAccount(false);
    if (deleteSocial) {
      signOutSocial();
      setDeleteSocial(null);
    }
  }

  async function confirmDeleteWith(provider) {
    setDeleteError('');
    setConfirmingSocial(provider);
    try {
      // keepSession: Firebase must stay signed in until the Apple token is
      // revoked in finishSocialAccountDeletion.
      const social = await signInWithProvider(provider, { keepSession: true });
      if (social) setDeleteSocial(social);
    } catch (err) {
      if (!isSocialCancel(err)) setDeleteError(`Couldn't confirm with ${provider === 'apple' ? 'Apple' : 'Google'}. Please try again.`);
    } finally {
      setConfirmingSocial(null);
    }
  }

  async function handleDeleteAccount() {
    if (deleteConfirmText !== 'DELETE') return;
    if (socialOnly && !deleteSocial) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await api('/auth/delete-account', {
        method: 'DELETE',
        body: JSON.stringify(socialOnly ? { idToken: deleteSocial.idToken } : { password: deletePassword }),
      });
      // Apple requires revoking Sign in with Apple tokens on account
      // deletion; this also clears the Firebase Auth record. Best-effort —
      // the RepLab account is already gone.
      if (deleteSocial) await finishSocialAccountDeletion(deleteSocial.appleRevokeToken);
      logout();
      navigate('/login');
    } catch (err) {
      setDeleteError(err.message || 'Failed to delete account');
    } finally {
      setDeleting(false);
    }
  }

  function resizeAndCropImage(file, maxSize = 256) {
    return new Promise((resolve, reject) => {
      const fail = () => reject(new Error('UNREADABLE_IMAGE'));
      const reader = new FileReader();
      reader.onerror = fail;
      reader.onload = (e) => {
        const img = new Image();
        img.onerror = fail;
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = maxSize;
          canvas.height = maxSize;
          const ctx = canvas.getContext('2d');
          const min = Math.min(img.width, img.height);
          const sx = (img.width - min) / 2;
          const sy = (img.height - min) / 2;
          ctx.drawImage(img, sx, sy, min, min, 0, 0, maxSize, maxSize);
          resolve(canvas.toDataURL('image/jpeg', 0.8));
        };
        img.src = e.target.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function handlePhotoUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setUploadingPhoto(true);
    setShowPhotoMenu(false);
    try {
      const photo = await resizeAndCropImage(file);
      const result = await api('/auth/profile-photo', {
        method: 'PUT',
        body: JSON.stringify({ photo }),
      });
      updateUser({ ...user, photoUrl: result.photoUrl });
    } catch (err) {
      if (import.meta.env.DEV) console.error('Failed to upload photo:', err);
      showToast(err?.message === 'UNREADABLE_IMAGE'
        ? "That photo couldn't be opened. Please choose a different one."
        : offlineMessage(err, "Couldn't update your photo. Please try again."), 'error');
    } finally {
      setUploadingPhoto(false);
    }
  }

  async function handleRemovePhoto() {
    setShowPhotoMenu(false);
    setUploadingPhoto(true);
    try {
      await api('/auth/profile-photo', { method: 'DELETE' });
      updateUser({ ...user, photoUrl: null });
    } catch (err) {
      if (import.meta.env.DEV) console.error('Failed to remove photo:', err);
      showToast(offlineMessage(err, "Couldn't remove your photo. Please try again."), 'error');
    } finally {
      setUploadingPhoto(false);
    }
  }

  return (
    <div className="profile-transparent">
      <h1 className="sr-only">RepLab Profile</h1>
      <StickyHeader title="PROFILE" titleStyle={{ fontSize: '26.4px' }} />

      <div className="px-4 pb-24">
        {/* Member Info — Nike style */}
        <div
          className="relative overflow-hidden mb-4 fade-slide-up"
          style={{
            background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
            borderRadius: '2px',
            boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
          }}
        >
          {/* Red accent line */}
          <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25), transparent)' }} />
          {/* Ambient spotlight */}
          <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />

          <div className="relative p-6">
            {/* Avatar */}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handlePhotoUpload}
            />
            <div className="flex items-center gap-4 mb-6">
              <button
                onClick={() => setShowPhotoMenu(true)}
                aria-label="Change profile photo"
                className="relative w-16 h-16 rounded-full overflow-hidden shrink-0 active:scale-95 transition-transform"
              >
                {user?.photoUrl ? (
                  <img src={user.photoUrl} alt="Profile" className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full bg-wf-red/20 flex items-center justify-center">
                    <span className="text-2xl font-bold text-wf-red">
                      {(user?.firstName || user?.email || user?.phone || 'W')[0].toUpperCase()}
                    </span>
                  </div>
                )}
                {uploadingPhoto ? (
                  <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
                    <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  </div>
                ) : (
                  <div className="absolute inset-0 bg-black/0 hover:bg-black/20 transition-colors flex items-center justify-end pb-0.5 pr-0.5">
                    <div className="w-5 h-5 rounded-full bg-wf-red flex items-center justify-center">
                      <svg className="w-3 h-3 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6.827 6.175A2.31 2.31 0 015.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 00-1.134-.175 2.31 2.31 0 01-1.64-1.055l-.822-1.316a2.192 2.192 0 00-1.736-1.039 48.774 48.774 0 00-5.232 0 2.192 2.192 0 00-1.736 1.039l-.821 1.316z" />
                        <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 12.75a4.5 4.5 0 11-9 0 4.5 4.5 0 019 0z" />
                      </svg>
                    </div>
                  </div>
                )}
              </button>
              <div className="min-w-0">
                <p className="text-[10px] uppercase font-light mb-1" style={{ color: 'rgba(239,68,68,0.8)', letterSpacing: '0.3em' }}>
                  RepLab MEMBER
                </p>
                <h2 className="text-[22px] font-black text-white tracking-tight leading-[0.95] truncate">
                  {user?.firstName && user?.lastName ? `${user.firstName} ${user.lastName}` : (user?.email || user?.phone || 'User')}
                </h2>
                {user?.firstName && (
                  <p className="text-[12px] text-white/35 font-light mt-1 truncate">{user?.email || user?.phone}</p>
                )}
              </div>
            </div>

            {/* Info */}
            <div className="border-t border-white/10 pt-4 space-y-3">
              {user?.username && (
                <div className="flex justify-between items-center gap-3">
                  <span className="text-[10px] uppercase font-semibold text-white/30" style={{ letterSpacing: '0.25em' }}>Username</span>
                  <span className="text-white text-[13px] font-medium truncate">{user.username}</span>
                </div>
              )}
              {user?.email && (
                <div className="flex justify-between items-center gap-3">
                  <span className="text-[10px] uppercase font-semibold text-white/30" style={{ letterSpacing: '0.25em' }}>Email</span>
                  <span className="text-white text-[13px] font-medium truncate">{user.email}</span>
                </div>
              )}
              {user?.phone && (
                <div className="flex justify-between items-center gap-3">
                  <span className="text-[10px] uppercase font-semibold text-white/30" style={{ letterSpacing: '0.25em' }}>Phone</span>
                  <span className="text-white text-[13px] font-medium truncate">{formatPhoneDisplay(user.phone)}</span>
                </div>
              )}
              <div className="flex justify-between items-center gap-3">
                <span className="text-[10px] uppercase font-semibold text-white/30" style={{ letterSpacing: '0.25em' }}>Account ID</span>
                <span className="text-white/50 text-[13px] font-medium tabular-nums">{user?.accountId ?? user?.id}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Trainers only (users.role): My Clients — their clients and every workout they log. */}
        <MyClientsCard />

        {/* Personal Records ticker — moved here from Workouts page (was above the Tutorial card). */}
        {(() => {
          const items = bodyPartPRs.map((pr) => ({
            muscle: (pr.muscle_group || 'PR').toUpperCase(),
            exercise: pr.exercise_name,
            weight: Number(pr.best_weight),
            reps: pr.best_reps,
          }));
          const hasPRs = items.length > 0;
          return (
            <div
              className="fade-slide-up mb-4"
              style={{
                position: 'relative',
                overflow: 'hidden',
                borderRadius: '2px',
                background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
              }}
            >
              <div style={{ padding: '16px', overflow: 'hidden' }}>
                <p
                  className="text-[10px] uppercase font-light mb-2"
                  style={{ color: 'rgba(255,255,255,0.25)', letterSpacing: '0.25em' }}
                >
                  Personal Records
                </p>
                <div style={{ borderBottom: '1px dotted rgba(255,255,255,0.15)', marginBottom: '12px' }} />
                {hasPRs ? (
                  <PRTicker items={items} />
                ) : (
                  <p
                    style={{ color: 'rgba(255,255,255,0.5)', fontSize: '12px', fontWeight: 300, lineHeight: 1.5 }}
                  >
                    You haven't set any PRs yet. Start your first workout to set some PRs!!
                  </p>
                )}
              </div>
            </div>
          );
        })()}

        {/* Stats & Streak card moved to /test/brainstorm. */}

        {/* App Settings — Nike style */}
        <div
          className="relative overflow-hidden mb-4 fade-slide-up"
          style={{
            background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
            borderRadius: '2px',
            boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
          }}
        >
          <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #9ca3af, rgba(156,163,175,0.25), transparent)' }} />
          <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(156,163,175,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />
          <div className="relative p-6">
            <p className="text-[10px] uppercase font-light mb-1" style={{ color: 'rgba(156,163,175,0.85)', letterSpacing: '0.3em' }}>App Settings</p>
            <h3 className="text-[22px] font-black text-white tracking-tight mb-4" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>PREFERENCES</h3>
            <div className="space-y-4">
              {/* Help & FAQ — opens the shared offline Help chat. */}
              <button
                type="button"
                onClick={() => openHelp('profile')}
                className="w-full flex items-center justify-between gap-px text-left active:opacity-70 transition-opacity"
              >
                <span className="flex items-center gap-px flex-1 min-w-0">
                  <svg className="w-4 h-4 text-wf-gray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9.879 7.519c1.171-1.025 3.071-1.025 4.242 0 1.172 1.025 1.172 2.687 0 3.712-.203.179-.43.326-.67.442-.745.361-1.45.999-1.45 1.827v.75M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9 5.25h.008v.008H12v-.008z" />
                  </svg>
                  <span className="text-white/70 text-sm font-medium">Help &amp; FAQ</span>
                </span>
                <svg className="w-4 h-4 text-wf-gray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                </svg>
              </button>

              {/* Workout-session defaults — set the initial state of timers
                  and goal columns when a session opens. The user can still
                  flip each one inside the session via the lock icons / gear. */}
              <div className="pt-3 border-t border-white/10 -mx-6 px-6 space-y-4">
                <p className="text-[10px] uppercase font-bold" style={{ color: 'rgba(255,255,255,0.4)', letterSpacing: '0.2em' }}>
                  Workout Session Defaults
                </p>

                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-px">
                    <div className="flex items-center gap-px flex-1 min-w-0">
                      {/* Viewfinder / corner-brackets icon — matches the
                          ⛶ control on each exercise card header that
                          enters full-screen mode. */}
                      <svg className="w-4 h-4 text-wf-gray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4 8V5a1 1 0 011-1h3M20 8V5a1 1 0 00-1-1h-3M4 16v3a1 1 0 001 1h3M20 16v3a1 1 0 01-1 1h-3" />
                      </svg>
                      <span className="text-white/70 text-sm font-medium">Full-Screen Mode</span>
                    </div>
                    <button
                      onClick={() => setDefaultFullScreenMode(!defaultFullScreenMode)}
                      aria-label={defaultFullScreenMode ? 'Default off full-screen mode' : 'Default on full-screen mode'}
                      className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${defaultFullScreenMode ? 'bg-wf-red' : 'bg-white/15'}`}
                    >
                      <div className={`absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-transform ${defaultFullScreenMode ? 'translate-x-5' : 'translate-x-0.5'}`} />
                    </button>
                  </div>
                  <p className="text-[11px] text-white/40 leading-snug pl-[1px]">
                    Default to full-screen for each exercise when starting a workout. You can still toggle this per-session from the settings gear.
                  </p>
                </div>

                <div className="flex items-center justify-between gap-px">
                  <div className="flex items-center gap-px flex-1 min-w-0">
                    <svg className="w-4 h-4 text-wf-gray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <span className="text-white/70 text-sm font-medium">Workout Timer Locked</span>
                  </div>
                  <button
                    onClick={() => setDefaultPinWorkoutTimer(!defaultPinWorkoutTimer)}
                    aria-label={defaultPinWorkoutTimer ? 'Default to unlocked workout timer' : 'Default to locked workout timer'}
                    className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${defaultPinWorkoutTimer ? 'bg-wf-red' : 'bg-white/15'}`}
                  >
                    <div className={`absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-transform ${defaultPinWorkoutTimer ? 'translate-x-5' : 'translate-x-0.5'}`} />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-px">
                  <div className="flex items-center gap-px flex-1 min-w-0">
                    <svg className="w-4 h-4 text-wf-gray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <span className="text-white/70 text-sm font-medium">Default Rest Time</span>
                  </div>
                  {/* Same look as the rest-duration dropdown in the workout
                      session's rest timer — 15s to 3:00 in 15s steps. */}
                  <select
                    value={defaultRestDuration}
                    onChange={(e) => setDefaultRestDuration(Number(e.target.value))}
                    aria-label="Default rest time"
                    className="active:scale-[0.95] transition-all shrink-0"
                    style={{
                      padding: '4px 22px 4px 10px', borderRadius: '2px',
                      fontSize: '10px', fontWeight: 700, letterSpacing: '0.15em',
                      textTransform: 'uppercase',
                      border: '1px solid rgba(239,68,68,0.4)',
                      background: 'rgba(239,68,68,0.12)',
                      color: 'rgba(239,68,68,0.9)',
                      cursor: 'pointer',
                      outline: 'none',
                      appearance: 'none',
                      WebkitAppearance: 'none',
                      MozAppearance: 'none',
                      backgroundImage: 'linear-gradient(45deg, transparent 50%, rgba(239,68,68,0.9) 50%), linear-gradient(135deg, rgba(239,68,68,0.9) 50%, transparent 50%)',
                      backgroundPosition: 'calc(100% - 10px) 50%, calc(100% - 6px) 50%',
                      backgroundSize: '4px 4px, 4px 4px',
                      backgroundRepeat: 'no-repeat',
                    }}
                  >
                    {[15, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165, 180].map((s) => (
                      <option key={s} value={s} className="bg-wf-gray-900">
                        {s >= 60 ? `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}` : `${s}s`}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center justify-between gap-px">
                  <div className="flex items-center gap-px flex-1 min-w-0">
                    <svg className="w-4 h-4 text-wf-gray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z M12 7v5l3 3" />
                    </svg>
                    <span className="text-white/70 text-sm font-medium">Rest Timer Locked</span>
                  </div>
                  <button
                    onClick={() => setDefaultPinRestTimer(!defaultPinRestTimer)}
                    aria-label={defaultPinRestTimer ? 'Default to unlocked rest timer' : 'Default to locked rest timer'}
                    className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${defaultPinRestTimer ? 'bg-wf-red' : 'bg-white/15'}`}
                  >
                    <div className={`absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-transform ${defaultPinRestTimer ? 'translate-x-5' : 'translate-x-0.5'}`} />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-px">
                  <div className="flex items-center gap-px flex-1 min-w-0">
                    <svg className="w-4 h-4 text-wf-gray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M13 5H1v14h18v-6M15 3h6m0 0v6m0-6L10 14" />
                    </svg>
                    <span className="text-white/70 text-sm font-medium">Rest Timer Popped Out</span>
                  </div>
                  <button
                    onClick={() => setDefaultFloatRestTimer(!defaultFloatRestTimer)}
                    aria-label={defaultFloatRestTimer ? 'Default to docked rest timer' : 'Default to popped-out rest timer'}
                    className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${defaultFloatRestTimer ? 'bg-wf-red' : 'bg-white/15'}`}
                  >
                    <div className={`absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-transform ${defaultFloatRestTimer ? 'translate-x-5' : 'translate-x-0.5'}`} />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-px">
                  <div className="flex items-center gap-px flex-1 min-w-0">
                    <svg className="w-4 h-4 text-wf-gray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M3 8a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V8z M7 12h2m6 0h2" />
                    </svg>
                    <span className="text-white/70 text-sm font-medium">Show Goal Weight</span>
                  </div>
                  <button
                    onClick={() => setDefaultShowGoalWeight(!defaultShowGoalWeight)}
                    aria-label={defaultShowGoalWeight ? 'Hide goal weight by default' : 'Show goal weight by default'}
                    className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${defaultShowGoalWeight ? 'bg-wf-red' : 'bg-white/15'}`}
                  >
                    <div className={`absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-transform ${defaultShowGoalWeight ? 'translate-x-5' : 'translate-x-0.5'}`} />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-px">
                  <div className="flex items-center gap-px flex-1 min-w-0">
                    <svg className="w-4 h-4 text-wf-gray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M3 12h.01M7 12h.01M11 12h.01M15 12h.01M19 12h.01" />
                    </svg>
                    <span className="text-white/70 text-sm font-medium">Show Goal Reps</span>
                  </div>
                  <button
                    onClick={() => setDefaultShowGoalReps(!defaultShowGoalReps)}
                    aria-label={defaultShowGoalReps ? 'Hide goal reps by default' : 'Show goal reps by default'}
                    className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${defaultShowGoalReps ? 'bg-wf-red' : 'bg-white/15'}`}
                  >
                    <div className={`absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-transform ${defaultShowGoalReps ? 'translate-x-5' : 'translate-x-0.5'}`} />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-px">
                  <div className="flex items-center gap-px flex-1 min-w-0">
                    <svg className="w-4 h-4 text-wf-gray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M7 7h10M7 12h10M7 17h6" />
                    </svg>
                    <span className="text-white/70 text-sm font-medium">Show Set Type</span>
                  </div>
                  <button
                    onClick={() => setDefaultShowSetType(!defaultShowSetType)}
                    aria-label={defaultShowSetType ? 'Hide set type by default' : 'Show set type by default'}
                    className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${defaultShowSetType ? 'bg-wf-red' : 'bg-white/15'}`}
                  >
                    <div className={`absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-transform ${defaultShowSetType ? 'translate-x-5' : 'translate-x-0.5'}`} />
                  </button>
                </div>
              </div>

              {/* RepLab Community — what this user shares to the Community
                  feed. Saved server-side so it applies on every device.
                  Master off switches every category off; master on switches
                  them all back on. A category can be turned on by itself
                  (which turns the master back on). */}
              {communityUnlocked && (
              <div className="pt-3 border-t border-white/10 -mx-6 px-6 space-y-4">
                <p className="text-[10px] uppercase font-bold" style={{ color: 'rgba(255,255,255,0.4)', letterSpacing: '0.2em' }}>
                  RepLab Community
                </p>

                <div className="flex items-center justify-between gap-px">
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    <svg className="w-4 h-4 text-wf-gray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z" />
                    </svg>
                    <span className="text-white/70 text-sm font-medium">Share to RepLab Community</span>
                  </div>
                  <button
                    onClick={() => handleCommunityToggle('all')}
                    disabled={communitySharingSaving}
                    aria-label={communitySharing.all ? 'Stop sharing to RepLab Community' : 'Share to RepLab Community'}
                    className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${communitySharing.all ? 'bg-wf-red' : 'bg-white/15'}`}
                  >
                    <div className={`absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-transform ${communitySharing.all ? 'translate-x-5' : 'translate-x-0.5'}`} />
                  </button>
                </div>

                <div className="pl-6 space-y-4">
                  {COMMUNITY_SHARE_CATEGORIES.map(({ key, label, helper }) => {
                    const on = communitySharing[key] !== false;
                    const disabled = communitySharingSaving;
                    return (
                      <div key={key} className="flex flex-col gap-1">
                        <div className="flex items-center justify-between gap-px">
                          <span className="text-white/70 text-sm font-medium flex-1 min-w-0">{label}</span>
                          <button
                            onClick={() => handleCommunityToggle(key)}
                            disabled={disabled}
                            aria-label={on ? `Stop sharing ${label.toLowerCase()}` : `Share ${label.toLowerCase()}`}
                            className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${on ? 'bg-wf-red' : 'bg-white/15'}`}
                          >
                            <div className={`absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-transform ${on ? 'translate-x-5' : 'translate-x-0.5'}`} />
                          </button>
                        </div>
                        {helper && (
                          <p className="text-[11px] text-white/40 leading-snug pl-[1px]">{helper}</p>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Push when someone likes your activity. Independent of the
                    sharing toggles above (it only matters while something
                    of yours is shared). */}
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-px">
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <svg className="w-4 h-4 text-wf-gray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M14.857 17.082a23.848 23.848 0 005.454-1.31A8.967 8.967 0 0118 9.75v-.7V9A6 6 0 006 9v.75a8.967 8.967 0 01-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 01-5.714 0m5.714 0a3 3 0 11-5.714 0" />
                      </svg>
                      <span className="text-white/70 text-sm font-medium">Applause on my activity</span>
                    </div>
                    <button
                      onClick={toggleLikePushes}
                      disabled={likePushesSaving}
                      aria-label={likePushesOn ? 'Turn off applause notifications' : 'Turn on applause notifications'}
                      className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${likePushesOn ? 'bg-wf-red' : 'bg-white/15'}`}
                    >
                      <div className={`absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-transform ${likePushesOn ? 'translate-x-5' : 'translate-x-0.5'}`} />
                    </button>
                  </div>
                  <p className="text-[11px] text-white/40 leading-snug pl-[1px]">Push notification when someone applauds your activity</p>
                </div>

                <BlockedPeople />

                {communitySharingError && (
                  <p className="text-[11px] text-red-400 leading-snug">{communitySharingError}</p>
                )}
              </div>
              )}

              {/* Other settings — non-session preferences (Bible verses,
                  future misc toggles). Same wrapper pattern as Workout
                  Session Defaults so the divider extends to the card edges. */}
              <div className="pt-3 border-t border-white/10 -mx-6 px-6 space-y-4">
                <p className="text-[10px] uppercase font-bold" style={{ color: 'rgba(255,255,255,0.4)', letterSpacing: '0.2em' }}>
                  Other Settings
                </p>

                <div className="flex items-center justify-between gap-px">
                  <div className="flex items-center gap-px flex-1 min-w-0">
                    <svg className="w-4 h-4 text-wf-gray-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
                    </svg>
                    <span className="text-white/70 text-sm font-medium">Bible Verses</span>
                  </div>
                  <button
                    onClick={() => setBibleVersesOn(!bibleVersesOn)}
                    aria-label={bibleVersesOn ? 'Turn off Bible verses' : 'Turn on Bible verses'}
                    className={`relative w-12 h-7 rounded-full transition-colors shrink-0 ${bibleVersesOn ? 'bg-wf-red' : 'bg-white/15'}`}
                  >
                    <div className={`absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-transform ${bibleVersesOn ? 'translate-x-5' : 'translate-x-0.5'}`} />
                  </button>
                </div>

              </div>

            </div>
          </div>
        </div>

        {/* Workout History — Nike style */}
        <div
          className="relative overflow-hidden mb-4 fade-slide-up"
          style={{
            background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
            borderRadius: '2px',
            boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
            animationDelay: '180ms',
          }}
        >
          <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #f97316, rgba(249,115,22,0.25), transparent)' }} />
          <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(249,115,22,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />
          <div className="relative p-6">
            <p className="text-[10px] uppercase font-light mb-1" style={{ color: 'rgba(249,115,22,0.85)', letterSpacing: '0.3em' }}>Sessions</p>
            <h3 className="text-[22px] font-black text-white tracking-tight mb-4" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>WORKOUT HISTORY</h3>

            {sessionsLoading ? (
              <div className="space-y-2 pt-3 border-t border-white/10">
                {[...Array(3)].map((_, i) => (
                  <div key={i} className="glass-skeleton rounded-sm h-16" />
                ))}
              </div>
            ) : sessions.length === 0 ? (
              <p className="text-white/40 text-sm text-center py-4 pt-3 border-t border-white/10">No workouts logged yet</p>
            ) : (
              <div className="pt-3 border-t border-white/10">
                {/* Scrollable list — sized to show ~4.5 workouts so the next row peeks as a scroll hint */}
                <div className="space-y-2 overflow-y-auto pr-1" style={{ maxHeight: '260px' }}>
                  {sessions.slice(0, 10).map((session) => {
                    const color = getWorkoutColor(session.templateName);
                    return (
                      <button
                        key={session.id}
                        onClick={() => navigate(`/summary/${session.id}`)}
                        className={`w-full text-left p-3 active:scale-[0.98] transition-transform border-l-[3px] ${color.border}`}
                        style={{
                          borderRadius: '2px',
                          background: 'rgba(255,255,255,0.04)',
                        }}
                      >
                        <div className="flex items-center justify-between">
                          <div>
                            <div className="flex items-center gap-2">
                              <div className={`w-2 h-2 rounded-full ${color.dot}`} />
                              <h4 className="text-sm font-semibold text-white">{session.templateName}</h4>
                            </div>
                            <p className="text-white/40 text-xs mt-0.5 ml-4">
                              {format(parseISO(session.date), 'EEEE, MMM d, yyyy')}
                            </p>
                          </div>
                          <svg className="w-4 h-4 text-white/40" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                          </svg>
                        </div>
                      </button>
                    );
                  })}
                </div>
                {sessions.length > 10 && (
                  <button
                    onClick={() => navigate('/history')}
                    className="w-full text-center text-[10px] font-bold uppercase py-3 mt-2 active:opacity-70"
                    style={{ color: 'rgba(249,115,22,0.9)', letterSpacing: '0.3em' }}
                  >
                    View all {sessions.length} sessions
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Body Metrics — Nike style */}
        <div
          className="relative overflow-hidden mb-4 fade-slide-up"
          style={{
            background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
            borderRadius: '2px',
            boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
            animationDelay: '60ms',
          }}
        >
          <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #22c55e, rgba(34,197,94,0.25), transparent)' }} />
          <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(34,197,94,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />
          <div className="relative p-6">
            <p className="text-[10px] uppercase font-light mb-1" style={{ color: 'rgba(34,197,94,0.85)', letterSpacing: '0.3em' }}>Your Body</p>
            <h3 className="text-[22px] font-black text-white tracking-tight mb-4" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>BODY METRICS</h3>
            <div className="space-y-3 pt-3 border-t border-white/10">
              <HeightInput label="Height" value={metrics.height} onChange={(v) => updateMetric('height', v)} />
              <MetricInput label="Weight" value={metrics.weight} unit="lbs" onChange={(v) => updateMetric('weight', v)} />
              <MetricInput label="Body Fat" value={metrics.bodyFat} unit="%" onChange={(v) => updateMetric('bodyFat', v)} />
            </div>
          </div>
        </div>

        {/* Performance Metrics — Nike style */}
        <div
          className="relative overflow-hidden mb-4 fade-slide-up"
          style={{
            background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
            borderRadius: '2px',
            boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
            animationDelay: '120ms',
          }}
        >
          <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25), transparent)' }} />
          <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />
          <div className="relative p-6">
            <p className="text-[10px] uppercase font-light mb-1" style={{ color: 'rgba(239,68,68,0.85)', letterSpacing: '0.3em' }}>1 Rep Max</p>
            <h3 className="text-[22px] font-black text-white tracking-tight mb-4" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>PERFORMANCE</h3>
            <div className="space-y-3 pt-3 border-t border-white/10">
              <MetricInput label="Bench Press" value={metrics.maxBench} unit="lbs" onChange={(v) => updateMetric('maxBench', v)} />
              <MetricInput label="Squat" value={metrics.maxSquat} unit="lbs" onChange={(v) => updateMetric('maxSquat', v)} />
              <MetricInput label="Deadlift" value={metrics.maxDeadlift} unit="lbs" onChange={(v) => updateMetric('maxDeadlift', v)} />
            </div>
          </div>
        </div>

        {/* Save Metrics Button — matches Send Feedback style */}
        <button
          onClick={handleSaveMetrics}
          disabled={saving}
          className="w-full active:scale-[0.97] transition-all text-white text-[11px] font-bold uppercase py-3.5 mb-4 fade-slide-up disabled:opacity-50 whitespace-nowrap"
          style={{
            animationDelay: '180ms',
            letterSpacing: '0.15em',
            borderRadius: '2px',
            background: saved
              ? 'linear-gradient(135deg, rgba(34,197,94,0.9) 0%, rgba(22,163,74,0.9) 100%)'
              : 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
            boxShadow: saved
              ? '0 4px 14px rgba(34,197,94,0.35), inset 0 1px 0 rgba(255,255,255,0.15)'
              : '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
          }}
        >
          {saving ? 'Saving...' : saved ? 'Saved!' : 'Save Metrics'}
        </button>

        {/* Language Preference — placeholder dropdown; persists choice to
            localStorage so the landing-page EN|ES pill (also unwired) and this
            control share state once i18n is implemented. */}
        <div className="glass-card rounded-xl p-6 mb-4 fade-slide-up" style={{ animationDelay: '275ms' }}>
          <h3 className="text-base font-semibold text-white mb-3">Language Preference</h3>
          <select
            id="profile-language-pref"
            aria-label="Language preference"
            value={languagePref}
            onChange={(e) => {
              setLanguagePref(e.target.value);
              try { localStorage.setItem('replab_locale', e.target.value); } catch (_) {}
            }}
            className="w-full bg-transparent text-white text-sm border border-white/10 rounded-lg px-3 py-2.5 focus:outline-none focus:border-white/30"
          >
            <option value="en" className="bg-wf-gray-900">English</option>
            <option value="es" className="bg-wf-gray-900">Spanish (Español)</option>
          </select>
        </div>

        {/* App Info */}
        <div className="glass-card rounded-xl p-6 mb-4 fade-slide-up" style={{ animationDelay: '300ms' }}>
          <h3 className="text-base font-semibold text-white mb-3">About</h3>
          <div className="space-y-3">
            <div className="flex justify-between items-center">
              <span className="text-wf-gray-400 text-sm">App</span>
              <span className="text-white text-sm">RepLab</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-wf-gray-400 text-sm">Version</span>
              <span className="text-wf-gray-500 text-sm">{APP_VERSION}</span>
            </div>
            {user?.email && ['willmartinmail@gmail.com', 'abilenerentals@gmail.com'].includes(user.email.toLowerCase()) && (
              <>
                <button
                  onClick={() => setShowSplash(true)}
                  className="w-full mt-2 glass-card text-wf-gray-400 text-sm font-medium py-2.5 rounded-xl transition-all active:scale-[0.98] hover:text-white"
                >
                  Load Screen
                </button>
                <button
                  onClick={() => navigate('/test')}
                  className="w-full mt-2 glass-card text-wf-gray-400 text-sm font-medium py-2.5 rounded-xl transition-all active:scale-[0.98] hover:text-white"
                >
                  Test
                </button>
              </>
            )}
          </div>
        </div>

        {/* Change Password — Nike style */}
        <div
          className="relative overflow-hidden mb-4 fade-slide-up"
          style={{
            background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
            borderRadius: '2px',
            boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
          }}
        >
          <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #9ca3af, rgba(156,163,175,0.25), transparent)' }} />
          <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(156,163,175,0.06) 0%, transparent 60%)', filter: 'blur(40px)' }} />
          <div className="relative p-6">
            <button
              onClick={() => { setShowChangePassword(!showChangePassword); setPasswordError(''); setPasswordChanged(false); setCurrentPassword(''); setNewPassword(''); setConfirmNewPassword(''); }}
              className="flex items-center justify-between w-full text-left"
            >
              <div>
                <h3 className="text-[22px] font-black tracking-tight" style={{ fontFamily: 'system-ui', lineHeight: '0.95', color: '#e5e7eb' }}>SECURITY</h3>
                <p className="text-[10px] uppercase font-light mt-1" style={{ letterSpacing: '0.3em', color: 'rgba(239,68,68,0.9)' }}>{socialOnly ? 'Set a Password' : 'Change Password'}</p>
              </div>
              <svg className={`w-5 h-5 text-white/40 transition-transform shrink-0 ml-3 ${showChangePassword ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
              </svg>
            </button>

            {showChangePassword && (
              <div className="mt-4 pt-4 border-t border-white/10 space-y-3">
                {passwordError && (
                  <div role="alert" className="px-4 py-3 text-red-300 text-sm" style={{ background: 'rgba(127,29,29,0.3)', border: '1px solid rgba(153,27,27,0.6)', borderRadius: '2px' }}>
                    {passwordError}
                  </div>
                )}
                {passwordChanged && (
                  <div className="px-4 py-3 text-green-300 text-sm" style={{ background: 'rgba(20,83,45,0.3)', border: '1px solid rgba(22,101,52,0.6)', borderRadius: '2px' }}>
                    {passwordChanged === 'set'
                      ? 'Password set! You can now sign in with your email and password or with Google/Apple.'
                      : 'Password changed successfully!'}
                  </div>
                )}
                {/* Google/Apple-only accounts have no password yet: they set
                    one here without a current password (they're signed in). */}
                {socialOnly && (
                  <p className="text-sm text-white/50" style={{ lineHeight: 1.5 }}>
                    You sign in with Google or Apple. Add a password to also sign in with your email.
                    8+ characters, including one uppercase letter and one number.
                  </p>
                )}
                {!socialOnly && <div>
                  <label htmlFor="profile-current-password" className="text-[10px] text-white/40 uppercase mb-1.5 block font-semibold" style={{ letterSpacing: '0.25em' }}>Current Password</label>
                  <PasswordInput
                    id="profile-current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Enter current password"
                    autoComplete="current-password"
                    className="w-full px-4 py-3 text-white text-sm placeholder:text-white/25 focus:outline-none transition-all"
                    style={{
                      background: 'rgba(0,0,0,0.3)',
                      border: '1px solid rgba(255,255,255,0.08)',
                      borderRadius: '2px',
                    }}
                  />
                </div>}
                <div>
                  <label htmlFor="profile-new-password" className="text-[10px] text-white/40 uppercase mb-1.5 block font-semibold" style={{ letterSpacing: '0.25em' }}>New Password</label>
                  <PasswordInput
                    id="profile-new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Enter new password"
                    autoComplete="new-password"
                    className="w-full px-4 py-3 text-white text-sm placeholder:text-white/25 focus:outline-none transition-all"
                    style={{
                      background: 'rgba(0,0,0,0.3)',
                      border: '1px solid rgba(255,255,255,0.08)',
                      borderRadius: '2px',
                    }}
                  />
                </div>
                <div>
                  <label htmlFor="profile-confirm-new-password" className="text-[10px] text-white/40 uppercase mb-1.5 block font-semibold" style={{ letterSpacing: '0.25em' }}>Confirm New Password</label>
                  <PasswordInput
                    id="profile-confirm-new-password"
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    placeholder="Confirm new password"
                    autoComplete="new-password"
                    className="w-full px-4 py-3 text-white text-sm placeholder:text-white/25 focus:outline-none transition-all"
                    style={{
                      background: 'rgba(0,0,0,0.3)',
                      border: '1px solid rgba(255,255,255,0.08)',
                      borderRadius: '2px',
                    }}
                  />
                </div>
                <button
                  onClick={async () => {
                    setPasswordError('');
                    setPasswordChanged(false);
                    const pe = [];
                    if (newPassword.length < 8) pe.push('at least 8 characters');
                    if (!/[A-Z]/.test(newPassword)) pe.push('at least 1 uppercase letter');
                    if (!/[0-9]/.test(newPassword)) pe.push('at least 1 number');
                    if (/\s/.test(newPassword)) pe.push('no spaces');
                    if (pe.length > 0) {
                      setPasswordError('Password must have: ' + pe.join(', '));
                      return;
                    }
                    if (newPassword !== confirmNewPassword) {
                      setPasswordError('New passwords do not match');
                      return;
                    }
                    setPasswordSaving(true);
                    try {
                      if (socialOnly) {
                        // Applies the fresh token pair and the updated user
                        // (hasPassword: true), so this card flips to Change
                        // Password.
                        await setAccountPassword(newPassword);
                        setPasswordChanged('set');
                        setNewPassword('');
                        setConfirmNewPassword('');
                        return;
                      }
                      const resp = await api('/auth/change-password', {
                        method: 'POST',
                        body: JSON.stringify({ currentPassword, newPassword }),
                      });
                      // Server bumps tokenVersion on password change, invalidating
                      // every existing access + refresh JWT. The response includes
                      // a fresh pair so THIS session stays signed in while other
                      // sessions are kicked out on their next request.
                      if (resp) setAuthTokens(resp);
                      setPasswordChanged(true);
                      setCurrentPassword('');
                      setNewPassword('');
                      setConfirmNewPassword('');
                    } catch (err) {
                      setPasswordError(err.message);
                    } finally {
                      setPasswordSaving(false);
                    }
                  }}
                  disabled={passwordSaving || (!socialOnly && !currentPassword) || !newPassword || !confirmNewPassword}
                  className="w-full active:scale-[0.97] transition-all text-white text-[11px] font-bold uppercase py-3.5 disabled:opacity-50 whitespace-nowrap"
                  style={{
                    letterSpacing: '0.15em',
                    borderRadius: '2px',
                    background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
                    boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
                  }}
                >
                  {passwordSaving ? 'Saving...' : (socialOnly ? 'Set Password' : 'Change Password')}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Logout — matches Send Feedback button */}
        <button
          onClick={handleLogout}
          className="w-full active:scale-[0.97] transition-all text-white text-[11px] font-bold uppercase py-3.5 mb-4 fade-slide-up whitespace-nowrap"
          style={{
            animationDelay: '360ms',
            letterSpacing: '0.15em',
            borderRadius: '2px',
            background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
            boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
          }}
        >
          Sign Out
        </button>

        {/* Export Data & Delete Account */}
        <div className="flex justify-center gap-4 mb-4 fade-slide-up" style={{ animationDelay: '400ms' }}>
          <button
            onClick={async () => {
              try {
                // Use getApiToken() so we pick up the in-memory token after a
                // mid-session refresh (localStorage may be a tick behind).
                const token = getApiToken();
                const res = await fetch('/auth/export-data', { headers: { Authorization: `Bearer ${token}` } });
                const blob = await res.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `replab-data-${new Date().toISOString().slice(0, 10)}.json`;
                a.click();
                URL.revokeObjectURL(url);
              } catch { /* silently fail */ }
            }}
            className="text-sm text-wf-gray-500 hover:text-wf-gray-300 transition-colors"
          >
            Export My Data
          </button>
          <span className="text-wf-gray-700">|</span>
          <button
            onClick={() => { setShowDeleteAccount(true); setDeletePassword(''); setDeleteConfirmText(''); setDeleteError(''); setDeleteSocial(null); }}
            className="text-sm text-wf-gray-500 hover:text-red-400 transition-colors"
          >
            Delete Account
          </button>
        </div>

        {/* Legal links */}
        <div className="flex justify-center gap-4 mb-6 fade-slide-up" style={{ animationDelay: '440ms' }}>
          <Link to="/terms" className="text-xs text-wf-gray-500 hover:text-wf-gray-300 transition-colors">Terms of Service</Link>
          <span className="text-wf-gray-700">|</span>
          <Link to="/privacy" className="text-xs text-wf-gray-500 hover:text-wf-gray-300 transition-colors">Privacy Policy</Link>
        </div>
      </div>

      {showSplash && (
        <div onClick={() => setShowSplash(false)} className="cursor-pointer">
          <SplashScreen onDone={() => {}} persistent />
        </div>
      )}

      {/* Photo Menu Modal */}
      {showPhotoMenu && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center px-4"
          onClick={() => setShowPhotoMenu(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="profile-photo-menu-title"
        >
          <div className="absolute inset-0 bg-black/70" />
          <div
            ref={photoMenuTrapRef}
            className="relative w-full max-w-xs bg-wf-gray-900 border border-white/10 rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="profile-photo-menu-title" className="sr-only">Profile Photo Options</h3>
            {user?.photoUrl ? (
              <>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full px-5 py-4 text-left text-sm font-semibold text-white active:bg-white/5 transition-colors flex items-center gap-3"
                >
                  <svg className="w-5 h-5 text-wf-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6.827 6.175A2.31 2.31 0 015.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 00-1.134-.175 2.31 2.31 0 01-1.64-1.055l-.822-1.316a2.192 2.192 0 00-1.736-1.039 48.774 48.774 0 00-5.232 0 2.192 2.192 0 00-1.736 1.039l-.821 1.316z" />
                    <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 12.75a4.5 4.5 0 11-9 0 4.5 4.5 0 019 0z" />
                  </svg>
                  Change Photo
                </button>
                <div className="border-t border-white/10" />
                <button
                  onClick={handleRemovePhoto}
                  className="w-full px-5 py-4 text-left text-sm font-semibold text-wf-red active:bg-white/5 transition-colors flex items-center gap-3"
                >
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
                  </svg>
                  Remove Photo
                </button>
              </>
            ) : (
              <button
                onClick={() => { setShowPhotoMenu(false); fileInputRef.current?.click(); }}
                className="w-full px-5 py-4 text-left text-sm font-semibold text-white active:bg-white/5 transition-colors flex items-center gap-3"
              >
                <svg className="w-5 h-5 text-wf-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6.827 6.175A2.31 2.31 0 015.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 00-1.134-.175 2.31 2.31 0 01-1.64-1.055l-.822-1.316a2.192 2.192 0 00-1.736-1.039 48.774 48.774 0 00-5.232 0 2.192 2.192 0 00-1.736 1.039l-.821 1.316z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 12.75a4.5 4.5 0 11-9 0 4.5 4.5 0 019 0z" />
                </svg>
                Upload Photo
              </button>
            )}
            <div className="border-t border-white/10" />
            <button
              onClick={() => setShowPhotoMenu(false)}
              className="w-full px-5 py-4 text-center text-sm font-medium text-wf-gray-400 active:bg-white/5 transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* RepLab Community — turn-off prompt: remove or keep past activity */}
      {sharingOffPrompt && (() => {
        const isMaster = sharingOffPrompt === 'all';
        const cat = isMaster ? null : COMMUNITY_SHARE_CATEGORIES.find((c) => c.key === sharingOffPrompt);
        const noun = cat?.noun || 'activity';
        return (
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center px-4"
            onClick={() => setSharingOffPrompt(null)}
            role="dialog"
            aria-modal="true"
            aria-labelledby="profile-sharing-off-title"
            aria-describedby="profile-sharing-off-desc"
          >
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
            <div
              ref={sharingOffTrapRef}
              className="relative w-full max-w-sm bg-wf-gray-900 border border-white/10 rounded-2xl shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-5 pt-5 pb-4">
                <h3 id="profile-sharing-off-title" className="text-lg font-bold text-white text-center">
                  {isMaster ? 'Stop sharing to RepLab Community?' : `Stop sharing ${noun}?`}
                </h3>
                <p id="profile-sharing-off-desc" className="text-sm text-wf-gray-400 text-center mt-2">
                  {isMaster
                    ? "This turns off every sharing option, so nothing new will be shared. Do you want to remove everything you've already shared from the community, or keep it there?"
                    : `New ${noun} won't be shared while this is off. Do you want to remove the ${noun} you've already shared from the community, or keep them there?`}
                </p>
                <p className="text-[11px] text-wf-gray-500 text-center mt-2">
                  Removed activity stays hidden even if you turn sharing back on.
                </p>
              </div>
              <div className="px-5 pb-3 flex gap-3">
                <button
                  onClick={() => confirmSharingOff(false)}
                  className="flex-1 py-3 rounded-xl bg-white/10 text-sm font-semibold text-white active:scale-[0.98] transition-all"
                >
                  Keep It
                </button>
                <button
                  onClick={() => confirmSharingOff(true)}
                  className="flex-1 py-3 rounded-xl bg-red-500 text-sm font-semibold text-white active:scale-[0.98] transition-all"
                >
                  Remove
                </button>
              </div>
              <div className="px-5 pb-5">
                <button
                  onClick={() => setSharingOffPrompt(null)}
                  className="w-full py-2 text-center text-sm font-medium text-wf-gray-400 active:text-white transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Delete Account Confirmation Modal */}
      {showDeleteAccount && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center px-4"
          onClick={closeDeleteAccount}
          role="dialog"
          aria-modal="true"
          aria-labelledby="profile-delete-title"
          aria-describedby="profile-delete-desc"
        >
          <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
          <div
            ref={deleteAccountTrapRef}
            className="relative w-full max-w-sm bg-wf-gray-900 border border-white/10 rounded-2xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 pt-5 pb-4">
              <div className="w-12 h-12 rounded-full bg-red-500/10 flex items-center justify-center mx-auto mb-3">
                <svg className="w-6 h-6 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
                </svg>
              </div>
              <h3 id="profile-delete-title" className="text-lg font-bold text-white text-center">Delete Account</h3>
              <p id="profile-delete-desc" className="text-sm text-wf-gray-400 text-center mt-2">
                This will permanently delete your account and all your data including workouts, programs, and history. This cannot be undone.
              </p>

              <div className="mt-4 space-y-3">
                {socialOnly ? (
                  <div>
                    <p className="text-xs text-wf-gray-500 mb-1">Confirm it's you with the account you signed up with</p>
                    {deleteSocial ? (
                      <p className="text-sm text-green-400 py-2.5">
                        &#10003; Confirmed with {deleteSocial.provider === 'apple' ? 'Apple' : 'Google'}
                      </p>
                    ) : (
                      <div className="flex gap-2">
                        {['apple', 'google'].map((provider) => (
                          <button
                            key={provider}
                            type="button"
                            onClick={() => confirmDeleteWith(provider)}
                            disabled={!!confirmingSocial}
                            className={`flex-1 py-2.5 rounded-lg glass-input text-sm font-semibold text-white active:scale-[0.98] transition-all ${confirmingSocial ? 'opacity-50' : ''}`}
                          >
                            {confirmingSocial === provider ? 'Confirming...' : provider === 'apple' ? 'Apple' : 'Google'}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div>
                    <label htmlFor="profile-delete-password" className="text-xs text-wf-gray-500 mb-1 block">Enter your password</label>
                    <PasswordInput
                      id="profile-delete-password"
                      value={deletePassword}
                      onChange={(e) => setDeletePassword(e.target.value)}
                      placeholder="Password"
                      autoComplete="current-password"
                      className="w-full glass-input rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-wf-gray-600 focus:outline-none"
                    />
                  </div>
                )}
                <div>
                  <label htmlFor="profile-delete-confirm" className="text-xs text-wf-gray-500 mb-1 block">Type <span className="text-red-400 font-semibold">DELETE</span> to confirm</label>
                  <input
                    id="profile-delete-confirm"
                    type="text"
                    value={deleteConfirmText}
                    onChange={(e) => setDeleteConfirmText(e.target.value)}
                    placeholder="DELETE"
                    className="w-full glass-input rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-wf-gray-600 focus:outline-none"
                  />
                </div>
              </div>

              {deleteError && (
                <p className="text-sm text-red-400 text-center mt-3">{deleteError}</p>
              )}
            </div>

            <div className="px-5 pb-5 flex gap-3">
              <button
                onClick={closeDeleteAccount}
                className="flex-1 py-3 rounded-xl bg-white/10 text-sm font-semibold text-white active:scale-[0.98] transition-all"
              >
                Cancel
              </button>
              <button
                onClick={handleDeleteAccount}
                disabled={deleteConfirmText !== 'DELETE' || deleting || (socialOnly && !deleteSocial)}
                className={`flex-1 py-3 rounded-xl bg-red-500 text-sm font-semibold text-white active:scale-[0.98] transition-all ${deleteConfirmText !== 'DELETE' || deleting || (socialOnly && !deleteSocial) ? 'opacity-40 pointer-events-none' : ''}`}
              >
                {deleting ? 'Deleting...' : 'Delete Account'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
