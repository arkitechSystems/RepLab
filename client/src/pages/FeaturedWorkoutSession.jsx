import { useState, useRef, useEffect, useLayoutEffect, Fragment } from 'react';
import { api } from '../api';
import { generateSummaryImage, composeShareText, dataURLtoBlob } from '../utils/workoutSummaryShare';
import { exportProgramPDF } from '../utils/exportProgramPDF';
import { useToast } from '../context/ToastContext';
import { track } from '../utils/analytics';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import StickyHeader from '../components/StickyHeader';
import useFocusTrap from '../hooks/useFocusTrap';

import ExerciseCard from '../components/ExerciseCard';
import SectionHeaderCard from '../components/SectionHeaderCard';
import DateConfirmModal from '../components/DateConfirmModal';
import { BibleVerseOverlay } from './BibleVerses';
import { pickNextVerse } from '../utils/versePicker';
import { queryClient } from '../queries/queryClient';
import { loadPathOrSaved } from '../queries/data';
import { SAVE_SESSION, COMPLETE_SESSION, sessionScope, startMutation, latestPendingSave, pendingForDay, cancelPendingComplete, featuredBackupKey } from '../queries/sessionMutations';
import {
  buildFeaturedProgram, carryWeight, exerciseSummary, finisherGoal, goalCellsFor, nextProgramDay, restoreFromBody, restPauseTarget, STEP_LABEL, SECTION_TITLE, todayLocal,
} from '../utils/featuredProgram';

// Will's Hypertrophy Program (Featured), Phase 1. The program comes from the
// database (server/data/willsHypertrophyPhase1.js); only the weeks built so far
// are playable (Week 1 for now) and the rest show "Coming soon". Sets are saved
// as real workouts (POST /sessions), so they reach History, Progress and PRs.

const XC_MONO = "'JetBrains Mono', ui-monospace, monospace";
const ink = (a) => `rgba(255,255,255,${a})`;

// Start button pinned above the bottom menu on the program's week list, week and
// workout pages, so starting never needs a scroll.
function StartBar({ label, detail, onClick }) {
  return (
    <div className="fixed left-0 right-0 z-40 px-5 pointer-events-none" style={{ bottom: 'var(--rl-nav-h)', paddingTop: 28, paddingBottom: 12, background: 'linear-gradient(180deg, transparent 0%, rgba(10,10,10,0.92) 45%)' }}>
      <button
        type="button"
        onClick={onClick}
        className="active:scale-[0.97] transition-all w-full pointer-events-auto block mx-auto"
        style={{
          maxWidth: 480, minHeight: 48, padding: '9px 16px', borderRadius: '100px', border: 'none',
          background: 'linear-gradient(135deg, #fff 0%, #e0e0e0 100%)', color: '#000', cursor: 'pointer',
          boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
        }}
      >
        <span style={{ display: 'block', fontSize: 12, fontWeight: 700, letterSpacing: '1.5px', textTransform: 'uppercase' }}>{label}</span>
        {detail && <span style={{ display: 'block', fontSize: 11, fontWeight: 500, color: 'rgba(0,0,0,0.6)', marginTop: 1 }}>{detail}</span>}
      </button>
    </div>
  );
}

// Rest between sets, styled to sit under the session card.
function CardRestTimer({ seconds, startedAt, label, onSkip }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [startedAt]);
  const remaining = Math.max(0, Math.ceil(seconds - (now - startedAt) / 1000));
  const done = remaining === 0;
  useEffect(() => {
    if (done && navigator.vibrate) navigator.vibrate([60, 40, 60]);
  }, [done]);
  const pct = Math.min(100, ((now - startedAt) / 1000 / seconds) * 100);
  return (
    <div role="timer" aria-live="polite" style={{ position: 'relative', overflow: 'hidden', borderRadius: 14, marginBottom: 12, padding: '10px 12px', display: 'flex', alignItems: 'center', gap: 12,
      background: 'linear-gradient(180deg,#1a1816 0%,#100f0d 100%)', border: done ? '1px solid rgba(62,168,104,0.55)' : '1px solid rgba(239,68,68,0.35)' }}>
      <div aria-hidden="true" style={{ position: 'absolute', left: 0, bottom: 0, height: 2, width: `${pct}%`, background: done ? '#3ea868' : '#ef4444', transition: 'width .25s linear' }} />
      <span style={{ fontFamily: XC_MONO, fontSize: 8.5, letterSpacing: '0.2em', textTransform: 'uppercase', color: done ? '#3ea868' : '#ef4444' }}>{done ? 'Rest done' : 'Rest'}</span>
      <span style={{ fontFamily: XC_MONO, fontSize: 20, fontWeight: 700, color: '#fff', fontVariantNumeric: 'tabular-nums' }}>
        {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}
      </span>
      <span style={{ flex: 1, minWidth: 0, fontSize: 11.5, color: ink(0.6), whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{done ? 'Go: ' : 'Next: '}{label}</span>
      <button type="button" onClick={onSkip} style={{ height: 30, padding: '0 10px', borderRadius: 9, background: ink(0.04), border: `1px solid ${ink(0.12)}`, color: ink(0.8), fontFamily: XC_MONO, fontSize: 9, letterSpacing: '0.14em', textTransform: 'uppercase', cursor: 'pointer' }}>
        {done ? 'Close' : 'Skip'}
      </button>
    </div>
  );
}

// 10 × 10: a rest row between two sets, inside the sets card. Waiting (the set
// above isn't checked) → counting down from `seconds` once it is → "Rest done".
// `startedAt` is a time, 'skipped', or null; `aboveDone` = the set above is checked.
function SetRestRow({ seconds, startedAt, aboveDone, onSkip }) {
  const running = typeof startedAt === 'number';
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return undefined;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [running, startedAt]);
  const remaining = running ? Math.max(0, Math.ceil(seconds - (now - startedAt) / 1000)) : seconds;
  // Checked earlier (restored from a save) or skipped counts as done.
  const done = startedAt === 'skipped' || (aboveDone && !running) || (running && remaining === 0);
  const active = running && !done;
  useEffect(() => {
    if (running && remaining === 0 && navigator.vibrate) navigator.vibrate([60, 40, 60]);
  }, [running, remaining === 0]);
  const pct = active ? Math.min(100, ((now - startedAt) / 1000 / seconds) * 100) : done ? 100 : 0;
  const color = done ? '#3ea868' : active ? '#ef4444' : ink(0.35);
  const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return (
    <div role="timer" aria-live={active ? 'polite' : undefined}
      style={{ position: 'relative', overflow: 'hidden', display: 'flex', alignItems: 'center', gap: 10, padding: '6px 12px 6px 48px', minHeight: 34,
        background: active ? 'rgba(239,68,68,0.07)' : 'var(--row)', boxShadow: 'inset 0 1px 0 rgba(var(--ink),0.06)' }}>
      <div aria-hidden="true" style={{ position: 'absolute', left: 0, bottom: 0, height: 2, width: `${pct}%`, background: color, opacity: active || done ? 1 : 0, transition: 'width .25s linear' }} />
      <span style={{ fontFamily: XC_MONO, fontSize: 8.5, letterSpacing: '0.2em', textTransform: 'uppercase', color }}>
        {done ? 'Rest done' : 'Rest'}
      </span>
      <span style={{ fontFamily: XC_MONO, fontSize: active ? 16 : 13, fontWeight: 700, color: active ? '#fff' : ink(0.45), fontVariantNumeric: 'tabular-nums' }}>
        {fmt(done ? 0 : remaining)}
      </span>
      <span style={{ flex: 1 }} />
      {active && (
        <button type="button" onClick={onSkip} style={{ height: 24, padding: '0 9px', borderRadius: 8, background: ink(0.04), border: `1px solid ${ink(0.12)}`, color: ink(0.8), fontFamily: XC_MONO, fontSize: 8.5, letterSpacing: '0.14em', textTransform: 'uppercase', cursor: 'pointer' }}>
          Skip
        </button>
      )}
    </div>
  );
}

// "How This One Works" card, with one square tile per set (a rest-pause set's
// tile shows its two rows). Long set lists (10 × 10) skip the tiles.
function HowItWorks({ step }) {
  const tiles = [];
  step.forEach((e) => {
    e.sets.forEach((s) => {
      if (s.subRow && tiles.length) { tiles[tiles.length - 1].rows += 1; return; }
      const t = s.setType === 'warm_up' ? 'Warm-up'
        : s.setType === 'touch_up' ? 'Touch-up'
          : s.setType === 'rest_pause' ? 'Rest-pause'
            : 'Straight';
      tiles.push({ t, rp: s.setType === 'rest_pause', rows: 1 });
    });
  });
  const showTiles = tiles.length > 1 && tiles.length <= 6;
  const texts = step.map((e) => e.how).filter(Boolean);
  if (!texts.length && !showTiles) return null;
  return (
    <div style={{ background: 'rgba(255,255,255,0.04)', borderRadius: 14, padding: 16, border: '1px solid rgba(255,255,255,0.08)', marginBottom: 16 }}>
      <p style={{ fontSize: 9, color: 'rgba(239,68,68,0.75)', letterSpacing: 3, textTransform: 'uppercase', fontWeight: 600, margin: '0 0 8px' }}>How This One Works</p>
      {texts.map((t, i) => (
        <p key={i} style={{ fontSize: 14, color: 'rgba(255,255,255,0.72)', lineHeight: 1.7, margin: '0 0 12px' }}>{t}</p>
      ))}
      {showTiles && (
        <div style={{ display: 'flex', gap: 6 }}>
          {tiles.map((it, i) => (
            <div key={i} style={{ flex: 1, minWidth: 0, padding: '10px 10px 9px', borderRadius: 2, background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)', boxShadow: '0 8px 30px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,255,255,0.04)', borderTop: it.rp ? '2px solid rgba(239,68,68,0.7)' : '2px solid rgba(255,255,255,0.25)' }}>
              <div style={{ fontSize: 9, fontWeight: 900, color: it.rp ? 'rgba(239,68,68,0.8)' : 'rgba(255,255,255,0.5)' }}>{String(i + 1).padStart(2, '0')}</div>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: '#fff', marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.t}</div>
              <div aria-hidden="true" style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 8 }}>
                {Array.from({ length: it.rows }).map((_, k) => (
                  <div key={k} style={{ height: 6, borderRadius: 1, background: it.rp ? (k ? 'rgba(239,68,68,0.45)' : 'rgba(239,68,68,0.85)') : 'rgba(255,255,255,0.55)', width: it.rows === 1 ? '100%' : k ? '35%' : '70%' }} />
                ))}
              </div>
              <div style={{ fontSize: 10.5, fontWeight: 300, color: 'rgba(255,255,255,0.55)', marginTop: 7 }}>{it.rows === 1 ? '1 row to log' : `${it.rows} rows`}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// "Up next" card in place of the Next Exercise pill. Red ring + glow once
// every set on this screen is checked.
function UpNextCard({ number, title, sub, ready, last, onClick }) {
  return (
    <button type="button" onClick={onClick} style={{ width: '100%', position: 'relative', overflow: 'hidden', borderRadius: 18, padding: 14, display: 'flex', alignItems: 'center', gap: 12, cursor: 'pointer', textAlign: 'left', color: '#fff',
      background: 'linear-gradient(180deg,#1a1816 0%,#100f0d 100%)', border: ready ? '1px solid rgba(239,68,68,0.55)' : `1px solid ${ink(0.08)}`,
      boxShadow: ready ? '0 0 0 4px rgba(239,68,68,0.08), 0 0 34px rgba(239,68,68,0.28)' : '0 8px 20px rgba(0,0,0,0.35)', transition: 'box-shadow .3s, border-color .3s' }}>
      <span style={{ width: 44, height: 44, borderRadius: 12, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: XC_MONO, fontSize: 13, fontWeight: 700, background: ink(0.05), border: `1px solid ${ink(0.1)}`, color: ink(0.75) }}>
        {last ? '✓' : String(number).padStart(2, '0')}
      </span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontFamily: XC_MONO, fontSize: 8.5, letterSpacing: '0.2em', textTransform: 'uppercase', color: ready ? '#ff9c9c' : ink(0.5) }}>
          {ready ? 'Ready · tap to continue' : last ? 'Finish' : 'Up next'}
        </span>
        <span style={{ display: 'block', fontSize: 16, fontWeight: 700, marginTop: 3 }}>{title}</span>
        <span style={{ display: 'block', fontFamily: XC_MONO, fontSize: 10, color: ink(0.55), marginTop: 3 }}>{sub}</span>
      </span>
      <span style={{ width: 38, height: 38, borderRadius: '50%', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: ready ? '#ef4444' : 'transparent', border: ready ? 'none' : `1px solid ${ink(0.25)}` }}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8.25 4.5l7.5 7.5-7.5 7.5" /></svg>
      </span>
    </button>
  );
}

// PREVIOUS (static) ScoreboardTimer — preserved for revert.
// To revert to this version: delete the animated `ScoreboardTimer` below, then
// rename this function from `ScoreboardTimerBasic` back to `ScoreboardTimer`.
// ============================================================================
// eslint-disable-next-line no-unused-vars
function ScoreboardTimerBasic({ duration }) {
  const [elapsedMs, setElapsedMs] = useState(0);
  const [running, setRunning] = useState(false);
  const rafRef = useRef(null);
  const startedAtRef = useRef(null);
  const baseElapsedRef = useRef(0);

  useEffect(() => {
    if (!running) return;
    startedAtRef.current = performance.now();
    const tick = (now) => {
      const next = baseElapsedRef.current + (now - startedAtRef.current);
      const totalMs = duration * 1000;
      if (next >= totalMs) {
        setElapsedMs(totalMs);
        setRunning(false);
        return;
      }
      setElapsedMs(next);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafRef.current);
      baseElapsedRef.current = elapsedMs;
    };
  }, [running, duration]);

  const handleStart = () => {
    if (elapsedMs >= duration * 1000) {
      baseElapsedRef.current = 0;
      setElapsedMs(0);
    }
    setRunning(true);
  };
  const handleReset = () => {
    cancelAnimationFrame(rafRef.current);
    setRunning(false);
    baseElapsedRef.current = 0;
    setElapsedMs(0);
  };

  const totalSecRemaining = Math.max(0, (duration * 1000 - elapsedMs) / 1000);
  const minutesPart = Math.floor(totalSecRemaining / 60);
  const secondsPart = totalSecRemaining - minutesPart * 60;
  const timerDisplay = `${minutesPart}:${secondsPart.toFixed(2).padStart(5, '0')}`;
  const progress = duration > 0 ? Math.min(1, elapsedMs / (duration * 1000)) : 0;

  return (
    <div style={{ marginBottom: '16px' }}>
      <div style={{
        borderRadius: '20px',
        padding: '28px',
        textAlign: 'center',
        background: 'linear-gradient(180deg, #1a1a1a 0%, #0a0a0a 100%)',
        border: '1px solid rgba(255,255,255,0.06)',
      }}>
        <p style={{ fontSize: '9px', color: 'rgba(255,255,255,0.3)', letterSpacing: '3px', textTransform: 'uppercase', fontWeight: 600, marginBottom: '16px' }}>Countdown</p>
        <div style={{ fontSize: '56px', fontWeight: 200, color: 'white', fontFamily: 'system-ui', letterSpacing: '-3px', lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>{timerDisplay}</div>
        <div style={{ fontSize: '10px', color: 'rgba(239,68,68,0.6)', letterSpacing: '3px', textTransform: 'uppercase', fontWeight: 600, marginTop: '8px' }}>Minutes Remaining</div>
        <div style={{ height: '4px', borderRadius: '2px', background: 'rgba(255,255,255,0.06)', marginTop: '20px', overflow: 'hidden' }}>
          <div style={{ height: '100%', width: `${progress * 100}%`, borderRadius: '2px', background: 'linear-gradient(90deg, #ef4444, #f97316)', transition: 'width 0.08s linear' }} />
        </div>
      </div>
      <div className="flex gap-3 justify-center mt-3">
        <button onClick={handleStart} disabled={running} className="active:bg-white/10 transition-colors" style={{ padding: '10px 30px', borderRadius: '100px', border: '1px solid rgba(255,255,255,0.7)', background: 'transparent', color: 'white', fontSize: '11px', fontWeight: 600, letterSpacing: '0.2em', textTransform: 'uppercase', cursor: running ? 'not-allowed' : 'pointer', opacity: running ? 0.4 : 1, boxShadow: '0 4px 15px rgba(0,0,0,0.3)' }}>Start</button>
        <button onClick={handleReset} className="active:bg-white/10 transition-colors" style={{ padding: '10px 30px', borderRadius: '100px', border: '1px solid rgba(255,255,255,0.7)', background: 'transparent', color: 'white', fontSize: '11px', fontWeight: 600, letterSpacing: '0.2em', textTransform: 'uppercase', cursor: 'pointer', boxShadow: '0 4px 15px rgba(0,0,0,0.3)' }}>Reset</button>
      </div>
    </div>
  );
}

// ============================================================================
// ScoreboardTimer — animated version (items 1-6 + 8-10 from the menu):
//   (1) color shift green → orange → red in final 10s
//   (2) pulsing glow when ≤10s left (driven by halo filter ramp)
//   (3) heartbeat scale bump on each whole-second crossing in final 3s
//   (4) tick line sweep during final 10s
//   (5) SVG perimeter sweep that traces the card's rounded-rectangle border;
//       at progress=1 the full perimeter glows in the accent color
//   (6) number flick animation on whole-second crossings
//   (8) done flash + "TIME" label when countdown hits zero
//   (9) shimmer band sweeping the progress bar while running
//  (10) ambient red halo while running, fades on pause
// ============================================================================
// The clock runs from `startedAt` (a time, or null), kept by the page, so leaving
// this exercise and coming back doesn't restart it.
function ScoreboardTimer({ duration, startedAt = null, onStart, onReset, goalReps }) {
  const totalMs = duration * 1000;
  const [elapsedMs, setElapsedMs] = useState(() => (startedAt == null ? 0 : Math.min(totalMs, Math.max(0, Date.now() - startedAt))));
  const running = startedAt != null && elapsedMs < totalMs;
  const completed = startedAt != null && elapsedMs >= totalMs;
  const [showDoneFlash, setShowDoneFlash] = useState(false);
  const [heartbeat, setHeartbeat] = useState(0);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const lastWholeSecRef = useRef(null);
  const haloRef = useRef(null);

  // Measure the card so the SVG perimeter path matches pixel-for-pixel.
  // Use the halo wrapper (stable — never remounts) instead of the inner card
  // which re-keys on every heartbeat.
  useEffect(() => {
    const el = haloRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize({ w: Math.round(width), h: Math.round(height) });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (startedAt == null) { setElapsedMs(0); return undefined; }
    let raf = null;
    let flashTimer = null;
    let sawRunning = false; // no flash when it ended while this screen was closed
    const tick = () => {
      const next = Math.max(0, Date.now() - startedAt);
      if (next >= totalMs) {
        setElapsedMs(totalMs);
        if (sawRunning) {
          setShowDoneFlash(true);
          flashTimer = setTimeout(() => setShowDoneFlash(false), 700);
        }
        return;
      }
      sawRunning = true;
      setElapsedMs(next);
      // Trigger a heartbeat pulse on every whole-second crossing within the final 3s.
      const remaining = (totalMs - next) / 1000;
      if (remaining <= 3) {
        const floor = Math.floor(remaining);
        if (lastWholeSecRef.current !== floor) {
          lastWholeSecRef.current = floor;
          setHeartbeat((h) => h + 1);
        }
      } else {
        lastWholeSecRef.current = null;
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => { cancelAnimationFrame(raf); clearTimeout(flashTimer); };
  }, [startedAt, totalMs]);

  const handleStart = () => onStart?.();
  const handleReset = () => {
    lastWholeSecRef.current = null;
    onReset?.();
  };

  const totalSecRemaining = Math.max(0, (duration * 1000 - elapsedMs) / 1000);
  const minutesPart = Math.floor(totalSecRemaining / 60);
  const secondsPart = totalSecRemaining - minutesPart * 60;
  const timerDisplay = `${minutesPart}:${secondsPart.toFixed(2).padStart(5, '0')}`;
  const progress = duration > 0 ? Math.min(1, elapsedMs / (duration * 1000)) : 0;

  const isUrgent = totalSecRemaining <= 10 && !completed && running;
  const isFinal3 = totalSecRemaining <= 3 && !completed && running;
  const urgencyT = Math.min(1, Math.max(0, (10 - totalSecRemaining) / 10));

  // Urgency color: green (safe) → orange (warn) → red (urgent).
  const lerp = (a, b, t) => a + (b - a) * t;
  let r, g, b;
  if (!isUrgent) {
    [r, g, b] = [239, 68, 68];
  } else if (urgencyT < 0.5) {
    const t = urgencyT * 2;
    [r, g, b] = [lerp(34, 249, t), lerp(197, 115, t), lerp(94, 22, t)];
  } else {
    const t = (urgencyT - 0.5) * 2;
    [r, g, b] = [lerp(249, 239, t), lerp(115, 68, t), lerp(22, 68, t)];
  }
  const accentRGB = `${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}`;
  const accent = (a = 1) => `rgba(${accentRGB}, ${a})`;

  // Perimeter path geometry — matches the card's 20px rounded corners.
  const cornerR = 20;
  const stroke = 3;
  const inset = stroke / 2;
  const { w, h } = size;
  const pathReady = w > 2 * cornerR && h > 2 * cornerR;
  const perimeter = pathReady
    ? 2 * (w - 2 * inset - 2 * cornerR) + 2 * (h - 2 * inset - 2 * cornerR) + 2 * Math.PI * cornerR
    : 0;
  const filled = perimeter * progress;
  // Start at top-middle and trace clockwise so progress fills both sides symmetrically-ish.
  const pathD = pathReady ? [
    `M ${w / 2} ${inset}`,
    `H ${w - inset - cornerR}`,
    `A ${cornerR} ${cornerR} 0 0 1 ${w - inset} ${inset + cornerR}`,
    `V ${h - inset - cornerR}`,
    `A ${cornerR} ${cornerR} 0 0 1 ${w - inset - cornerR} ${h - inset}`,
    `H ${inset + cornerR}`,
    `A ${cornerR} ${cornerR} 0 0 1 ${inset} ${h - inset - cornerR}`,
    `V ${inset + cornerR}`,
    `A ${cornerR} ${cornerR} 0 0 1 ${inset + cornerR} ${inset}`,
    `H ${w / 2}`,
  ].join(' ') : '';

  return (
    <div style={{ marginBottom: '16px' }}>
      {/* (10) Ambient halo — glow ramps up while running, stronger when urgent. */}
      <div
        ref={haloRef}
        style={{
          position: 'relative',
          transition: 'filter 0.5s ease',
          filter: running
            ? `drop-shadow(0 0 ${isUrgent ? 36 : 18}px ${accent(isUrgent ? 0.55 : 0.22)})`
            : 'drop-shadow(0 0 0 rgba(0,0,0,0))',
        }}
      >
        {/* (3) Heartbeat — key forces animation restart on each whole-second in final 3s. */}
        <div
          key={`hb-${heartbeat}`}
          style={{
            position: 'relative',
            overflow: 'hidden',
            borderRadius: '20px',
            padding: '28px',
            textAlign: 'center',
            background: 'linear-gradient(180deg, #1a1a1a 0%, #0a0a0a 100%)',
            border: `1px solid ${isUrgent ? accent(0.35) : 'rgba(255,255,255,0.06)'}`,
            transition: 'border-color 0.3s linear',
            animation: isFinal3 ? 'timerHeartbeat 1s ease-out' : 'none',
          }}
        >
          {/* (5) Perimeter sweep — stroke traces the card's rounded-rect border,
              filling clockwise from top-center as time elapses. At progress=1
              the entire perimeter renders in the accent color. */}
          {pathReady && (
            <svg
              style={{
                position: 'absolute',
                top: 0, left: 0,
                width: '100%', height: '100%',
                pointerEvents: 'none',
                zIndex: 1,
              }}
              viewBox={`0 0 ${w} ${h}`}
              preserveAspectRatio="none"
            >
              <path
                d={pathD}
                fill="none"
                stroke="rgba(255,255,255,0.06)"
                strokeWidth={stroke}
              />
              <path
                d={pathD}
                fill="none"
                stroke={accent(1)}
                strokeWidth={stroke}
                strokeDasharray={`${filled} ${Math.max(0, perimeter - filled)}`}
                strokeLinecap="butt"
                style={{
                  filter: isUrgent || completed ? `drop-shadow(0 0 8px ${accent(0.7)})` : 'none',
                  transition: 'stroke 0.2s linear',
                }}
              />
            </svg>
          )}

          {/* (4) Tick sweep — vertical line moves across the card each second during urgency. */}
          {isUrgent && (
            <div style={{
              position: 'absolute',
              top: 0, bottom: 0, left: 0,
              width: '1px',
              background: accent(0.55),
              animation: 'timerTickSweep 1s linear infinite',
              pointerEvents: 'none',
            }} />
          )}

          {/* Content layer */}
          <div style={{ position: 'relative', zIndex: 1 }}>
            <p style={{ fontSize: '9px', color: 'rgba(255,255,255,0.3)', letterSpacing: '3px', textTransform: 'uppercase', fontWeight: 600, marginBottom: '16px' }}>
              Countdown
            </p>
            {/* Finisher goal: double Set 1's reps, once they're entered. */}
            {goalReps != null && (
              <p style={{ margin: '0 0 14px', color: '#ef4444', lineHeight: 1 }}>
                <span className="timer-goal-flash" style={{ fontFamily: XC_MONO, fontSize: 34, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{goalReps}</span>
                <span style={{ marginLeft: 8, fontSize: 10, fontWeight: 600, letterSpacing: '3px', textTransform: 'uppercase', color: 'rgba(255,255,255,0.5)' }}>Goal reps</span>
              </p>
            )}
            {/* (1) Color shift on the number, (6) tick flick on whole-second crossings. */}
            <div
              key={`num-${heartbeat}`}
              style={{
                fontSize: '56px',
                fontWeight: 200,
                color: completed ? accent(1) : (isUrgent ? accent(1) : 'white'),
                fontFamily: 'system-ui',
                letterSpacing: '-3px',
                lineHeight: 1,
                fontVariantNumeric: 'tabular-nums',
                transition: 'color 0.2s linear',
                animation: isFinal3 ? 'timerNumberTick 1s ease-out' : 'none',
                textShadow: isUrgent ? `0 0 22px ${accent(0.45)}` : 'none',
              }}
            >
              {completed ? 'TIME' : timerDisplay}
            </div>
            <div style={{
              fontSize: '10px',
              color: accent(0.6),
              letterSpacing: '3px',
              textTransform: 'uppercase',
              fontWeight: 600,
              marginTop: '8px',
              transition: 'color 0.2s linear',
            }}>
              {completed ? "That's Time" : 'Time Remaining'}
            </div>
            {/* Progress bar with (9) shimmer overlay. */}
            <div style={{
              position: 'relative',
              height: '4px',
              borderRadius: '2px',
              background: 'rgba(255,255,255,0.06)',
              marginTop: '20px',
              overflow: 'hidden',
            }}>
              <div style={{
                position: 'relative',
                height: '100%',
                width: `${progress * 100}%`,
                borderRadius: '2px',
                background: isUrgent
                  ? `linear-gradient(90deg, ${accent(1)}, ${accent(0.75)})`
                  : 'linear-gradient(90deg, #ef4444, #f97316)',
                transition: 'width 0.08s linear, background 0.2s linear',
                overflow: 'hidden',
              }}>
                {running && !completed && (
                  <div style={{
                    position: 'absolute',
                    top: 0, bottom: 0, left: 0,
                    width: '40%',
                    background: 'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.5) 50%, transparent 100%)',
                    animation: 'timerShimmer 2.5s linear infinite',
                    pointerEvents: 'none',
                  }} />
                )}
              </div>
            </div>
          </div>

          {/* (8) Done flash — white overlay fades out immediately on completion. */}
          {showDoneFlash && (
            <div style={{
              position: 'absolute',
              inset: 0,
              background: 'white',
              animation: 'timerDoneFlash 0.7s ease-out forwards',
              pointerEvents: 'none',
              zIndex: 2,
            }} />
          )}
        </div>
      </div>

      {/* Controls — same pill pair, kept outside the card. */}
      <div className="flex gap-3 justify-center mt-3">
        <button
          onClick={handleStart}
          disabled={running}
          className="active:bg-white/10 transition-colors"
          style={{
            padding: '10px 30px',
            borderRadius: '100px',
            border: '1px solid rgba(255,255,255,0.7)',
            background: 'transparent',
            color: 'white',
            fontSize: '11px',
            fontWeight: 600,
            letterSpacing: '0.2em',
            textTransform: 'uppercase',
            cursor: running ? 'not-allowed' : 'pointer',
            opacity: running ? 0.4 : 1,
            boxShadow: '0 4px 15px rgba(0,0,0,0.3)',
          }}
        >
          Start
        </button>
        <button
          onClick={handleReset}
          className="active:bg-white/10 transition-colors"
          style={{
            padding: '10px 30px',
            borderRadius: '100px',
            border: '1px solid rgba(255,255,255,0.7)',
            background: 'transparent',
            color: 'white',
            fontSize: '11px',
            fontWeight: 600,
            letterSpacing: '0.2em',
            textTransform: 'uppercase',
            cursor: 'pointer',
            boxShadow: '0 4px 15px rgba(0,0,0,0.3)',
          }}
        >
          Reset
        </button>
      </div>
    </div>
  );
}

function RestTimer({ duration, isActive }) {
  const [remaining, setRemaining] = useState(duration);
  const intervalRef = useRef(null);

  useEffect(() => {
    if (intervalRef.current) clearInterval(intervalRef.current);
    if (!isActive) {
      setRemaining(duration);
      return;
    }
    setRemaining(duration);
    intervalRef.current = setInterval(() => {
      setRemaining((prev) => {
        if (prev <= 1) {
          clearInterval(intervalRef.current);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(intervalRef.current);
  }, [isActive, duration]);

  const mm = Math.floor(remaining / 60);
  const ss = String(remaining % 60).padStart(2, '0');
  const finished = isActive && remaining === 0;

  return (
    <div
      className="px-4 py-1 flex items-center justify-center gap-3 border-t"
      style={{
        borderColor: 'rgba(0,0,0,0.08)',
        background: finished ? 'rgba(34,197,94,0.12)' : isActive ? 'rgba(239,68,68,0.06)' : 'transparent',
      }}
    >
      <span className="text-[9px] uppercase font-bold" style={{ color: 'rgba(239,68,68,0.85)', letterSpacing: '0.2em' }}>
        Rest Timer
      </span>
      <span style={{ color: '#111', fontSize: '13px', fontWeight: 700, fontFamily: 'system-ui', letterSpacing: '1px', fontVariantNumeric: 'tabular-nums' }}>
        {mm}:{ss}
      </span>
    </div>
  );
}

// How long the "Start Guided Workout" quote intro stays up before the first
// exercise. Drives both the fade keyframes and the timeout that advances.
const INTRO_MS = 3600;

// Workout clock: when it started, kept per workout day so leaving or reloading
// doesn't restart it. Same key and 4-hour cap as a regular workout session.
const MAX_TIMER_SECS = 14400;
const timerKey = (templateId, date) => `wf-timer-${templateId}-${date}`;
const readTimer = (key) => { try { return Number(localStorage.getItem(key)) || null; } catch { return null; } };
const writeTimer = (key, at) => { try { if (at) localStorage.setItem(key, String(at)); else localStorage.removeItem(key); } catch {} };

// Minimal, known-working VideoLoop. Keep this simple — prior iterations with
// proactive play() + source-type-hint + onError overlays fought Chrome's async
// loading and latched "Video unavailable" before autoplay ever got a chance.
// If the file at `src` is reachable and autoplay is allowed, the native video
// element handles everything on its own with autoPlay + muted + playsInline.
function VideoLoop({ src }) {
  return (
    <div style={{ borderRadius: '16px', overflow: 'hidden', marginBottom: '16px' }}>
      <video
        src={src}
        className="w-full aspect-video object-cover"
        autoPlay
        loop
        muted
        playsInline
        preload="auto"
      />
    </div>
  );
}

export default function FeaturedWorkoutSession() {
  const navigate = useNavigate();
  const showToast = useToast();
  const { workoutId } = useParams();
  const location = useLocation();

  // If navigated from calendar/home with specific week+day, start there
  const navState = location.state || {};
  const [selectedWeek, setSelectedWeek] = useState(navState.week || null);
  const [selectedDay, setSelectedDay] = useState(navState.day || null);
  // The date this workout is saved under: the scheduled day it was opened from,
  // else the day it was opened. Fixed from then on, so midnight can't change it.
  const [sessionDate, setSessionDate] = useState(navState.date || todayLocal());
  const [currentIdx, setCurrentIdx] = useState(-1);
  const [entries, setEntries] = useState({});
  const [completedSets, setCompletedSets] = useState(new Set());
  const [highlightNext, setHighlightNext] = useState(false);
  const [expandedWeek, setExpandedWeek] = useState(null);
  const [expandedDay, setExpandedDay] = useState(null);
  const [showIntro, setShowIntro] = useState(false);
  // Opened from a scheduled day (calendar, home, reminder): start the guided
  // workout right away, as if Start Guided Workout was tapped.
  const [autoStart, setAutoStart] = useState(!!(navState.day && navState.date));
  // "Different Date" prompt, as in a regular workout session.
  const [showDateConfirm, setShowDateConfirm] = useState(false);
  const containerRef = useRef(null);
  const nextBtnRef = useRef(null);
  // Track the deepest view the user was sent to via navigation state
  const arrivedWithWeek = useRef(!!(navState.week));
  const arrivedWithDay = useRef(!!(navState.day));

  // Sync state when navigation changes (component may be reused by React Router)
  useEffect(() => {
    const s = location.state || {};
    if (s.week) {
      setSelectedWeek(s.week);
      arrivedWithWeek.current = true;
    }
    if (s.day) {
      setSelectedDay(s.day);
      setSessionDate(s.date || todayLocal());
      setCurrentIdx(-1);
      setAutoStart(!!s.date);
      arrivedWithDay.current = true;
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [location.key]);

  // Open a day picked on this page: it's today's workout, whatever date the page
  // was first opened with.
  function openDay(week, day) {
    setSelectedWeek(week);
    setSelectedDay(day);
    setSessionDate(todayLocal());
    arrivedWithDay.current = false;
    setCurrentIdx(-1);
    setExpandedWeek(null);
    setExpandedDay(null);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // Rest timer between sets: { seconds, startedAt, label }.
  const [rest, setRest] = useState(null);
  // 10 × 10 rest rows between sets: { '<exKey>-<setIdx>': startedAt | 'skipped' }
  // for the row above set setIdx (it starts when set setIdx − 1 is checked).
  const [restRows, setRestRows] = useState({});
  // Finisher 2-minute clock: { [exKey]: when it started, or null }. Checking Set 1
  // starts it, unless it's already running or finished.
  const [finisherStarts, setFinisherStarts] = useState({});

  // ── Program data (GET /programs + /templates; the saved copy offline) ──
  const [programData, setProgramData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  useEffect(() => {
    let cancelled = false;
    Promise.all([loadPathOrSaved('/programs'), loadPathOrSaved('/templates')])
      .then(([programs, templates]) => {
        if (cancelled) return;
        const built = buildFeaturedProgram(programs, templates);
        if (!built) setLoadError("Will's Hypertrophy Program isn't available yet.");
        setProgramData(built);
      })
      .catch((err) => { if (!cancelled) setLoadError(err?.message || 'Could not load the program.'); });
    return () => { cancelled = true; };
  }, []);

  // Shapes the week / day views below use.
  const PROGRAM = programData?.program || { name: "Will's Hypertrophy Program", description: '', totalWeeks: 8, builtWeeks: 0, daysPerWeek: [] };
  const WORKOUTS = programData?.weeks?.[1] || {};
  const WEEKLY_SCHEDULE = PROGRAM.daysPerWeek;
  const resolveWorkout = (week, dayKey) => programData?.weeks?.[week]?.[dayKey]
    || { name: WORKOUTS[dayKey]?.name || '', subtitle: WORKOUTS[dayKey]?.subtitle || '', description: 'Coming soon. This week unlocks after Week 1.', exercises: [], steps: [] };

  // Finished workouts, for the pinned Start / Resume Program button. null while
  // loading, so the button doesn't open the wrong day.
  const [completedList, setCompletedList] = useState(null);
  useEffect(() => {
    if (selectedDay) return undefined; // the button is on the week list and week pages
    let cancelled = false;
    loadPathOrSaved('/sessions/completed')
      .then((list) => { if (!cancelled) setCompletedList(list || []); })
      .catch(() => { if (!cancelled) setCompletedList((prev) => prev || []); });
    return () => { cancelled = true; };
  }, [selectedDay]);
  const nextDay = completedList ? nextProgramDay(programData?.weeks, completedList) : null;
  const programStartBar = nextDay && (
    <StartBar
      label={nextDay.label}
      detail={`Week ${nextDay.week} · Day ${nextDay.dayNumber} · ${nextDay.name}`}
      onClick={() => openDay(nextDay.week, nextDay.day)}
    />
  );

  const workout = selectedDay && selectedWeek ? resolveWorkout(selectedWeek, selectedDay) : null;
  const baseWorkout = workout;
  const templateId = workout?.templateId || null;

  // ── Restore this day's progress: this phone's unsent edits → queued save → server ──
  const restoredFor = useRef(null);
  const [notes, setNotes] = useState({});
  const [extraSets, setExtraSets] = useState({});
  // Logged exercises that have since left this workout; kept when it's saved.
  const leftoverRef = useRef(null);
  const [restoring, setRestoring] = useState(false);
  // The day ('<templateId>:<date>') whose saved sets have finished loading.
  const [loadedDay, setLoadedDay] = useState(null);
  // A finished workout is locked until Undo Completion, as in a regular session.
  const [isCompleted, setIsCompleted] = useState(false);
  const [timerOrigin, setTimerOrigin] = useState(null);
  // Goes up with every edit the user makes; 0 = nothing changed since the day was
  // opened. Only edits are saved, so opening a workout never writes anything.
  const [editVersion, setEditVersion] = useState(0);
  const markEdited = () => setEditVersion((v) => v + 1);
  const backupKey = templateId ? featuredBackupKey(templateId, sessionDate) : null;
  useEffect(() => {
    if (!templateId || !workout) return;
    const id = `${templateId}:${sessionDate}`;
    if (restoredFor.current === id) return;
    restoredFor.current = id;
    setEntries({});
    setCompletedSets(new Set());
    setNotes({});
    setExtraSets({});
    leftoverRef.current = null;
    setEditVersion(0);
    setRestoring(false);
    setHighlightNext(false);
    setRest(null);
    setRestRows({});
    setFinisherStarts({});
    setLoadedDay(null);
    setIsCompleted(false);
    setTimerStarted(false);
    setElapsed(0);
    const completing = pendingForDay(queryClient, COMPLETE_SESSION, templateId, sessionDate);
    const queuedComplete = completing.length ? !!completing[completing.length - 1].state.variables?.completed : null;
    // Saved sets are in (or there are none): pick up the clock where it was.
    const ready = (completed, hasSets) => {
      const key = timerKey(templateId, sessionDate);
      const origin = completed ? null : readTimer(key) || (hasSets ? Date.now() : null);
      if (origin) { writeTimer(key, origin); setTimerOrigin(origin); setTimerStarted(true); }
      setIsCompleted(!!completed);
      setLoadedDay(id);
    };
    const fromBody = (body) => {
      const r = restoreFromBody(workout, body);
      setEntries(r.entries);
      setCompletedSets(r.done);
      setNotes(r.notes);
      leftoverRef.current = r.leftover;
    };
    try {
      localStorage.removeItem(`featured-session:${templateId}:${sessionDate}`); // old copy, could be out of date
      const unsent = JSON.parse(localStorage.getItem(backupKey))?.body;
      if (unsent) {
        fromBody(unsent);
        ready(queuedComplete, true);
        if (!queuedComplete) markEdited(); // send it
        return;
      }
    } catch {}
    const pending = latestPendingSave(queryClient, templateId, sessionDate);
    if (pending) { fromBody(pending); ready(queuedComplete, true); return; }
    setRestoring(true);
    loadPathOrSaved(`/sessions/by-template/${templateId}/${sessionDate}`)
      .then((session) => {
        if (restoredFor.current !== id) return;
        if (session) fromBody(session);
        const hasSets = (session?.entries || []).some((e) => Number(e.weight) > 0 || Number(e.reps) > 0 || e.isCompleted);
        ready(queuedComplete ?? session?.completed, hasSets);
      })
      .catch(() => { if (restoredFor.current === id) ready(queuedComplete, false); })
      .finally(() => { if (restoredFor.current === id) setRestoring(false); });
  }, [templateId, sessionDate, workout, backupKey]);

  // Goals from Week 2 on: the best earlier result (by volume) for each set, from
  // any other week of this program. Week 1 keeps the planned goals.
  const bestsPath = templateId && selectedWeek > 1 ? `/sessions/program-bests/${templateId}/${sessionDate}` : null;
  const [bestsFor, setBestsFor] = useState({ path: null, bests: null });
  useEffect(() => {
    if (!bestsPath) return undefined;
    let cancelled = false;
    loadPathOrSaved(bestsPath)
      .then((bests) => { if (!cancelled) setBestsFor({ path: bestsPath, bests }); })
      .catch(() => {}); // the planned goals still show
    return () => { cancelled = true; };
  }, [bestsPath]);
  const programBests = bestsPath && bestsFor.path === bestsPath ? bestsFor.bests : null;



  // Workout timer
  const [timerStarted, setTimerStarted] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const timerRef = useRef(null);
  const [pinTimer, setPinTimer] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [showShareMenu, setShowShareMenu] = useState(false);
  const shareMenuTrapRef = useFocusTrap(showShareMenu);
  const [shareImage, setShareImage] = useState(null);
  const [generatingImage, setGeneratingImage] = useState(false);
  const [savedAsTemplate, setSavedAsTemplate] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const confettiRef = useRef(null);

  // Confetti when the summary appears
  useEffect(() => {
    if (!showSummary) return;
    const canvas = confettiRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const colors = ['#ef4444', '#f59e0b', '#22c55e', '#3b82f6', '#a855f7', '#ec4899', '#ffffff'];
    const pieces = Array.from({ length: 120 }, () => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height * -1,
      w: Math.random() * 8 + 4,
      h: Math.random() * 6 + 2,
      color: colors[Math.floor(Math.random() * colors.length)],
      vy: Math.random() * 3 + 2,
      vx: (Math.random() - 0.5) * 2,
      rot: Math.random() * 360,
      rotSpeed: (Math.random() - 0.5) * 10,
      opacity: 1,
    }));

    let frame;
    let fadeStart = null;
    const duration = 3500;
    function animate(ts) {
      if (!fadeStart) fadeStart = ts;
      const progress = ts - fadeStart;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const globalFade = progress > duration ? Math.max(0, 1 - (progress - duration) / 1000) : 1;
      for (const p of pieces) {
        p.y += p.vy;
        p.x += p.vx;
        p.rot += p.rotSpeed;
        p.vy += 0.04;
        p.opacity = globalFade;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate((p.rot * Math.PI) / 180);
        ctx.globalAlpha = p.opacity;
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
      if (globalFade > 0) frame = requestAnimationFrame(animate);
    }
    frame = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frame);
  }, [showSummary]);
  const [timerFloating, setTimerFloating] = useState(false);
  const [floatPos, setFloatPos] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('featured-timer-pos'));
      if (saved?.x != null && saved?.y != null) return saved;
    } catch {}
    return { x: 16, y: 100 };
  });
  const floatStartRef = useRef(null);

  // Timer tick
  useEffect(() => {
    if (!timerStarted) return;
    const tick = () => setElapsed(Math.min(MAX_TIMER_SECS, Math.max(0, Math.floor((Date.now() - timerOrigin) / 1000))));
    tick();
    timerRef.current = setInterval(tick, 1000);
    return () => clearInterval(timerRef.current);
  }, [timerStarted, timerOrigin]);

  function formatTime(secs) {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  function startTimer() {
    if (!timerStarted) {
      const now = Date.now();
      if (templateId) writeTimer(timerKey(templateId, sessionDate), now);
      setTimerOrigin(now);
      setTimerStarted(true);
      track('workout_session_started', {
        program: 'wills_hypertrophy',
        week: selectedWeek,
        day: selectedDay,
        source: 'featured',
      });
    }
  }

  // Floating timer drag handlers
  function handleFloatTouchStart(e) {
    const t = e.touches[0];
    floatStartRef.current = { x: t.clientX - floatPos.x, y: t.clientY - floatPos.y };
  }
  function handleFloatTouchMove(e) {
    if (!floatStartRef.current) return;
    const t = e.touches[0];
    setFloatPos({ x: t.clientX - floatStartRef.current.x, y: t.clientY - floatStartRef.current.y });
  }
  function handleFloatTouchEnd() {
    floatStartRef.current = null;
    try { localStorage.setItem('featured-timer-pos', JSON.stringify(floatPos)); } catch {}
  }

  // ── Exercises on this day, with any sets the user added ──
  const exercisesWithExtras = (workout?.exercises || []).map((ex) => {
    const extra = extraSets[ex.key] || 0;
    if (!extra) return ex;
    const last = ex.sets[ex.sets.length - 1];
    const added = Array.from({ length: extra }, (_, i) => ({
      setNumber: Math.max(...ex.sets.map((s) => s.setNumber)) + i + 1,
      plannedReps: last?.subRow ? restPauseTarget(ex) : (last?.plannedReps || 0),
      suggestedWeight: 0,
      setType: last?.subRow || last?.setType === 'rest_pause' ? 'straight' : (last?.setType || 'straight'),
      ...(last?.restSeconds ? { restSeconds: last.restSeconds } : {}),
      added: true,
    }));
    return { ...ex, sets: [...ex.sets, ...added] };
  });
  const exByKey = Object.fromEntries(exercisesWithExtras.map((ex) => [ex.key, ex]));
  // One screen per step (a superset's exercises share a screen).
  const steps = (workout?.steps || []).map((step) => step.map((ex) => exByKey[ex.key] || ex));
  const totalExercises = steps.length;
  const step = currentIdx >= 0 && currentIdx < steps.length ? steps[currentIdx] : null;
  const exercise = step ? step[0] : null;
  const stepDone = (st) => !!st && st.every((ex) => ex.sets.every((_, i) => completedSets.has(`${ex.key}-${i}`)));

  // Highlight the Up-next card when every set on this screen is checked.
  useEffect(() => {
    setHighlightNext(stepDone(step));
  }, [completedSets, currentIdx, step?.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const blankRows = (ex) => ex.sets.map(() => ({ weight: '', reps: '' }));

  // ExerciseCard reports changes by exercise name; on a superset screen the
  // names differ, so map the name back to this screen's exercise.
  const exOnScreen = (name) => step?.find((e) => e.name === name) || null;

  function handleChange(name, setIdx, field, value) {
    const ex = exOnScreen(name);
    if (!ex || isCompleted) return;
    setEntries((prev) => {
      const rows = [...(prev[ex.key] || blankRows(ex))];
      while (rows.length < ex.sets.length) rows.push({ weight: '', reps: '' });
      const parsed = field === 'setType' || field === 'cardioMetric' ? value : (value === '' ? '' : Math.max(0, Number(value)));
      rows[setIdx] = { ...rows[setIdx], [field]: parsed };
      const next = field === 'weight'
        ? carryWeight(rows, ex.sets, setIdx, parsed, (i) => completedSets.has(`${ex.key}-${i}`))
        : rows;
      return { ...prev, [ex.key]: next };
    });
    markEdited();
  }

  // Sets are checked in order. A rest-pause A row checks its B row with it.
  function handleToggleComplete(name, setIdx) {
    const ex = exOnScreen(name);
    if (!ex || ex.sets[setIdx]?.subRow) return;
    if (isCompleted) { showLocked(); return; }
    const k = (i) => `${ex.key}-${i}`;
    const isDone = completedSets.has(k(setIdx));
    const groupEnd = (i) => { let j = i; while (ex.sets[j + 1]?.subRow) j++; return j; };
    if (!isDone) {
      for (let i = 0; i < setIdx; i++) if (!completedSets.has(k(i))) return;
    } else {
      for (let i = groupEnd(setIdx) + 1; i < ex.sets.length; i++) if (completedSets.has(k(i))) return;
    }
    const next = new Set(completedSets);
    for (let i = setIdx; i <= groupEnd(setIdx); i++) {
      if (isDone) next.delete(k(i)); else next.add(k(i));
    }
    setCompletedSets(next);
    markEdited();
    // 10 × 10: the rest row under this set starts (or resets when unchecked).
    const restRow = ex.technique === 'ten_by_ten' && ex.sets[setIdx].restSeconds && setIdx < ex.sets.length - 1;
    // Checking a set also ends every rest above it that's still running (0:00).
    if (ex.technique === 'ten_by_ten') {
      setRestRows((prev) => {
        const n = { ...prev };
        if (!isDone) for (let i = 1; i <= setIdx; i++) n[k(i)] = 'skipped';
        if (!restRow) return n;
        if (isDone) delete n[k(setIdx + 1)]; else n[k(setIdx + 1)] = Date.now();
        return n;
      });
    }
    if (isDone) return;
    if (navigator.vibrate) navigator.vibrate(15);
    // Finisher: Set 1 done → the 2-minute clock for Set 2 starts.
    if (setIdx === 0 && ex.sets.some((s) => s.setTimerSeconds)) {
      setFinisherStarts((prev) => (prev[ex.key] != null ? prev : { ...prev, [ex.key]: Date.now() }));
    }
    // The rest-pause B row's weight is always its A row's.
    if (ex.sets[setIdx + 1]?.subRow) {
      setEntries((prev) => {
        const rows = [...(prev[ex.key] || blankRows(ex))];
        for (let i = setIdx + 1; i <= groupEnd(setIdx); i++) rows[i] = { ...rows[i], weight: rows[setIdx]?.weight ?? '' };
        return { ...prev, [ex.key]: rows };
      });
    }
    // Timed rest (10 × 10 = 60 s, pull-ups = 30 s) starts the moment a set is checked.
    const end = groupEnd(setIdx);
    const restSeconds = ex.sets[setIdx].restSeconds;
    if (restRow) {
      setRest(null); // shown in the rest row instead
    } else if (restSeconds && end < ex.sets.length - 1) {
      const nextSet = ex.sets[end + 1];
      setRest({ seconds: restSeconds, startedAt: Date.now(), label: `Set ${nextSet.setLabel || end + 2}` });
    } else {
      setRest(null);
    }
  }

  // No Add set / Remove set in the Featured workout: the program sets the sets.

  // ── Save as a real workout (queued per day; waits offline, sends on reconnect) ──
  const buildSaveBody = () => {
    const allEntries = [];
    for (const ex of exercisesWithExtras) {
      const rows = entries[ex.key] || [];
      ex.sets.forEach((s, i) => {
        const done = completedSets.has(`${ex.key}-${i}`);
        const src = s.subRow ? { ...rows[i], weight: rows[i - 1]?.weight } : rows[i];
        allEntries.push({
          exerciseName: ex.name,
          setNumber: s.setNumber,
          weight: Number(src?.weight) || 0,
          reps: Number(src?.reps) || 0,
          ...(src?.cardioMetric || (src?.cardioValue !== undefined && src?.cardioValue !== '') ? {
            cardioMetric: src?.cardioMetric || 'time',
            cardioValue: Number(src?.cardioValue) || null,
          } : {}),
          isCompleted: done,
          setType: s.setType || ex.setType || 'straight',
        });
      });
    }
    const leftover = leftoverRef.current || { entries: [], exercises: [] };
    allEntries.push(...leftover.entries);
    const workoutData = {
      name: workout.templateName,
      program: 'wills_hypertrophy',
      exercises: [...exercisesWithExtras.map((ex) => ({
        name: ex.name,
        setType: ex.setType,
        ...(ex.technique ? { technique: ex.technique } : {}),
        ...(ex.supersetLabel ? { supersetLabel: ex.supersetLabel } : {}),
        ...(ex.programNotes ? { programNotes: ex.programNotes } : {}),
        sets: ex.sets.map((s, i) => ({
          setNumber: s.setNumber,
          plannedReps: s.plannedReps ?? 0,
          suggestedWeight: Number((entries[ex.key] || [])[s.subRow ? i - 1 : i]?.weight) || 0,
          setType: s.setType || ex.setType || 'straight',
          ...(s.setLabel ? { setLabel: s.setLabel } : {}),
          ...(s.targetText ? { targetText: s.targetText } : {}),
          ...(s.restSeconds ? { restSeconds: s.restSeconds } : {}),
        })),
      })), ...leftover.exercises],
    };
    return { templateId: Number(templateId), date: sessionDate, entries: allEntries, notes, workoutData, confirmOverwrite: true };
  };
  const hasAnything = completedSets.size > 0
    || Object.values(entries).some((rows) => (rows || []).some((r) => r && (r.weight !== '' && r.weight != null || r.reps !== '' && r.reps != null)));
  // Every edit is kept on this phone at once and sent 1.2 s after the last one, or
  // straight away when the user leaves the workout or the app.
  const saveTimerRef = useRef(null);
  const unsentRef = useRef(null); // the body waiting to be sent
  const flushSave = () => {
    clearTimeout(saveTimerRef.current);
    const body = unsentRef.current;
    if (!body) return;
    unsentRef.current = null;
    startMutation(queryClient, { mutationKey: SAVE_SESSION, scope: sessionScope(body.templateId, body.date) }, { body })
      .catch((err) => showToast(err?.message || 'Could not save your sets.', 'error'));
  };
  useEffect(() => {
    if (!editVersion || !templateId || restoredFor.current !== `${templateId}:${sessionDate}`) return;
    const body = buildSaveBody();
    try { localStorage.setItem(backupKey, JSON.stringify({ body })); } catch {}
    unsentRef.current = body;
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(flushSave, 1200);
  }, [editVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => flushSave(), [templateId, sessionDate]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') flushSave(); };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function showLocked() {
    showToast('Tap Undo Completion at the top to edit this session.');
  }

  async function undoCompletion() {
    try {
      if (!cancelPendingComplete(queryClient, templateId, sessionDate)) {
        await startMutation(queryClient, { mutationKey: COMPLETE_SESSION, scope: sessionScope(templateId, sessionDate) }, { templateId: Number(templateId), date: sessionDate, completed: false });
      }
      setIsCompleted(false);
    } catch (err) {
      showToast(err?.message || "Couldn't update your workout. Try again in a moment.", 'error');
    }
  }

  const [pendingVerse, setPendingVerse] = useState(null);
  // Continue, on the Workout Complete card. Replaces this page, so Back from
  // Progress doesn't start the workout again.
  function continueToProgress() {
    navigate('/progress', { replace: true });
  }

  async function completeWorkout() {
    if (isCompleted) { setShowSummary(true); return; }
    if (!hasAnything) {
      showToast('Log at least one set before completing your workout.', 'error');
      return;
    }
    clearTimeout(saveTimerRef.current);
    unsentRef.current = null; // the save below has it
    let queued = false;
    if (templateId) {
      try {
        const scope = sessionScope(templateId, sessionDate);
        await startMutation(queryClient, { mutationKey: SAVE_SESSION, scope }, { body: buildSaveBody() });
        const result = await startMutation(queryClient, { mutationKey: COMPLETE_SESSION, scope }, { templateId: Number(templateId), date: sessionDate, completed: true });
        queued = result.outcome === 'queued';
      } catch (err) {
        showToast(err?.message || 'Could not save the workout.', 'error');
        return; // not saved, so don't show it as complete
      }
    }
    clearInterval(timerRef.current);
    writeTimer(timerKey(templateId, sessionDate), null);
    setIsCompleted(true);
    setTimerFloating(false);
    setRest(null);
    if (navigator.vibrate) navigator.vibrate([50, 30, 50, 30, 100]);
    setShowSummary(true);
    if (queued) {
      showToast("You're offline — workout marked complete on this phone. It'll sync when you're back online.");
    } else if (localStorage.getItem('wf-bible-verses') !== 'off') {
      // Every 5th workout: a Bible verse after the summary, as in a regular session.
      api('/sessions/completed')
        .then((list) => { if (list?.length > 0 && list.length % 5 === 0) setPendingVerse(pickNextVerse().verse); })
        .catch(() => {});
    }
    track('workout_session_completed', {
      program: 'wills_hypertrophy',
      week: selectedWeek,
      day: selectedDay,
      elapsedSeconds: elapsed,
      completedSets: completedSets.size,
      source: 'featured',
    });
  }

  // Before paint, so the overview doesn't flash first. A day with no exercises
  // yet stays on the overview ("Coming Soon").
  const dayLoaded = !templateId || loadedDay === `${templateId}:${sessionDate}`;
  useLayoutEffect(() => {
    if (!autoStart || !programData || !selectedDay || !dayLoaded) return;
    setAutoStart(false);
    if (totalExercises > 0) startGuided();
  }, [autoStart, programData, selectedDay, totalExercises, dayLoaded]); // eslint-disable-line react-hooks/exhaustive-deps

  // Start Guided Workout. A finished or already started workout opens straight
  // away; one scheduled for another day asks first.
  function startGuided() {
    if (isCompleted || timerStarted) {
      setCurrentIdx(0);
      window.scrollTo({ top: 0, behavior: 'instant' });
    } else if (arrivedWithDay.current && sessionDate !== todayLocal()) {
      setShowDateConfirm(true);
    } else {
      setShowIntro(true);
    }
  }

  // The quote intro, then the first exercise.
  useEffect(() => {
    if (!showIntro) return undefined;
    const t = setTimeout(() => {
      setShowIntro(false);
      setCurrentIdx(0);
      startTimer();
    }, INTRO_MS);
    return () => clearTimeout(t);
  }, [showIntro]);

  function goNext() {
    if (currentIdx < totalExercises - 1) {
      setHighlightNext(false);
      setRest(null);
      setCurrentIdx(currentIdx + 1);
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }

  function goBack() {
    // Opened from the calendar or a scheduled day: back to where it was opened.
    if (navState.date && location.key !== 'default') { navigate(-1); return; }
    navigate('/app', { state: { openSection: 'featured' } });
  }

  function goPrev() {
    setRest(null);
    if (currentIdx > 0) {
      setCurrentIdx(currentIdx - 1);
      window.scrollTo({ top: 0, behavior: 'instant' });
    } else if (currentIdx === 0) {
      // A scheduled day skipped the overview, so Back leaves the workout.
      if (arrivedWithDay.current) { goBack(); return; }
      setCurrentIdx(-1);
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }

  const progressPct = totalExercises > 0 ? Math.round(((currentIdx + 1) / totalExercises) * 100) : 0;

  if (!programData) {
    return (
      <div className="min-h-screen bg-black flex flex-col items-center justify-center gap-4 px-6 text-center">
        {loadError ? (
          <>
            <p className="text-sm text-white/60">{loadError}</p>
            <button onClick={goBack} className="text-wf-red text-sm font-medium">Back</button>
          </>
        ) : (
          <div className="w-8 h-8 rounded-full border-2 border-white/10 border-t-wf-red animate-spin" aria-label="Loading" />
        )}
      </div>
    );
  }

  // WEEK LIST VIEW — all 8 weeks of Phase 1 (Nike style)
  if (!selectedWeek) {
    return (
      <div className="min-h-screen pb-44" style={{ background: 'linear-gradient(180deg, #1a1a1a 0%, #0d0d0d 40%, #111 70%, #0a0a0a 100%)' }}>
        {programStartBar}
        {/* Ambient spotlight */}
        <div className="fixed top-0 left-1/2 -translate-x-1/2 w-[min(600px,90vw)] h-[min(600px,90vw)] pointer-events-none z-0" style={{ background: 'radial-gradient(circle, rgba(255,255,255,0.03) 0%, transparent 60%)', filter: 'blur(40px)' }} />

        <div className="relative z-10 px-5 pt-6 pb-2">
          <button onClick={goBack} className="flex items-center gap-1 text-white/50 text-sm font-medium active:opacity-70">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
            </svg>
            Back
          </button>
        </div>

        <div className="relative z-10 px-5">
          {/* Program header — eyebrow + title styled to match the
              Parallax Animation test page (/test/parallax). The title
              uses the right-to-left shimmer (.replab-title-shimmer). */}
          <div style={{ marginBottom: '24px' }}>
            <p className="text-[10px] uppercase font-light text-white/60 mb-2" style={{ letterSpacing: '0.5em' }}>
              Featured Program
            </p>
            <h1
              className="font-black tracking-tight replab-title-shimmer"
              style={{
                fontFamily: 'system-ui',
                fontSize: 'clamp(40px, 11vw, 96px)',
                lineHeight: '0.85',
                letterSpacing: '-0.04em',
                marginBottom: '12px',
              }}
            >
              WILL'S<br />HYPERTROPHY<br />PROGRAM
            </h1>
            <p className="text-[13px] text-white/35 font-light">
              {PROGRAM.description}
            </p>
            <div className="h-px bg-white/10 my-4" />
            <p className="text-[13px] text-white/50 font-light leading-relaxed">
              Phase 1 is 8 weeks of the same six workouts: Chest, Biceps / Traps / Rear Delts, Quads, Triceps / Shoulders, Back and Hamstrings, then a rest day. Week 1 sets your baseline. From Week 2 on, each set's goal is your best so far in this program, so you aim to beat it by adding weight or reps.
            </p>
            <button
              onClick={() => navigate('/app', { state: { openSection: 'featured', beginFeatured: true } })}
              className="active:scale-[0.97] transition-all mt-5 w-full"
              style={{
                padding: '12px', borderRadius: '100px', border: 'none',
                background: 'linear-gradient(135deg, #fff 0%, #e0e0e0 100%)',
                color: '#000', fontSize: '10px', fontWeight: 700, cursor: 'pointer',
                letterSpacing: '1.5px', textTransform: 'uppercase',
              }}
            >
              Add Program to Calendar
            </button>
            <button
              onClick={() => {
                try {
                  exportProgramPDF({
                    program: PROGRAM,
                    workouts: Object.fromEntries(Object.entries(WORKOUTS).map(([k, w]) => [k, { ...w, exercises: w.exercises.map((e) => ({ ...e, description: e.how })) }])),
                    weeklySchedule: WEEKLY_SCHEDULE,
                  });
                } catch (err) {
                  showToast(err.message || 'Failed to export PDF.', 'error');
                }
              }}
              className="active:scale-[0.97] transition-all mt-5 flex items-center gap-2"
              style={{
                padding: '10px 20px', borderRadius: '100px',
                border: '1px solid rgba(255,255,255,0.25)',
                background: 'rgba(255,255,255,0.05)',
                color: 'white', fontSize: '10px', fontWeight: 700, cursor: 'pointer',
                letterSpacing: '2px', textTransform: 'uppercase',
              }}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                <polyline points="7 10 12 15 17 10"/>
                <line x1="12" y1="15" x2="12" y2="3"/>
              </svg>
              Download PDF
            </button>
          </div>

          {/* Week cards — Nike accordion style */}
          <div className="space-y-3">
            {Array.from({ length: PROGRAM.totalWeeks }, (_, i) => i + 1).map((week) => {
              const weightBonus = 0;
              const isExpanded = expandedWeek === week;
              return (
                <div
                  key={week}
                  className="fade-slide-up"
                  style={{
                    animationDelay: `${Math.min(week * 40, 400)}ms`,
                    background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                    borderRadius: '2px',
                    boxShadow: '0 8px 30px rgba(0,0,0,0.4), 0 2px 8px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.04)',
                    position: 'relative',
                    overflow: 'hidden',
                  }}
                >
                  {/* Header — tap to expand/collapse */}
                  <div
                    onClick={() => setExpandedWeek(isExpanded ? null : week)}
                    className="cursor-pointer active:scale-[0.98] transition-transform"
                    style={{ padding: '16px 20px', position: 'relative', zIndex: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
                  >
                    <div>
                      <div className="text-[18px] font-black text-white tracking-tight" style={{ fontFamily: 'system-ui' }}>
                        WEEK {week}
                      </div>
                      <div className="text-[11px] text-white/25 font-light mt-1">
                        {PROGRAM.daysPerWeek.map(d => WORKOUTS[d]?.name).filter(Boolean).join(' · ') || 'Coming soon'}
                      </div>
                    </div>
                    <svg className="w-4 h-4 shrink-0 transition-transform duration-200" style={{ color: 'rgba(255,255,255,0.2)', transform: isExpanded ? 'rotate(90deg)' : 'none' }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                    </svg>
                  </div>
                  {/* Expanded day list */}
                  {isExpanded && (
                    <div style={{ position: 'relative', zIndex: 1, padding: '0 20px 16px' }}>
                      <div className="h-px bg-white/5 mb-3" />

                      {/* Go to week button — pill style */}
                      <button
                        onClick={() => { setSelectedWeek(week); setExpandedWeek(null); setExpandedDay(null); window.scrollTo({ top: 0, behavior: 'instant' }); }}
                        className="active:scale-[0.97] transition-all w-full mb-4"
                        style={{
                          padding: '10px', borderRadius: '100px', border: 'none',
                          background: 'linear-gradient(135deg, #fff 0%, #e0e0e0 100%)',
                          color: '#000', fontSize: '10px', fontWeight: 700, cursor: 'pointer',
                          letterSpacing: '1.5px', textTransform: 'uppercase',
                          boxShadow: '0 4px 15px rgba(255,255,255,0.08)',
                        }}
                      >
                        Go to Week {week}
                      </button>

                      {PROGRAM.daysPerWeek.map((dayKey, dayIdx) => {
                        const dayExpanded = expandedDay === `${week}-${dayIdx}`;
                        const dayWorkout = resolveWorkout(week, dayKey);
                        return (
                          <div key={dayKey}>
                            {/* Day header — tap to expand exercises */}
                            <div
                              onClick={() => setExpandedDay(dayExpanded ? null : `${week}-${dayIdx}`)}
                              className="cursor-pointer active:opacity-70 transition-opacity"
                              style={{
                                padding: '10px 0',
                                borderBottom: '1px solid rgba(255,255,255,0.04)',
                                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                <span className="text-[11px] font-black w-5" style={{ color: 'rgba(239,68,68,0.5)' }}>{String(dayIdx + 1).padStart(2, '0')}</span>
                                <div>
                                  <div className="text-[10px] text-white/20 font-light">Day {dayIdx + 1}</div>
                                  <div className="text-[13px] font-semibold text-white mt-0.5">
                                    {dayWorkout.name} <span className="text-white/25 font-light">· {dayWorkout.exercises.length} exercises · {dayWorkout.exercises.reduce((s, ex) => s + ex.sets.length, 0)} sets</span>
                                  </div>
                                </div>
                              </div>
                              <svg className="w-4 h-4 transition-transform duration-200" style={{ color: 'rgba(255,255,255,0.15)', transform: dayExpanded ? 'rotate(90deg)' : 'none' }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                              </svg>
                            </div>
                            {/* Expanded exercise list */}
                            {dayExpanded && dayWorkout.exercises.length > 0 && (
                              <div style={{ padding: '8px 0 4px 36px' }}>
                                {dayWorkout.exercises.map((ex, exIdx) => (
                                  <div key={exIdx} className="flex items-center gap-3 py-1.5" style={{ borderBottom: exIdx < dayWorkout.exercises.length - 1 ? '1px solid rgba(255,255,255,0.03)' : 'none' }}>
                                    <span className="text-[10px] font-black w-4 text-center" style={{ color: 'rgba(239,68,68,0.4)' }}>{exIdx + 1}</span>
                                    <div>
                                      <div className="text-[12px] text-white/60 font-light">{ex.name}</div>
                                      <div className="text-[10px] text-white/20 font-light mt-0.5">
                                        {ex.sets.length} sets{ex.setType && ex.setType !== 'straight' ? ` · ${ex.setType.replace('_', ' ')}` : ''}
                                      </div>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                            {dayExpanded && dayWorkout.exercises.length === 0 && (
                              <div className="text-[11px] text-white/20 font-light" style={{ padding: '8px 0 4px 36px' }}>Coming soon</div>
                            )}
                            {dayExpanded && (
                              <div className="flex justify-end py-2">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (dayWorkout.exercises.length > 0) {
                                      openDay(week, dayKey);
                                    }
                                  }}
                                  disabled={dayWorkout.exercises.length === 0}
                                  className="active:scale-[0.95] transition-all"
                                  style={{
                                    padding: '8px 20px', borderRadius: '100px',
                                    fontSize: '9px', fontWeight: 600, letterSpacing: '1.5px', textTransform: 'uppercase',
                                    cursor: dayWorkout.exercises.length > 0 ? 'pointer' : 'not-allowed',
                                    background: dayWorkout.exercises.length > 0 ? 'transparent' : 'rgba(255,255,255,0.03)',
                                    border: dayWorkout.exercises.length > 0 ? '1px solid rgba(255,255,255,0.3)' : '1px solid rgba(255,255,255,0.06)',
                                    color: dayWorkout.exercises.length > 0 ? 'rgba(255,255,255,0.7)' : 'rgba(255,255,255,0.15)',
                                  }}
                                >
                                  Begin Workout
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {/* Rest day */}
                      <div style={{
                        padding: '10px 0',
                        borderBottom: '1px solid rgba(255,255,255,0.04)',
                        display: 'flex', alignItems: 'center', gap: '12px',
                      }}>
                        <span className="text-[11px] font-black w-5 text-center text-white/10">07</span>
                        <div>
                          <div className="text-[10px] text-white/15 font-light">Day 7</div>
                          <div className="text-[13px] font-semibold text-white/20 mt-0.5">Rest</div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // DAY LIST VIEW — shows the 6 workouts for the selected week
  if (selectedWeek && !selectedDay) {
    const weightBonus = 0;
    return (
      <div className="min-h-screen pb-44" style={{ background: 'linear-gradient(180deg, #1a1a1a 0%, #0d0d0d 40%, #111 70%, #0a0a0a 100%)' }}>
        {programStartBar}
        {/* Ambient spotlight */}
        <div className="fixed top-0 left-1/2 -translate-x-1/2 w-[min(600px,90vw)] h-[min(600px,90vw)] pointer-events-none z-0" style={{ background: 'radial-gradient(circle, rgba(255,255,255,0.03) 0%, transparent 60%)', filter: 'blur(40px)' }} />

        <div className="relative z-10 px-5 pt-6 pb-2">
          <button onClick={() => {
            if (arrivedWithWeek.current) {
              goBack();
            } else {
              setSelectedWeek(null);
              window.scrollTo({ top: 0, behavior: 'instant' });
            }
          }} className="flex items-center gap-1 text-white/50 text-sm font-medium active:opacity-70">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
            </svg>
            {arrivedWithWeek.current ? 'Back' : 'All Weeks'}
          </button>
        </div>

        <div className="relative z-10 px-5">
          <div style={{ marginBottom: '24px' }}>
            <p className="text-[10px] uppercase font-light text-white/60 mb-2" style={{ letterSpacing: '0.5em' }}>
              Week {selectedWeek} of {PROGRAM.totalWeeks}
            </p>
            <h1
              className="font-black tracking-tight replab-title-shimmer"
              style={{
                fontFamily: 'system-ui',
                fontSize: 'clamp(40px, 11vw, 96px)',
                lineHeight: '0.85',
                letterSpacing: '-0.04em',
                marginBottom: '12px',
              }}
            >
              WILL'S<br />HYPERTROPHY<br />PROGRAM
            </h1>
            {weightBonus > 0 && (
              <p className="text-[12px] text-white/35 font-light">
                +{weightBonus} lbs progressive overload this week
              </p>
            )}
          </div>

          <div className="space-y-3">
            {PROGRAM.daysPerWeek.map((dayKey, i) => {
              const dayWorkout = resolveWorkout(selectedWeek, dayKey);
              const hasExercises = dayWorkout.exercises.length > 0;
              return (
                <div
                  key={dayKey}
                  onClick={() => {
                    if (hasExercises) openDay(selectedWeek, dayKey);
                  }}
                  className={`fade-slide-up ${hasExercises ? 'cursor-pointer active:scale-[0.98]' : 'opacity-50'} transition-transform`}
                  style={{
                    animationDelay: `${i * 60}ms`,
                    background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                    borderRadius: '2px',
                    padding: '16px 20px',
                    boxShadow: '0 8px 30px rgba(0,0,0,0.4), 0 2px 8px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.04)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                      <span className="text-[11px] font-black w-5 text-center" style={{ color: 'rgba(239,68,68,0.5)' }}>
                        {String(i + 1).padStart(2, '0')}
                      </span>
                      <div>
                        <div className="text-[10px] text-white/20 font-light">Day {i + 1}</div>
                        <div className="text-[14px] font-semibold text-white mt-0.5">
                          {dayWorkout.name}
                          <span className="text-white/25 font-light">
                            {hasExercises ? ` · ${dayWorkout.exercises.length} exercises` : ' · Coming soon'}
                          </span>
                        </div>
                      </div>
                    </div>
                    {hasExercises ? (
                      <svg className="w-4 h-4 shrink-0" style={{ color: 'rgba(255,255,255,0.2)' }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                      </svg>
                    ) : (
                      <span style={{ fontSize: '9px', color: 'rgba(255,255,255,0.25)', letterSpacing: '2px', textTransform: 'uppercase', fontWeight: 600 }}>Soon</span>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Rest day */}
            <div className="fade-slide-up" style={{
              animationDelay: `${PROGRAM.daysPerWeek.length * 60}ms`,
              background: 'linear-gradient(160deg, #1a1a1a 0%, #0f0f0f 100%)',
              borderRadius: '2px',
              padding: '16px 20px',
              boxShadow: '0 8px 30px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.02)',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                <span className="text-[11px] font-black w-5 text-center text-white/10">07</span>
                <div>
                  <div className="text-[10px] text-white/15 font-light">Day 7</div>
                  <div className="text-[14px] font-semibold text-white/20 mt-0.5">Rest</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Opened from a scheduled day: wait for its saved sets, then start (above).
  if (autoStart && selectedDay) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center">
        <div className="w-8 h-8 rounded-full border-2 border-white/10 border-t-wf-red animate-spin" aria-label="Loading" />
      </div>
    );
  }

  // EXERCISE OVERVIEW — shows exercise list for the selected day's workout
  if (selectedDay && currentIdx === -1) {
    return (
      <div className="min-h-screen pb-44" style={{ background: 'linear-gradient(180deg, #2a2a2a 0%, #1a1a1a 35%, #111 70%, #0a0a0a 100%)' }}>
        {totalExercises > 0 && (
          <StartBar
            label="Start Guided Workout"
            onClick={() => {
              // Left open since an earlier day with nothing logged: it's today's workout.
              if (!arrivedWithDay.current && !hasAnything && sessionDate !== todayLocal()) {
                setSessionDate(todayLocal());
                setShowIntro(true);
                return;
              }
              startGuided();
            }}
          />
        )}
        <DateConfirmModal
          open={showDateConfirm}
          date={sessionDate}
          onStart={() => { setShowDateConfirm(false); setShowIntro(true); }}
          onCancel={() => setShowDateConfirm(false)}
        />
        {/* Intro animation — plays when user taps Start Guided Workout, then fades to first exercise */}
        {showIntro && (
          <>
            <style>{`
              @keyframes lockInFade {
                0% { opacity: 0; transform: scale(0.94); }
                17% { opacity: 1; transform: scale(1); }
                83% { opacity: 1; transform: scale(1); }
                100% { opacity: 0; transform: scale(1.03); }
              }
            `}</style>
            <div
              className="fixed inset-0 z-50 flex items-center justify-center pointer-events-none"
              style={{
                background: 'linear-gradient(180deg, #2a2a2a 0%, #1a1a1a 35%, #111 70%, #0a0a0a 100%)',
                animation: `lockInFade ${INTRO_MS}ms ease forwards`,
              }}
            >
              <h1
                className="px-8 max-w-[420px] text-[34px] font-black text-white leading-[1.05] tracking-tight text-center uppercase"
                style={{ fontFamily: 'system-ui', textShadow: '0 4px 30px rgba(0,0,0,0.5)' }}
              >
                To get what others don't,<br/>you must do what others won't.
              </h1>
            </div>
          </>
        )}
        {/* Ambient spotlight */}
        <div className="fixed top-0 left-1/2 -translate-x-1/2 w-[min(600px,90vw)] h-[min(600px,90vw)] pointer-events-none z-0" style={{ background: 'radial-gradient(circle, rgba(255,255,255,0.04) 0%, transparent 60%)', filter: 'blur(40px)' }} />

        <div className="relative z-10 px-5 pt-6 pb-2">
          <button onClick={() => {
            if (arrivedWithDay.current) {
              goBack();
            } else {
              setSelectedDay(null);
              window.scrollTo({ top: 0, behavior: 'instant' });
            }
          }} className="flex items-center gap-1 text-white/50 text-sm font-medium active:opacity-70">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
            </svg>
            {arrivedWithDay.current ? 'Back' : `Week ${selectedWeek}`}
          </button>
        </div>

        {/* Nike-style hero */}
        <div className="relative z-10 px-5 pt-4 pb-8">
          <div className="absolute -top-10 -left-10 w-[300px] h-[300px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.06) 0%, transparent 70%)', filter: 'blur(60px)' }} />
          <p className="text-[11px] text-white/35 uppercase tracking-[0.3em] font-light mb-2">
            {workout.name}
          </p>
          <p className="text-[13px] text-white/40 font-light tracking-[0.15em] uppercase">
            Week {selectedWeek} · Day {PROGRAM.daysPerWeek.indexOf(selectedDay) + 1}
          </p>
        </div>

        <div className="relative z-10 px-5">

          {/* Workout header card — Nike style */}
          <div style={{
            background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
            borderRadius: '2px',
            padding: '20px',
            boxShadow: '0 8px 30px rgba(0,0,0,0.4), 0 2px 8px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.04)',
            marginBottom: '20px',
          }}>
            <div className="text-[11px] text-white/40 uppercase tracking-[0.25em] font-medium">
              {workout.subtitle}
            </div>
            <div className="h-px bg-white/5 my-4" />
            <p className="text-[13px] text-white/60 leading-relaxed">
              {workout.description}
            </p>
          </div>

          {/* Exercise list — Nike cards */}
          {totalExercises > 0 ? (
            <>
              <p className="text-[10px] text-white/30 uppercase tracking-[0.3em] font-light mb-3">
                {totalExercises} Exercises
              </p>
              <div className="space-y-3">
                {workout.exercises.map((ex, i) => (
                  <div key={i} style={{
                    background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                    borderRadius: '2px',
                    padding: '14px 18px',
                    boxShadow: '0 8px 30px rgba(0,0,0,0.4), 0 2px 8px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.04)',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                      <span className="text-[11px] font-black w-5 text-center" style={{ color: 'rgba(239,68,68,0.5)' }}>
                        {String(i + 1).padStart(2, '0')}
                      </span>
                      <div style={{ flex: 1 }}>
                        <div className="text-[14px] font-semibold text-white">{ex.name}</div>
                        <div className="text-[11px] text-white/25 font-light mt-0.5">
                          {ex.sets.length} sets
                          {ex.setType && ex.setType !== 'straight' && ` · ${ex.setType.replace('_', ' ')}`}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div style={{ textAlign: 'center', padding: '40px 0' }}>
              <div style={{ fontSize: '40px', marginBottom: '12px' }}>🏗️</div>
              <div style={{ fontSize: '15px', fontWeight: 600, color: 'rgba(255,255,255,0.5)', marginBottom: '4px' }}>Coming Soon</div>
              <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.3)' }}>This workout is being built. Check back soon!</div>
            </div>
          )}

        </div>
      </div>
    );
  }

  // Exercise page — "How This One Works", then the session-style card (the
  // real ExerciseCard), then the Up-next card.
  if (!step) return null;
  // Wait for the sets already saved, so typing can't replace them.
  if (restoring) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center">
        <div className="w-8 h-8 rounded-full border-2 border-white/10 border-t-wf-red animate-spin" aria-label="Loading" />
      </div>
    );
  }
  const nextStep = currentIdx < totalExercises - 1 ? steps[currentIdx + 1] : null;
  const prevStep = currentIdx > 0 ? steps[currentIdx - 1] : null;
  const stepTitle = (st) => st.map((e) => e.name).join(' + ');
  const stepLabel = (st) => STEP_LABEL[st[0].technique] || 'Exercise';
  const sectionTitle = SECTION_TITLE[step[0].technique];
  const thisDone = stepDone(step);

  return (
    <div className="min-h-screen bg-black pb-24 relative" ref={containerRef}>
      {/* Dot grid */}
      <div aria-hidden="true" className="fixed inset-0 pointer-events-none" style={{ zIndex: 0, backgroundImage: 'radial-gradient(rgba(255,255,255,0.03) 1px, transparent 1px)', backgroundSize: '28px 28px' }} />

      {/* Top row */}
      <div className="relative px-4 pt-6 mb-2 flex items-center justify-between" style={{ zIndex: 2 }}>
        <button onClick={goPrev} className="flex items-center gap-1 text-wf-red text-sm font-medium active:opacity-70">
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
          </svg>
          {currentIdx > 0 ? 'Previous' : arrivedWithDay.current ? 'Back' : 'Overview'}
        </button>
        <span style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)', letterSpacing: '1px' }}>
          {currentIdx + 1} / {totalExercises}
        </span>
      </div>

      {/* Sticky exercise header */}
      <div className="sticky top-0 z-30 bg-black/90 backdrop-blur-xl" style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
        <div className="px-4 pt-2 pb-2">
          <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
            <div className="h-full rounded-full transition-all duration-500 ease-out" style={{ width: `${progressPct}%`, background: 'linear-gradient(90deg, #ef4444, #f97316)' }} />
          </div>
        </div>
        {/* Day strip — every day follows the same steps */}
        <ol aria-label={`${workout.name} exercises`} style={{ listStyle: 'none', margin: 0, padding: '2px 16px 8px', display: 'flex', gap: 4 }}>
          {steps.map((st, i) => {
            const on = i === currentIdx;
            const done = stepDone(st);
            return (
              <li key={i} aria-current={on ? 'step' : undefined}>
                <button
                  type="button"
                  onClick={() => { setRest(null); setCurrentIdx(i); window.scrollTo({ top: 0, behavior: 'instant' }); }}
                  style={{ display: 'block', width: '100%', background: 'none', border: 'none', padding: '2px 0', cursor: 'pointer', textAlign: 'center', fontSize: 8, fontWeight: on ? 700 : 500, letterSpacing: '0.12em', textTransform: 'uppercase', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: on ? '#ef4444' : done ? 'rgba(255,255,255,0.6)' : 'rgba(255,255,255,0.45)' }}
                >
                  {done ? '✓ ' : ''}{stepLabel(st)}
                </button>
              </li>
            );
          })}
        </ol>
        <div className="px-4 pb-2 flex items-center justify-between">
          <button onClick={goPrev} disabled={currentIdx === 0} aria-label="Previous exercise"
            className={`w-9 h-9 rounded-full flex items-center justify-center active:scale-90 transition-all ${currentIdx === 0 ? 'opacity-20' : ''}`}>
            <svg className="w-5 h-5" style={{ color: 'rgba(239,68,68,0.8)' }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
            </svg>
          </button>
          <div style={{ fontSize: '9px', color: 'rgba(239,68,68,0.8)', letterSpacing: '4px', textTransform: 'uppercase', fontWeight: 700 }}>
            Exercise {currentIdx + 1} of {totalExercises}
          </div>
          <button onClick={goNext} disabled={currentIdx >= totalExercises - 1} aria-label="Next exercise"
            className={`w-9 h-9 rounded-full flex items-center justify-center active:scale-90 transition-all ${currentIdx >= totalExercises - 1 ? 'opacity-20' : ''}`}>
            <svg className="w-5 h-5" style={{ color: 'rgba(239,68,68,0.8)' }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
            </svg>
          </button>
        </div>
        {/* Same section header as a regular workout session */}
        {sectionTitle && (
          <div className="px-4 pb-3">
            <SectionHeaderCard name={sectionTitle} />
          </div>
        )}
        <div className="px-4 pb-3" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <h2 style={{ fontSize: '20px', fontWeight: 800, color: 'white', lineHeight: 1.2, margin: 0 }}>{stepTitle(step)}</h2>
            <div style={{ fontSize: '10px', color: 'rgba(255,255,255,0.5)', marginTop: '2px', letterSpacing: '1px', textTransform: 'uppercase' }}>
              {stepLabel(step)} · {exerciseSummary(exercise)}
            </div>
          </div>
          {timerStarted && !timerFloating && (
            <div className="flex flex-col items-end gap-0.5 shrink-0">
              <span style={{ fontSize: '8px', color: 'rgba(255,255,255,0.45)', letterSpacing: '2px', textTransform: 'uppercase', fontWeight: 600 }}>Workout Time</span>
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-mono-stat font-bold text-wf-gray-400">{formatTime(elapsed)}</span>
                <button onClick={(e) => { e.stopPropagation(); setTimerFloating(true); }} aria-label="Pop out timer" className="p-1 rounded text-wf-gray-500 active:scale-90">
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M13 5H1v14h18v-6M15 3h6m0 0v6m0-6L10 14" />
                  </svg>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="relative px-4 pt-2" style={{ zIndex: 1 }}>
        {isCompleted && (
          <div className="mb-3 space-y-2">
            <button
              onClick={() => setShowSummary(true)}
              className="w-full px-4 py-3 text-left text-[13px] font-bold uppercase text-white active:scale-[0.98] transition-transform"
              style={{ letterSpacing: '0.1em', borderRadius: '2px', borderLeft: '3px solid #ef4444', background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)' }}
            >
              View Workout Summary
            </button>
            <button
              onClick={undoCompletion}
              className="w-full p-3.5 text-[13px] font-bold uppercase active:scale-[0.98] transition-transform"
              style={{ letterSpacing: '0.25em', borderRadius: '2px', border: '1px solid rgba(255,255,255,0.30)', background: 'rgba(255,255,255,0.10)', color: 'rgba(255,255,255,0.85)' }}
            >
              Undo Completion
            </button>
            <p className="text-[11px] font-light leading-relaxed text-center" style={{ color: 'rgba(255,255,255,0.5)' }}>
              Tap Undo Completion to edit the sets and reps in this workout.
            </p>
          </div>
        )}
        {/* Explanation sits between the exercise name and the sets card */}
        <HowItWorks step={step} />

        {/* The sets card — the same card as a regular workout session */}
        <div className={step.length > 1 ? 'mb-3' : ''}>
          {step.map((ex, i) => (
            <ExerciseCard
              key={ex.key}
              exercise={ex}
              exerciseKey={ex.key}
              entries={entries[ex.key]}
              completedSets={completedSets}
              onChange={handleChange}
              onToggleComplete={handleToggleComplete}
              goalOverrides={goalCellsFor(ex, entries[ex.key], restPauseTarget(ex), programBests)}
              note={notes[ex.key] || ''}
              onNoteChange={(_name, value) => { setNotes((prev) => ({ ...prev, [ex.key]: value })); markEdited(); }}
              exerciseNumber={currentIdx + 1}
              supersetPosition={step.length > 1 ? (i === 0 ? 'start' : i === step.length - 1 ? 'end' : 'middle') : null}
              editableAfterCheck={ex.technique === 'ten_by_ten' && !isCompleted}
              inputsLocked={isCompleted}
              onLockedTap={isCompleted ? showLocked : undefined}
              demoOpenByDefault
              aboveNotes={(() => {
                // Finisher: the 2-minute clock sits in the card, above Add Notes.
                const timed = ex.sets.find((s) => s.setTimerSeconds);
                return timed ? <ScoreboardTimer key={`${ex.key}-scoreboard`} duration={timed.setTimerSeconds} startedAt={finisherStarts[ex.key] ?? null} onStart={() => setFinisherStarts((prev) => ({ ...prev, [ex.key]: Date.now() }))} onReset={() => setFinisherStarts((prev) => ({ ...prev, [ex.key]: null }))} goalReps={finisherGoal(entries[ex.key])} /> : null;
              })()}
              renderBeforeSet={ex.technique === 'ten_by_ten' ? (idx) => {
                const restSeconds = ex.sets[idx - 1]?.restSeconds;
                if (!idx || !restSeconds) return null;
                const key = `${ex.key}-${idx}`;
                return (
                  <SetRestRow
                    key={`rest-${key}-${restRows[key] ?? 'wait'}`}
                    seconds={restSeconds}
                    startedAt={restRows[key] ?? null}
                    aboveDone={completedSets.has(`${ex.key}-${idx - 1}`)}
                    onSkip={() => setRestRows((prev) => ({ ...prev, [key]: 'skipped' }))}
                  />
                );
              } : undefined}
            />
          ))}
        </div>

        {/* Rest between sets (10 × 10, pull-ups) */}
        {rest && (
          // Sticks above the bottom nav so it stays in view while logging 10 × 10.
          <div style={{ position: 'sticky', bottom: 'calc(env(safe-area-inset-bottom, 0px) + 84px)', zIndex: 20 }}>
            <CardRestTimer key={rest.startedAt} seconds={rest.seconds} startedAt={rest.startedAt} label={rest.label} onSkip={() => setRest(null)} />
          </div>
        )}

      </div>

      {/* Back link + Up-next card */}
      <div className="relative px-4" style={{ zIndex: 1, padding: '20px 16px 24px' }}>
        {prevStep && (
          <button type="button" onClick={goPrev} style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', padding: '0 2px 10px', color: 'rgba(255,255,255,0.6)', fontSize: 12.5, fontWeight: 500, cursor: 'pointer' }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15.75 19.5L8.25 12l7.5-7.5" /></svg>
            Back to {stepLabel(prevStep)}
          </button>
        )}
        {nextStep ? (
          <UpNextCard number={currentIdx + 2} title={stepTitle(nextStep)} sub={exerciseSummary(nextStep[0])} ready={highlightNext && thisDone} onClick={goNext} />
        ) : (
          <UpNextCard last title={isCompleted ? 'View Workout Summary' : 'Complete Workout'} sub={`${workout.name} · ${formatTime(elapsed)}`} ready={highlightNext && thisDone} onClick={completeWorkout} />
        )}
      </div>

      {/* Bible verse — after the summary on every 5th completed workout */}
      {pendingVerse && !showSummary && (
        <BibleVerseOverlay verse={pendingVerse} onClose={() => { setPendingVerse(null); continueToProgress(); }} />
      )}

      {/* Workout Summary */}
      {showSummary && workout && (() => {
        const workout = { ...baseWorkout, exercises: exercisesWithExtras };
        const completedExercises = workout.exercises.filter((ex) => {
          return ex.sets.some((_, si) => completedSets.has(`${ex.key}-${si}`));
        });
        const totalSetsCompleted = completedSets.size;
        const totalSetsAvailable = workout.exercises.reduce((s, ex) => s + ex.sets.length, 0);
        // completed sets only — planned values that were typed but never
        // checkmarked don't count toward the share-image volume stat.
        const totalVolume = workout.exercises.reduce((vol, ex) => {
          const exEntries = entries[ex.key] || [];
          return vol + exEntries.reduce((sum, e, i) => {
            if (!completedSets.has(`${ex.key}-${i}`)) return sum;
            const w = Number(e.weight) || 0;
            const r = Number(e.reps) || 0;
            return sum + (w > 0 ? w * r : 0);
          }, 0);
        }, 0);

        const shareOpts = {
          workout,
          programName: PROGRAM.name,
          entries,
          completedSets,
          elapsed,
          totalSets: totalSetsAvailable,
          totalVolume,
          formatTime,
          getEntryKey: (_list, ex) => ex.key,
        };

        const openShareMenu = async () => {
          setShowShareMenu(true);
          if (!shareImage) {
            setGeneratingImage(true);
            try {
              const img = await generateSummaryImage(shareOpts);
              setShareImage(img);
            } catch (err) {
              if (import.meta.env.DEV) console.error('Failed to generate share image:', err);
            }
            setGeneratingImage(false);
          }
        };

        const handleShareImage = async () => {
          if (!shareImage) return;
          try {
            const blob = dataURLtoBlob(shareImage);
            const file = new File([blob], 'workout-summary.png', { type: 'image/png' });
            if (navigator.share && navigator.canShare?.({ files: [file] })) {
              await navigator.share({ files: [file], text: 'Check out my workout!' });
              return;
            }
          } catch {}
          // Fallback: download
          const link = document.createElement('a');
          link.download = 'workout-summary.png';
          link.href = shareImage;
          link.click();
        };

        const handleSaveImage = async () => {
          if (!shareImage) return;
          try {
            const blob = dataURLtoBlob(shareImage);
            const file = new File([blob], 'workout-summary.png', { type: 'image/png' });
            if (navigator.share && navigator.canShare?.({ files: [file] })) {
              await navigator.share({ files: [file] });
              return;
            }
          } catch {}
          const link = document.createElement('a');
          link.download = 'workout-summary.png';
          link.href = shareImage;
          link.click();
        };

        const handleShareText = async () => {
          const text = composeShareText(shareOpts);
          if (navigator.share) {
            try { await navigator.share({ text }); } catch {}
          } else {
            try { await navigator.clipboard.writeText(text); showToast('Copied to clipboard!'); } catch {}
          }
        };

        const saveAsTemplate = async () => {
          if (savingTemplate || savedAsTemplate) return;
          setSavingTemplate(true);
          try {
            const today = new Date();
            const dateLabel = today.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
            const name = `${workout.name} - ${dateLabel}`;
            const templateExercises = workout.exercises.filter((ex) => !ex.isSectionHeader).map((ex) => {
              const exEntries = entries[ex.key] || [];
              return {
                name: ex.name,
                setType: ex.setType || 'straight',
                sets: ex.sets.map((set, idx) => ({
                  reps: Number(exEntries[idx]?.reps) || set.plannedReps || 10,
                  weight: Number(exEntries[idx]?.weight) || Number(set.suggestedWeight) || 0,
                })),
              };
            });
            await api('/templates', {
              method: 'POST',
              body: JSON.stringify({ name, description: '', exercises: templateExercises }),
            });
            setSavedAsTemplate(true);
          } catch (err) {
            if (import.meta.env.DEV) console.error('Failed to save template:', err);
          } finally {
            setSavingTemplate(false);
          }
        };

        return (
          <div className="fixed inset-0 z-[200] overflow-y-auto" style={{ background: 'rgba(0,0,0,0.92)', backdropFilter: 'blur(8px)' }}>
            {/* Confetti canvas */}
            <canvas ref={confettiRef} className="fixed inset-0 pointer-events-none" style={{ zIndex: 201 }} />

            <div className="min-h-full flex items-center justify-center px-4 py-6 relative" style={{ zIndex: 202 }}>
              <div className="w-full max-w-sm relative">
                {/* Ambient spotlight */}
                <div className="absolute -top-20 left-1/2 -translate-x-1/2 w-[min(500px,90vw)] h-[min(500px,90vw)] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />

                <div style={{
                  position: 'relative',
                  background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                  borderRadius: '2px',
                  padding: '32px 24px',
                  boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
                  overflow: 'hidden',
                }}>
                  {/* Red accent strip */}
                  <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: '3px', background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25))' }} />

                  {/* Top action row: share icon */}
                  <div className="flex justify-end" style={{ marginTop: '-8px', marginBottom: '8px' }}>
                    <button
                      onClick={openShareMenu}
                      className="w-9 h-9 rounded-full bg-white/10 flex items-center justify-center text-white/60 active:scale-90 transition-all"
                      title="Share workout summary"
                    >
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M7.217 10.907a2.25 2.25 0 100 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186l9.566-5.314m-9.566 7.5l9.566 5.314m0 0a2.25 2.25 0 103.935 2.186 2.25 2.25 0 00-3.935-2.186zm0-12.814a2.25 2.25 0 103.933-2.185 2.25 2.25 0 00-3.933 2.185z" />
                      </svg>
                    </button>
                  </div>

                  {/* Header */}
                  <div style={{ textAlign: 'center', marginBottom: '28px' }}>
                    <p className="text-[10px] uppercase font-light mb-2" style={{ color: 'rgba(239,68,68,0.6)', letterSpacing: '0.3em' }}>
                      Complete
                    </p>
                    <h2 className="font-black tracking-tight mb-2" style={{ fontSize: '28px', fontFamily: 'system-ui', color: 'white', lineHeight: '0.95' }}>
                      WORKOUT COMPLETE
                    </h2>
                    <p className="text-[12px] font-light" style={{ color: 'rgba(255,255,255,0.4)' }}>
                      {workout.name} · Week {selectedWeek}
                    </p>
                  </div>

                  {/* Stats grid — Nike cards */}
                  <div className="grid grid-cols-2 gap-3" style={{ marginBottom: '24px' }}>
                    {[
                      { value: formatTime(elapsed), label: 'Duration' },
                      { value: `${totalSetsCompleted}/${totalSetsAvailable}`, label: 'Sets' },
                      { value: completedExercises.length, label: 'Exercises' },
                      { value: totalVolume.toLocaleString(), label: 'Volume (lbs)' },
                    ].map((stat, i) => (
                      <div key={i} style={{
                        background: 'rgba(255,255,255,0.03)',
                        borderRadius: '2px',
                        padding: '16px 10px',
                        textAlign: 'center',
                        border: '1px solid rgba(255,255,255,0.05)',
                      }}>
                        <div style={{ fontSize: '24px', fontWeight: 900, color: 'white', fontFamily: 'system-ui', fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.5px', lineHeight: 1 }}>
                          {stat.value}
                        </div>
                        <div className="uppercase font-light" style={{ fontSize: '8px', color: 'rgba(239,68,68,0.5)', letterSpacing: '0.25em', marginTop: '6px' }}>
                          {stat.label}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Exercise breakdown */}
                  <div style={{ marginBottom: '24px' }}>
                    <p className="uppercase font-light" style={{ fontSize: '9px', color: 'rgba(255,255,255,0.3)', letterSpacing: '0.3em', marginBottom: '10px' }}>
                      Exercises
                    </p>
                    {workout.exercises.map((ex, i) => {
                      const exCompleted = ex.sets.filter((_, si) => completedSets.has(`${ex.key}-${si}`)).length;
                      const allDone = exCompleted === ex.sets.length;
                      return (
                        <div key={i} className="flex items-center gap-3" style={{ padding: '10px 0', borderBottom: i < workout.exercises.length - 1 ? '1px solid rgba(255,255,255,0.04)' : 'none' }}>
                          <span className="font-black" style={{ fontSize: '11px', color: 'rgba(239,68,68,0.5)', width: '20px' }}>
                            {String(i + 1).padStart(2, '0')}
                          </span>
                          <span className="flex-1 font-light truncate" style={{ fontSize: '13px', color: 'rgba(255,255,255,0.6)' }}>
                            {ex.name}
                          </span>
                          <span className="font-bold tabular-nums" style={{ fontSize: '11px', color: allDone ? '#22c55e' : 'rgba(255,255,255,0.3)' }}>
                            {exCompleted}/{ex.sets.length}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Save as Template */}
                  <button
                    onClick={saveAsTemplate}
                    disabled={savingTemplate || savedAsTemplate}
                    className="active:bg-white/10 transition-colors"
                    style={{
                      width: '100%',
                      padding: '14px',
                      marginBottom: '10px',
                      borderRadius: '100px',
                      border: '1px solid rgba(255,255,255,0.2)',
                      background: 'transparent',
                      color: savedAsTemplate ? '#22c55e' : 'rgba(255,255,255,0.6)',
                      fontSize: '11px',
                      fontWeight: 600,
                      letterSpacing: '0.2em',
                      textTransform: 'uppercase',
                      cursor: savingTemplate || savedAsTemplate ? 'default' : 'pointer',
                      opacity: savingTemplate ? 0.6 : 1,
                    }}
                  >
                    {savingTemplate ? 'Saving…' : savedAsTemplate ? 'Saved as Template \u2713' : 'Save as Template'}
                  </button>

                  {/* Continue — Nike pill button */}
                  <button
                    onClick={() => {
                      setShowSummary(false);
                      if (!pendingVerse) continueToProgress(); // else when the verse closes
                    }}
                    className="active:bg-white/10 transition-colors"
                    style={{
                      width: '100%',
                      padding: '14px',
                      borderRadius: '100px',
                      border: '1px solid rgba(255,255,255,0.7)',
                      background: 'transparent',
                      color: 'white',
                      fontSize: '11px',
                      fontWeight: 600,
                      letterSpacing: '0.2em',
                      textTransform: 'uppercase',
                      cursor: 'pointer',
                      boxShadow: '0 4px 15px rgba(0,0,0,0.3)',
                    }}
                  >
                    Continue
                  </button>
                </div>
              </div>
            </div>

            {/* Share menu bottom sheet */}
            {showShareMenu && (
              <div
                className="fixed inset-0 flex flex-col"
                style={{ zIndex: 210 }}
                onClick={() => setShowShareMenu(false)}
                role="dialog"
                aria-modal="true"
                aria-labelledby="featured-share-title"
              >
                <div className="absolute inset-0 bg-black/60" />
                <div ref={shareMenuTrapRef} className="relative flex-1 flex flex-col mt-12 bg-wf-gray-900 rounded-t-2xl shadow-2xl animate-drop-down overflow-hidden" onClick={(e) => e.stopPropagation()}>
                  <div className="shrink-0 pt-3 pb-2 px-5">
                    <div className="w-10 h-1 bg-white/20 rounded-full mx-auto mb-3" />
                    <h3 id="featured-share-title" className="text-lg font-black text-white">Share Workout</h3>
                  </div>
                  <div className="flex-1 overflow-y-auto px-5 pb-24">
                    {generatingImage && (
                      <div className="mb-4 rounded-xl border border-white/10 p-8 flex items-center justify-center">
                        <div className="w-6 h-6 border-2 border-white/20 border-t-white rounded-full animate-spin" />
                        <span className="text-sm text-wf-gray-400 ml-3">Generating image...</span>
                      </div>
                    )}
                    {shareImage && !generatingImage && (
                      <div className="mb-4 rounded-xl overflow-hidden border border-white/10">
                        <img src={shareImage} alt="Workout summary" className="w-full" />
                      </div>
                    )}

                    <div className="space-y-2">
                      <button onClick={handleShareImage} disabled={!shareImage} className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-white/5 active:bg-white/10 transition-colors disabled:opacity-40">
                        <div className="w-10 h-10 rounded-full bg-blue-500/20 flex items-center justify-center shrink-0">
                          <svg className="w-5 h-5 text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M7.217 10.907a2.25 2.25 0 100 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186l9.566-5.314m-9.566 7.5l9.566 5.314m0 0a2.25 2.25 0 103.935 2.186 2.25 2.25 0 00-3.935-2.186zm0-12.814a2.25 2.25 0 103.933-2.185 2.25 2.25 0 00-3.933 2.185z" />
                          </svg>
                        </div>
                        <div className="text-left">
                          <span className="text-sm font-semibold text-white block">Share Image</span>
                          <span className="text-xs text-wf-gray-500">Share via Instagram, Messages, etc.</span>
                        </div>
                      </button>

                      <button onClick={handleSaveImage} disabled={!shareImage} className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-white/5 active:bg-white/10 transition-colors disabled:opacity-40">
                        <div className="w-10 h-10 rounded-full bg-green-500/20 flex items-center justify-center shrink-0">
                          <svg className="w-5 h-5 text-green-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
                          </svg>
                        </div>
                        <div className="text-left">
                          <span className="text-sm font-semibold text-white block">Save to Camera Roll</span>
                          <span className="text-xs text-wf-gray-500">Download image to your device</span>
                        </div>
                      </button>

                      <button onClick={handleShareText} className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-white/5 active:bg-white/10 transition-colors">
                        <div className="w-10 h-10 rounded-full bg-purple-500/20 flex items-center justify-center shrink-0">
                          <svg className="w-5 h-5 text-purple-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 8.25h9m-9 3H12m-9.75 1.51c0 1.6 1.123 2.994 2.707 3.227 1.129.166 2.27.293 3.423.379.35.026.67.21.865.501L12 21l2.755-4.133a1.14 1.14 0 01.865-.501 48.172 48.172 0 003.423-.379c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0012 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018z" />
                          </svg>
                        </div>
                        <div className="text-left">
                          <span className="text-sm font-semibold text-white block">Share as Text</span>
                          <span className="text-xs text-wf-gray-500">Copy or share text summary</span>
                        </div>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Floating timer — draggable */}
      {timerFloating && timerStarted && (
        <div
          className="fixed z-50 touch-none"
          style={{ left: floatPos.x, top: floatPos.y }}
          onTouchStart={handleFloatTouchStart}
          onTouchMove={handleFloatTouchMove}
          onTouchEnd={handleFloatTouchEnd}
        >
          <div className="bg-wf-gray-900/95 rounded-2xl px-4 py-2.5 shadow-2xl backdrop-blur-sm flex items-center gap-3">
            <span className="text-[10px] text-wf-gray-500 uppercase tracking-widest font-semibold">Workout</span>
            <span className="text-lg font-black text-white tabular-nums font-mono-stat">{formatTime(elapsed)}</span>
            <button
              onClick={() => setTimerFloating(false)}
              aria-label="Close timer"
              className="w-6 h-6 rounded-full bg-white/10 flex items-center justify-center text-wf-gray-400 active:scale-90"
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
