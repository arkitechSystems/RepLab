import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate, useLocation } from 'react-router-dom';
import { api, markShowingCached, clearShowingCached } from '../api';
import { loadPath, savedPath, savedAt } from '../queries/data';
import { queueEdit, offlineMessage, requireOnline } from '../queries/edits';
import { buildProgramColorMap, getColorFromMap } from '../utils/workoutColors';
import StickyHeader from '../components/StickyHeader';
import HelpButton from '../components/HelpButton';
import { iosFocusRef } from '../utils/iosFocus';
import TrainerProfile from '../components/TrainerProfile';
import { getTrainers, getTrainerById } from '../data/trainers';
import { useAuth } from '../context/AuthContext';
import { useFeatureFlag, FF_FEATURED, FF_CHALLENGES, FF_TRAINERS } from '../utils/featureFlags';

// Featured Workouts card on the Workouts home. Off = hidden for everyone,
// even when the `featured` flag is unlocked (dev builds unlock all flags).
const SHOW_FEATURED_CARD = true;
import SharePRModal from '../components/SharePRModal';
import { useTutorial } from '../context/TutorialContext';
import { useToast } from '../context/ToastContext';
import { useConfirm } from '../context/ConfirmContext';
import UndoToast from '../components/UndoToast';
import LoadingSpinnerOverlay from '../components/LoadingSpinnerOverlay';
import { track } from '../utils/analytics';
import useFocusTrap from '../hooks/useFocusTrap';
import MissedWorkoutsModal from '../components/MissedWorkoutsModal';
import useMissedWorkoutsPrompt, { localDateStr } from '../hooks/useMissedWorkoutsPrompt';
import StartEmptyWorkoutModal from '../components/StartEmptyWorkoutModal';
import CreateWorkoutModal from '../components/CreateWorkoutModal';
import { createWorkoutUrl } from '../utils/createWorkout';
import { APP_SHARE_FOOTER, workoutLabel } from '../utils/shareText';
import ExternalShareButtons from '../components/ExternalShareButtons';
import ProgramCalendar from '../components/ProgramCalendar';
import { CalendarViewToggle } from '../components/calendar/CalendarViews';
import { startWeekdayOf, nextDateOnWeekday, WEEKDAY_FULL } from '../utils/programLayout';
import { groupWorkoutsByMonth, newestFirst } from '../utils/workoutMonths';

const DAY_NAMES_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function CountUp({ to, duration = 1200, delay = 0, pulse, labelDelay }) {
  const [value, setValue] = useState(0);
  const [done, setDone] = useState(false);
  const ref = useRef();
  useEffect(() => {
    if (!to) return;
    const timeout = setTimeout(() => {
      const start = performance.now();
      function tick(now) {
        const elapsed = now - start;
        const progress = Math.min(elapsed / duration, 1);
        const eased = 1 - Math.pow(1 - progress, 3);
        setValue(Math.round(eased * to));
        if (progress < 1) ref.current = requestAnimationFrame(tick);
        else setDone(true);
      }
      ref.current = requestAnimationFrame(tick);
    }, delay);
    return () => { clearTimeout(timeout); if (ref.current) cancelAnimationFrame(ref.current); };
  }, [to, duration, delay]);
  return { value, done };
}

function StatNumber({ to, duration, delay, pulse, color, label, topLabel }) {
  const { value, done } = CountUp({ to, duration, delay });
  return (
    <div style={{ textAlign: 'center' }}>
      {topLabel && (
        <div style={{
          fontSize: '8px', color, marginBottom: '3px', letterSpacing: '2px', textTransform: 'uppercase', fontWeight: 600,
          opacity: done ? 1 : 0, transition: 'opacity 0.4s ease',
        }}>
          {topLabel}
        </div>
      )}
      <div style={{
        fontSize: '28px', fontWeight: 200, color: 'white', letterSpacing: '-2px', lineHeight: 1, fontFamily: 'system-ui',
        animation: pulse && done ? 'statPulse 0.4s ease-out' : 'none',
      }}>
        {value}
      </div>
      <div style={{
        fontSize: '8px', color, marginTop: '3px', letterSpacing: '2px', textTransform: 'uppercase', fontWeight: 600,
        opacity: done ? 1 : 0, transition: 'opacity 0.4s ease',
      }}>
        {label}
      </div>
    </div>
  );
}

const CARD_BORDER_STYLE = {
  border: '0.75px solid rgba(255,255,255,0.3)',
  boxShadow: '0 0 20px rgba(255,255,255,0.07), 0 0 40px rgba(255,255,255,0.03)',
};

// Flip card for the Workout Library list. Combines Brainstorm demo #8
// (flip card) with mouse-follow spotlight. Tap card to flip. The card no
// longer tilts toward the cursor — we kept the mousemove tracking so the
// red spotlight still chases the pointer, but the rotateX/Y transform was
// removed for a flatter, more uniform card grid.
function LibraryFlipCard({ program, programColor, idx, isFlipped, onFlip, onView, navigate, openBeginProgram, dataTutorial }) {
  const cardRef = useRef(null);
  const [tilt, setTilt] = useState({ x: 0, y: 0 });
  const onMove = (e) => {
    const r = cardRef.current?.getBoundingClientRect();
    if (!r) return;
    setTilt({
      x: (e.clientX - r.left) / r.width - 0.5,
      y: (e.clientY - r.top) / r.height - 0.5,
    });
  };
  const reset = () => setTilt({ x: 0, y: 0 });

  const flipY = isFlipped ? 180 : 0;
  const flipTransform = `rotateY(${flipY}deg)`;
  // Red mouse-follow spotlight — tilt.x/y are still computed by onMove so
  // the gradient origin tracks the pointer; only the rotateX/Y transform
  // was dropped.
  const spotlight = `radial-gradient(circle at ${(tilt.x + 0.5) * 100}% ${(tilt.y + 0.5) * 100}%, rgba(239,68,68,0.25), transparent 50%)`;

  const FACE_BG = 'linear-gradient(135deg, #1a1a1a 0%, #0a0a0a 100%)';
  const FACE_BORDER = '1px solid rgba(255,255,255,0.10)';
  const FACE_SHADOW = '0 20px 60px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.05)';
  const FlipHint = () => (
    <span className="absolute bottom-2 right-3 text-[9px] text-white/60 uppercase tracking-wider pointer-events-none">
      Tap to flip
    </span>
  );

  return (
    <div
      ref={cardRef}
      onMouseMove={onMove}
      onMouseLeave={reset}
      data-tutorial={dataTutorial}
      className="snap-start shrink-0 w-full wf-flip-outer fade-slide-up"
      style={{ animationDelay: `${idx * 60}ms`, height: '210px' }}
    >
      {/* Inner 3D container — preserves the perspective context for the
          flip child but no longer applies a tilt transform. */}
      <div
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          transformStyle: 'preserve-3d',
        }}
      >
      <div
        className="wf-flip-inner"
        style={{
          transform: flipTransform,
          // 0.7s matches Brainstorm demo #8's flip animation.
          transition: 'transform 0.7s cubic-bezier(0.4, 0, 0.2, 1)',
        }}
      >
        {/* FRONT */}
        <div
          onClick={() => onFlip(program.id)}
          className="wf-flip-face cursor-pointer"
          style={{ background: FACE_BG, border: FACE_BORDER, boxShadow: FACE_SHADOW, borderRadius: '2px' }}
        >
          <div className="absolute inset-0 pointer-events-none" style={{ background: spotlight, borderRadius: '2px' }} />
          <div className="h-[3px] relative" style={{ background: `linear-gradient(90deg, ${programColor}, ${programColor}40)` }} />
          <div className="relative p-6 pb-7 h-full flex flex-col">
            <h4 className="text-[24px] font-black text-white leading-[1.05] tracking-tight mb-3 uppercase line-clamp-3" style={{ textShadow: '0 2px 12px rgba(0,0,0,0.5)' }}>
              {program.name}
            </h4>
            <div className="flex items-center justify-center flex-wrap gap-x-2 gap-y-1 mb-5">
              {/* "My Workouts" is the auto-created Quick-Create bucket — it
                  holds ad-hoc one-off workouts that aren't part of a weekly
                  schedule, so the "X weeks" stat (programTemplates / 7) is
                  meaningless there. Show only the workout count. */}
              {program.name !== 'My Workouts' && (
                <>
                  <span className="text-[11px] text-white/80 font-light">{program.weekCount} {program.weekCount === 1 ? 'week' : 'weeks'}</span>
                  <span className="text-white/40 text-[11px] leading-none select-none">·</span>
                </>
              )}
              <span className="text-[11px] text-white/80 font-light">{program.workoutCount} {program.workoutCount === 1 ? 'workout' : 'workouts'}</span>
              {program.programType && program.programType !== 'other' && (
                <>
                  <span className="text-white/40 text-[11px] leading-none select-none">·</span>
                  <span
                    className="text-[10px] font-bold uppercase tracking-wider px-3 py-1 rounded-full"
                    style={{ background: '#e8eaed', color: '#000000', boxShadow: '0 4px 12px rgba(255,255,255,0.10)' }}
                  >{
                    program.programType === 'strength_conditioning' ? 'Shred'
                    : program.programType === 'hypertrophy_strength' ? 'Hyp & Str'
                    : program.programType === 'glute_focused' ? 'Glute-Focused'
                    : program.programType
                  }</span>
                </>
              )}
            </div>
            <div className="flex gap-2 mt-auto">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (program.isFeatured) {
                    navigate('/featured-session');
                  } else {
                    onView(program.id);
                  }
                }}
                className="flex-1 py-2.5 rounded-full border border-white/40 text-[10px] text-white uppercase tracking-[0.2em] font-medium active:bg-white/10 transition-colors"
              >
                View Program
              </button>
              <button
                data-tutorial={idx === 0 ? 'begin-program-btn' : undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  if (program.isFeatured) {
                    navigate('/featured-session');
                  } else if (program.workoutCount > 0) {
                    openBeginProgram(e, program);
                  }
                }}
                className="flex-1 py-2.5 rounded-full border border-white/40 text-[10px] text-white uppercase tracking-[0.2em] font-medium active:bg-white/10 transition-colors"
              >
                Begin
              </button>
            </div>
            <FlipHint />
          </div>
        </div>

        {/* BACK */}
        <div
          onClick={() => onFlip(program.id)}
          className="wf-flip-face wf-flip-back cursor-pointer"
          style={{ background: FACE_BG, border: FACE_BORDER, boxShadow: FACE_SHADOW, borderRadius: '2px' }}
        >
          <div className="absolute inset-0 pointer-events-none" style={{ background: spotlight, borderRadius: '2px' }} />
          <div className="h-[3px] relative" style={{ background: `linear-gradient(90deg, ${programColor}, ${programColor}40)` }} />
          <div className="relative p-6 pb-7 h-full flex flex-col">
            {/* Abbreviated program name as the heading on the back face.
                Falls back to the full name when no shortName is set in the
                abbreviations table. */}
            <h4
              className="text-[18px] font-black text-white leading-[1.1] tracking-tight uppercase mb-2 line-clamp-2"
              style={{ textShadow: '0 2px 12px rgba(0,0,0,0.5)' }}
            >
              {program.shortName || program.name}
            </h4>
            <p className="text-[10px] uppercase font-bold text-white/70 mb-2" style={{ letterSpacing: '0.25em' }}>
              Program Description
            </p>
            <p
              onClick={(e) => e.stopPropagation()}
              className="text-[13px] text-white/90 leading-relaxed flex-1 mb-3 overflow-y-auto scrollbar-hide"
              style={{
                minHeight: 0,
                textShadow: '0 1px 4px rgba(0,0,0,0.4)',
                WebkitOverflowScrolling: 'touch',
              }}
            >
              {program.description || 'No description available yet for this program.'}
            </p>
            <div className="flex gap-2">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (program.isFeatured) {
                    navigate('/featured-session');
                  } else {
                    onView(program.id);
                  }
                }}
                className="flex-1 py-2.5 rounded-full border border-white/40 text-[10px] text-white uppercase tracking-[0.2em] font-medium active:bg-white/10 transition-colors"
              >
                View Program
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (program.isFeatured) {
                    navigate('/featured-session');
                  } else if (program.workoutCount > 0) {
                    openBeginProgram(e, program);
                  }
                }}
                className="flex-1 py-2.5 rounded-full border border-white/40 text-[10px] text-white uppercase tracking-[0.2em] font-medium active:bg-white/10 transition-colors"
              >
                Begin
              </button>
            </div>
            <FlipHint />
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}

// Stat — cardless (sits directly on the page background, matching brainstorm demo #5).
// A word above the number and another below it.
function OdometerStat({ value, labelTop, labelBottom, delay = 0 }) {
  const { value: n } = CountUp({ to: value, duration: 1400, delay });
  const labelCls = 'text-[9px] text-white/40 uppercase font-bold';
  const labelStyle = { letterSpacing: '0.25em' };
  return (
    <div className="text-center py-0">
      <p className={labelCls} style={labelStyle}>{labelTop}</p>
      <div
        className="text-3xl font-black tabular-nums my-1.5"
        style={{
          fontFamily: 'system-ui',
          lineHeight: 1,
          background: 'linear-gradient(180deg, #fff, #fff 50%, #888)',
          WebkitBackgroundClip: 'text',
          backgroundClip: 'text',
          WebkitTextFillColor: 'transparent',
          color: 'transparent',
        }}
      >
        {n.toLocaleString()}
      </div>
      <p className={labelCls} style={labelStyle}>{labelBottom}</p>
    </div>
  );
}

// Weekly volume bar chart rendered at the bottom of the main Workouts page.
// Ported from Brainstorm sandbox card #6. Each day column shows the
// abbreviated workout name from the user's weekly schedule (or "REST" /
// "OFF" if the day is a rest day or has nothing scheduled). Self-fetches
// its own Sun→Sat range so callers don't need to widen the parent fetch.
function abbrevTemplateName(name) {
  if (!name) return '';
  // First word, capped at 5 chars, all-caps. Good enough as a default;
  // refine later if specific programs need a smarter mapping.
  return name.trim().split(/\s+/)[0].slice(0, 5).toUpperCase();
}

// Per-day visual states. Mirrors the monthly Calendar legend so users see
// the same conventions (completed, scheduled, missed, rest) on the weekly
// strip. Today gets a red border on top of any of these.
const STATE_BG = {
  completed: 'rgba(34,197,94,0.18)',
  scheduled: 'rgba(239,68,68,0.16)',
  missed:    'rgba(239,68,68,0.10)',
  rest:      'rgba(148,163,184,0.10)',
  off:       'rgba(255,255,255,0.05)',
};

function WorkoutsWeeklyBarChart({ templates = [] }) {
  const [mounted, setMounted] = useState(false);
  const [weekSchedule, setWeekSchedule] = useState([]);
  const [completedSessions, setCompletedSessions] = useState([]);
  useEffect(() => { const t = setTimeout(() => setMounted(true), 100); return () => clearTimeout(t); }, []);

  // Compute Sunday-of-current-week → Saturday range and fetch schedule.
  const { weekDates, todayIdx, todayStr } = useMemo(() => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const sunday = new Date(today);
    sunday.setDate(today.getDate() - today.getDay());
    const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const dates = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(sunday);
      d.setDate(sunday.getDate() + i);
      return fmt(d);
    });
    return { weekDates: dates, todayIdx: today.getDay(), todayStr: fmt(today) };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let liveDone = false;
    const schedPath = `/schedule?from=${weekDates[0]}&to=${weekDates[6]}`;
    // Saved copy first (instant, works offline), then the live data.
    Promise.all([savedPath(schedPath), savedPath('/sessions/completed')])
      .then(([sched, completed]) => {
        if (cancelled || liveDone) return;
        setWeekSchedule(sched || []);
        setCompletedSessions(completed || []);
      })
      .catch(() => {});
    Promise.all([
      loadPath(schedPath).catch(() => null),
      loadPath('/sessions/completed').catch(() => null),
    ]).then(([sched, completed]) => {
      if (cancelled) return;
      liveDone = true;
      if (sched) setWeekSchedule(sched);
      if (completed) setCompletedSessions(completed);
    });
    return () => { cancelled = true; };
  }, [weekDates]);

  const dayLetters = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

  return (
    <div>
      <div className="flex items-end gap-2 h-[640px]">
        {weekDates.map((date, i) => {
          const isToday = date === todayStr;
          const isPast = date < todayStr;
          const entry = weekSchedule.find((s) => s.date === date);
          const completedHere = entry?.templateId
            && completedSessions.some((c) => c.templateId === entry.templateId && c.date === date);

          let state;
          let label;
          if (entry?.isRest) {
            state = 'rest';
            label = 'REST';
          } else if (completedHere) {
            state = 'completed';
            const tmpl = templates.find((t) => t.id === entry.templateId);
            label = abbrevTemplateName(entry.templateName || tmpl?.name);
          } else if (!entry?.templateId) {
            state = 'off';
            label = 'OFF';
          } else if (isPast) {
            state = 'missed';
            const tmpl = templates.find((t) => t.id === entry.templateId);
            label = abbrevTemplateName(entry.templateName || tmpl?.name);
          } else {
            state = 'scheduled';
            const tmpl = templates.find((t) => t.id === entry.templateId);
            label = abbrevTemplateName(entry.templateName || tmpl?.name);
          }

          return (
            <div key={date} className="flex-1 flex flex-col items-center gap-1.5">
              <div
                className="relative w-full flex-1 rounded flex items-center justify-center px-1 text-center"
                style={{
                  background: STATE_BG[state],
                  // Today gets a red inset border ring; otherwise a subtle white edge.
                  boxShadow: isToday ? 'inset 0 0 0 2px #ef4444' : 'inset 0 0 0 1px rgba(255,255,255,0.12)',
                }}
              >
                <span
                  className={`text-[9px] font-bold uppercase leading-tight tracking-tight break-all ${
                    state === 'completed' ? 'text-white' : state === 'rest' ? 'text-white/45' : state === 'off' ? 'text-white/35' : 'text-white/75'
                  }`}
                  style={state === 'missed' ? { textDecoration: 'line-through', textDecorationColor: 'rgba(239,68,68,0.85)' } : undefined}
                >
                  {label}
                </span>
                {state === 'completed' && (
                  <div
                    style={{
                      position: 'absolute', top: 2, right: 2,
                      width: 12, height: 12, borderRadius: '50%',
                      background: '#22c55e',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      boxShadow: '0 0 6px rgba(34,197,94,0.55)',
                    }}
                  >
                    <svg width="8" height="8" fill="none" viewBox="0 0 24 24" stroke="white" strokeWidth={4.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                    </svg>
                  </div>
                )}
              </div>
              {/* 4px marker bar — red + glow for today, dim white otherwise. */}
              <div
                className="w-full rounded origin-bottom"
                style={{
                  height: 4,
                  background: isToday ? 'linear-gradient(180deg, #ef4444, #dc2626)' : 'rgba(255,255,255,0.25)',
                  animation: mounted ? `wf-barRise 0.6s cubic-bezier(0.2,0.9,0.2,1) ${i * 80}ms both` : 'none',
                  boxShadow: isToday ? '0 0 10px rgba(239,68,68,0.55)' : 'none',
                }}
              />
              <span className={`text-[10px] font-bold ${isToday ? 'text-wf-red' : 'text-white/40'}`}>{dayLetters[i]}</span>
            </div>
          );
        })}
      </div>
      <p className="text-[10px] text-white/40 mt-3 uppercase font-bold tracking-[0.25em] text-center">Week at a Glance</p>
    </div>
  );
}

// Horizontal-scroll carousel that mirrors the Calendar weekly view: one
// card per day Sun→Sat. Visual is a 1:1 port of the Nike test homepage
// "THIS WEEK" carousel — same 190px card width, same heavy display
// title + subtitle row + outlined Begin button, same section spotlight
// + eyebrow / heading. Each card's CTA navigates based on day state:
// completed → /summary/:id, today/future/skipped → /session/:tmpl/:date,
// rest/open → no-op.
function WeekAtAGlanceCarousel({ templates = [] }) {
  const navigate = useNavigate();
  const [weekSchedule, setWeekSchedule] = useState([]);
  const [completedSessions, setCompletedSessions] = useState([]);
  // Scroller ref so we can horizontally center today's card on mount.
  // Without this, if today is late in the week (Fri/Sat), the card sits
  // off-screen to the right and users have to manually scroll over.
  const scrollerRef = useRef(null);
  const didCenterRef = useRef(false);

  const { weekDates, todayStr } = useMemo(() => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const sunday = new Date(today);
    sunday.setDate(today.getDate() - today.getDay());
    const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const dates = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(sunday);
      d.setDate(sunday.getDate() + i);
      return fmt(d);
    });
    return { weekDates: dates, todayStr: fmt(today) };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let liveDone = false;
    const schedPath = `/schedule?from=${weekDates[0]}&to=${weekDates[6]}`;
    // Saved copy first (instant, works offline), then the live data.
    Promise.all([savedPath(schedPath), savedPath('/sessions/completed')])
      .then(([sched, completed]) => {
        if (cancelled || liveDone) return;
        setWeekSchedule(sched || []);
        setCompletedSessions(completed || []);
      })
      .catch(() => {});
    Promise.all([
      loadPath(schedPath).catch(() => null),
      loadPath('/sessions/completed').catch(() => null),
    ]).then(([sched, completed]) => {
      if (cancelled) return;
      liveDone = true;
      if (sched) setWeekSchedule(sched);
      if (completed) setCompletedSessions(completed);
    });
    return () => { cancelled = true; };
  }, [weekDates]);

  // Center today's card horizontally on first render. Runs once after the
  // schedule data lands (and the cards have therefore painted) — querying
  // earlier would miss the today node. didCenterRef prevents the user's
  // own scroll position from being clobbered on subsequent re-renders.
  useEffect(() => {
    if (didCenterRef.current) return;
    if (!scrollerRef.current) return;
    const todayEl = scrollerRef.current.querySelector('[data-today="1"]');
    if (!todayEl) return;
    const scroller = scrollerRef.current;
    const scrollerRect = scroller.getBoundingClientRect();
    const cardRect = todayEl.getBoundingClientRect();
    // Where today's card currently sits, minus where it WOULD sit to be
    // centered. scroller.scrollLeft adjusted by that delta = centered.
    const cardCenter = cardRect.left - scrollerRect.left + cardRect.width / 2;
    const target = scroller.scrollLeft + (cardCenter - scrollerRect.width / 2);
    scroller.scrollTo({ left: Math.max(0, target), behavior: 'auto' });
    didCenterRef.current = true;
  }, [weekSchedule]);

  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const monthShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Per-day color cycle — gives each card its own accent, matching the
  // Nike test page where each card has a distinct stripe color.
  const DAY_COLORS = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#a855f7', '#ec4899'];

  return (
    // Section wrapper mirrors NikeTestHomepage section #3: relative, py
    // padding, subtle blue spotlight blob in the corner, eyebrow + heavy
    // title + See All link header row, then the snap-scroll carousel.
    <div className="relative py-10 mt-4 fade-slide-up" style={{ animationDelay: '120ms' }}>
      <div
        className="absolute top-0 right-0 w-[400px] h-[400px] pointer-events-none"
        style={{ background: 'radial-gradient(circle, rgba(59,130,246,0.04) 0%, transparent 60%)', filter: 'blur(50px)' }}
      />
      <div className="flex items-end justify-between px-1 mb-6">
        <div>
          <p className="text-[10px] text-white/25 uppercase font-light mb-1" style={{ letterSpacing: '0.3em' }}>
            Schedule
          </p>
          <h3 className="text-[22px] font-black text-white tracking-tight">WEEK AT A GLANCE</h3>
        </div>
        <button
          onClick={() => navigate('/calendar')}
          className="text-[11px] text-white/35 uppercase font-medium active:text-white transition-colors"
          style={{ letterSpacing: '0.15em' }}
        >
          See All
        </button>
      </div>

      <div
        ref={scrollerRef}
        className="-mx-4 px-4 flex gap-5 overflow-x-auto scrollbar-hide snap-x snap-mandatory pb-4"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        {weekDates.map((date, i) => {
          const isToday = date === todayStr;
          const isPast = date < todayStr;
          const entry = weekSchedule.find((s) => s.date === date);
          // Find the actual completed session record so we can navigate to
          // its summary by id. Falsy if none exists for this date+template.
          const completedSession = entry?.templateId
            ? completedSessions.find((c) => c.templateId === entry.templateId && c.date === date)
            : null;

          // Resolve the card's headline text. Workout name takes priority;
          // anything else (explicit rest, or no schedule entry at all for
          // new users) defaults to "Rest Day" so brand-new users see the
          // Nike-style weekly view filled with rest days rather than an
          // ambiguous "Open Day" empty state.
          let title;
          if (entry?.templateId) {
            const tmpl = templates.find((t) => t.id === entry.templateId);
            title = entry.templateName || tmpl?.name || 'Workout';
          } else {
            title = 'Rest\nDay';
          }

          // CTA label + click handler depend on status:
          //  - Rest         → muted, non-interactive (covers both explicit
          //                   rest days and brand-new users with no schedule)
          //  - Completed    → "Completed", opens /summary/:id
          //  - Today        → "Start Now", red CTA, opens session
          //  - Future       → "Scheduled", opens session for that date
          //  - Past, missed → "Skipped", opens session (backdated logging)
          let ctaLabel;
          let ctaKind; // 'rest' | 'completed' | 'start' | 'scheduled' | 'skipped'
          let onClick = null;
          if (!entry?.templateId) {
            ctaLabel = 'Rest';
            ctaKind = 'rest';
          } else if (completedSession) {
            ctaLabel = 'Completed';
            ctaKind = 'completed';
            onClick = () => navigate(`/summary/${completedSession.id}`);
          } else if (isToday) {
            ctaLabel = 'Start Now';
            ctaKind = 'start';
            onClick = () => navigate(`/session/${entry.templateId}/${date}`);
          } else if (isPast) {
            ctaLabel = 'Skipped';
            ctaKind = 'skipped';
            onClick = () => navigate(`/session/${entry.templateId}/${date}`);
          } else {
            ctaLabel = 'Scheduled';
            ctaKind = 'scheduled';
            onClick = () => navigate(`/session/${entry.templateId}/${date}`);
          }

          // Unified CTA visual: black pill with white letters across every
          // state (Rest / Scheduled / Start Now / Skipped / Completed) so
          // the row of buttons reads as a single horizontal element across
          // the carousel. The card itself signals "today" via the red ring,
          // not the button.
          const ctaStyle = {
            background: '#000',
            color: '#fff',
            boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.25)',
            border: 'none',
          };

          const day = Number(date.slice(-2));
          const month = monthShort[Number(date.slice(5, 7)) - 1];
          const subtitle = dayNames[i];
          const duration = `${month} ${day}`;
          const color = DAY_COLORS[i];

          return (
            <div
              key={date}
              data-today={isToday ? '1' : undefined}
              className={`snap-start shrink-0 w-[190px] active:scale-[0.96] transition-transform${isToday ? ' today-white-glow-glance' : ''}`}
              style={{
                position: 'relative',
                // z-index bump so today's white glow paints over the next
                // sibling carousel card's opaque background (same trick as
                // the weekly Calendar list).
                zIndex: isToday ? 5 : undefined,
                background: 'linear-gradient(160deg, #1c1c1c 0%, #111 100%)',
                // Today's shadow stack comes from .today-white-glow-glance
                // (animated). Non-today uses the static stack.
                boxShadow: isToday
                  ? undefined
                  : '0 12px 40px rgba(0,0,0,0.6), 0 4px 12px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,255,255,0.05)',
                borderRadius: '2px',
              }}
            >
              {/* Color accent bar — matches Nike test page card stripe */}
              <div className="h-[3px]" style={{ background: `linear-gradient(90deg, ${color}, ${color}80)` }} />
              <div className="p-5 pb-6">
                {/* Fixed-height title region (3 lines worth at 20px × 1.05
                    leading) so the day/date row and CTA below land on the
                    same horizontal plane across every card, regardless of
                    whether the title wraps. */}
                <h4
                  className="text-[20px] font-black text-white leading-[1.05] tracking-tight whitespace-pre-line mb-4"
                  style={{ textShadow: '0 2px 10px rgba(0,0,0,0.3)', minHeight: 63 }}
                >
                  {title}
                </h4>
                <div className="flex items-center gap-3 mb-5">
                  <span className="text-[11px] text-white/30 font-light">{subtitle}</span>
                  <span className="w-px h-3 bg-white/10" />
                  <span className="text-[11px] text-white/30 font-light">{duration}</span>
                </div>
                <button
                  onClick={onClick || undefined}
                  disabled={!onClick}
                  className={`w-full py-2.5 rounded-full text-[10px] uppercase font-medium transition-transform ${onClick ? 'active:scale-[0.97]' : 'cursor-default'}`}
                  style={{ letterSpacing: '0.2em', ...ctaStyle }}
                >
                  {ctaLabel}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Short names shown in the weekly-view StickyHeader (next to "Begin Program").
// Display short names now come from the program_name_abbreviations DB table
// — populated by the seed in server/initDb.js. The API ships them as
// program.shortName; render sites use `program.shortName || program.name`
// so a missing row falls back to the full name. To change an abbreviation,
// edit the seed in initDb.js and let it ON CONFLICT-update on next boot.

// Expandable program metadata card shown above the weekly grid on the
// program-detail screen. Source of truth is `programs.program_details`
// (JSONB) populated by per-program migrations from the workbook's
// Program Description sheet. Keys are rendered in a stable order with
// any extras appended.
const PROGRAM_DETAIL_ORDER = [
  'Source', 'Author', 'Main Goal', 'Training Level',
  'Program Duration', 'Days Per Week', 'Time Per Workout', 'Equipment',
  'Workout Link', 'Program',
];

function ProgramDetailsCard({ details }) {
  const [expanded, setExpanded] = useState(false);
  if (!details || typeof details !== 'object') return null;

  const overview = details.Overview || details.overview || '';
  // Long-form Description paragraphs (xlsx Program Description sheet rows
  // "Description 1".."Description 5"). Stored as `details.Descriptions`
  // array. Falls back to single Overview if not present.
  const descriptions = Array.isArray(details.Descriptions) ? details.Descriptions : [];
  // Schedule paragraphs ("Schedule 1".."Schedule 6") rendered under their
  // own subsection.
  const schedule = Array.isArray(details.Schedule) ? details.Schedule : [];
  // PDF is rendered as the download button on the hero, not as a raw row.
  // "Main Goal" duplicates the program-type pill on the Browse Library card,
  // so it's filtered out here too. "Descriptions" / "Schedule" arrays are
  // rendered above as their own blocks so don't duplicate them in the grid.
  // startWeekday: the program builder's "Day 1 is …" setting, not a detail.
  const SKIP = new Set(['Overview', 'overview', 'PDF', 'Main Goal', 'Descriptions', 'Schedule', 'startWeekday']);
  const entries = Object.entries(details)
    .filter(([k]) => !SKIP.has(k))
    .sort(([a], [b]) => {
      const ai = PROGRAM_DETAIL_ORDER.indexOf(a);
      const bi = PROGRAM_DETAIL_ORDER.indexOf(b);
      if (ai === -1 && bi === -1) return a.localeCompare(b);
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    });

  return (
    <div className="glass-card rounded-xl overflow-hidden mb-4" style={CARD_BORDER_STYLE}>
      <button
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-4 py-3 flex items-center justify-between active:bg-white/5 transition-colors"
      >
        <span className="text-[11px] uppercase font-bold tracking-widest text-wf-red">Program Details</span>
        <svg className={`w-4 h-4 text-white/50 transition-transform ${expanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
        </svg>
      </button>
      {expanded && (
        <div className="px-4 pb-4 space-y-3">
          {/* Long-form description: paragraphs 1-5 from the xlsx Program
              Description sheet. Falls back to the legacy single Overview
              field for programs that haven't been migrated to the new shape. */}
          {descriptions.length > 0 ? (
            descriptions.map((p, i) => (
              <p key={i} className="text-sm text-white/75 leading-relaxed">{p}</p>
            ))
          ) : overview && (
            <p className="text-sm text-white/75 leading-relaxed">{overview}</p>
          )}
          {schedule.length > 0 && (
            <div className="pt-2 border-t border-white/5">
              <p className="text-[11px] uppercase font-bold tracking-widest text-wf-red mb-2">Schedule</p>
              <div className="space-y-2">
                {schedule.map((s, i) => (
                  <p key={i} className="text-xs text-white/70 leading-relaxed">{s}</p>
                ))}
              </div>
            </div>
          )}
          {entries.length > 0 && (
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2">
              {entries.map(([k, v]) => (
                <div key={k} className="flex flex-col">
                  <dt className="text-[10px] uppercase tracking-wider text-white/40 font-semibold">{k}</dt>
                  <dd className="text-xs text-white/80 mt-0.5 break-words">
                    {typeof v === 'string' && /^https?:\/\//.test(v) ? (
                      <a href={v} target="_blank" rel="noreferrer" className="text-wf-red underline">Open link</a>
                    ) : (
                      String(v)
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
    </div>
  );
}

// Hero card shown at the top of a program's weekly view. Modeled after
// "Category Banner" (card #17 on NikeCardsTest) — heavy display banner with
// a kicker label, giant program name, inline metadata, and an overview
// paragraph below. Red accent throughout (Stoppani uses the purple original
// with red swapped in).
function ProgramOverviewHero({ program, weekCount }) {
  const workoutCount = program.workoutCount || 0;
  // Description card uses the FULL program name. The sticky page title at the
  // top still uses the abbreviated short name (program.shortName) so the
  // header stays compact while the hero shows the canonical name.
  const titleLines = program.name.split(' ');
  // Break long names onto two lines for the banner feel (as in #17).
  const mid = Math.ceil(titleLines.length / 2);
  const line1 = titleLines.slice(0, mid).join(' ').toUpperCase();
  const line2 = titleLines.slice(mid).join(' ').toUpperCase();

  return (
    <div
      className="mb-4 fade-slide-up"
      style={{
        background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
        borderRadius: '2px',
        position: 'relative',
        overflow: 'hidden',
        boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
      }}
    >
      {/* Diagonal hatch texture — same pattern as banner #17 */}
      <div
        className="absolute inset-0 opacity-[0.04] pointer-events-none"
        style={{ backgroundImage: 'repeating-linear-gradient(45deg, #fff 0, #fff 1px, transparent 1px, transparent 8px)' }}
      />
      {/* Red spotlight */}
      <div
        className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none"
        style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.14) 0%, transparent 60%)', filter: 'blur(40px)' }}
      />

      <div className="relative px-6 py-7">
        <p className="text-[11px] uppercase font-light" style={{ letterSpacing: '0.3em', color: 'rgba(239,68,68,0.7)' }}>
          Program Description
        </p>
        <h2 className="text-[40px] font-black text-white tracking-tight leading-[0.9] mt-2" style={{ fontFamily: 'system-ui' }}>
          {line1}{line2 && <><br />{line2}</>}
        </h2>
        {/* Program description — comes from programs.description in the DB
            (set via per-program migrations). Falls back silently if empty. */}
        {program.description && (
          <p className="text-[13px] text-white/60 font-light mt-3 leading-relaxed">
            {program.description}
          </p>
        )}
        {/* Program-type badge removed — categories now live only on the
            cards in the Workout Library (ProgramCard) so the description
            card here doesn't repeat them. */}
        <div className="flex items-center gap-2 mt-4 flex-wrap">
          <span className="text-[10px] font-bold uppercase" style={{ color: 'rgba(239,68,68,0.8)', letterSpacing: '0.25em' }}>
            {weekCount} {weekCount === 1 ? 'Week' : 'Weeks'}
          </span>
          <span className="w-1 h-1 rounded-full bg-white/30" />
          <span className="text-[10px] font-bold uppercase text-white/50" style={{ letterSpacing: '0.25em' }}>
            {workoutCount} {workoutCount === 1 ? 'Workout' : 'Workouts'}
          </span>
        </div>
      </div>

      {/* Download PDF moved out of the hero — now lives in the back-button
          row above so it doesn't overlap any of the hero copy. */}
    </div>
  );
}

// Horizontal filter pills with static gradient fade affordances on both
// edges — always visible as a scroll hint, regardless of overflow state.
//
// All pills share the same visual: white background with black letters,
// inverting to white-on-black when active so the selected filter is
// unambiguous.
function FilterPillsRow({ filters, value, onChange }) {
  return (
    <div className="relative -mx-4 mb-3">
      <div className="flex gap-2 overflow-x-auto pb-2 px-4 scrollbar-hide">
        {filters.map((f) => {
          const isActive = value === f.value;
          const style = isActive
            ? { background: '#000000', color: '#ffffff', boxShadow: '0 4px 12px rgba(0,0,0,0.35)' }
            : { background: '#ffffff', color: '#000000', boxShadow: '0 4px 12px rgba(255,255,255,0.10)' };
          return (
            <button
              key={f.value}
              onClick={() => onChange(f.value)}
              style={style}
              className="shrink-0 px-4 py-2 rounded-full text-[10px] font-bold uppercase tracking-wider transition-all active:scale-[0.97]"
            >
              {f.label}
            </button>
          );
        })}
      </div>
      {/* Always-on fade affordances — rendered on both edges regardless of
          overflow so the "continues off-screen" cue is persistent. */}
      <div
        aria-hidden
        className="pointer-events-none absolute top-0 bottom-2 left-0 w-8"
        style={{ background: 'linear-gradient(to right, #000 0%, transparent 100%)' }}
      />
      <div
        aria-hidden
        className="pointer-events-none absolute top-0 bottom-2 right-0 w-8 flex items-center justify-end pr-1"
        style={{ background: 'linear-gradient(to left, #000 0%, transparent 100%)' }}
      >
        <svg className="w-3 h-3 text-white/40" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
        </svg>
      </div>
    </div>
  );
}

function ProgramCard({ program, idx, onSelect, onBegin, onDelete, onShare, dataTutorial, onNavigateFeatured }) {
  // Nike-style face — matches the Browse Library LibraryFlipCard front face:
  // dark linear gradient, 2px corner radius, 3px red accent stripe on top,
  // ambient red spotlight, big uppercase title, deep shadow. Aligned 2026-05
  // so My Workouts and the Browse Library share one visual treatment.
  const FACE_BG = 'linear-gradient(135deg, #1a1a1a 0%, #0a0a0a 100%)';
  const FACE_BORDER = '1px solid rgba(255,255,255,0.10)';
  const FACE_SHADOW = '0 20px 60px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.05)';
  const accentColor = '#ef4444';
  return (
    <div
      data-tutorial={dataTutorial}
      onClick={() => program.isFeatured && onNavigateFeatured ? onNavigateFeatured() : onSelect(program.id)}
      style={{
        animationDelay: `${idx * 80}ms`,
        background: FACE_BG,
        border: FACE_BORDER,
        boxShadow: FACE_SHADOW,
        borderRadius: '2px',
      }}
      className="relative w-full text-left overflow-hidden active:scale-[0.98] transition-transform fade-slide-up cursor-pointer"
    >
      {/* Ambient red spotlight — fixed (no mouse-tracking) to keep the
          static cards calm; matches the Browse face's red wash. */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{ background: 'radial-gradient(circle at 80% 0%, rgba(239,68,68,0.18), transparent 55%)', borderRadius: '2px' }}
      />
      {/* 3px red accent stripe — same as the Browse LibraryFlipCard front. */}
      <div className="h-[3px] relative" style={{ background: `linear-gradient(90deg, ${accentColor}, ${accentColor}40)` }} />

      <div className="relative p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 mb-1.5 flex-wrap">
              {program.isFeatured && (
                <span className="text-[11px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-yellow-500/20 text-yellow-300 border border-yellow-500/30">Featured</span>
              )}
              {program.programType && program.programType !== 'other' && (
                <span
                  className="text-[10px] font-bold uppercase tracking-wider px-3 py-1 rounded-full"
                  style={{ background: '#e8eaed', color: '#000000', boxShadow: '0 4px 12px rgba(255,255,255,0.10)' }}
                >{
                  program.programType === 'strength_conditioning' ? 'Shred'
                  : program.programType === 'hypertrophy_strength' ? 'Hyp & Str'
                  : program.programType === 'glute_focused' ? 'Glute-Focused'
                  : program.programType
                }</span>
              )}
            </div>
            <h2
              className="text-[22px] font-black text-white tracking-tight uppercase leading-[1.05] line-clamp-3"
              style={{ textShadow: '0 2px 12px rgba(0,0,0,0.5)' }}
            >
              {program.name}
            </h2>
            <div className="flex items-center flex-wrap gap-x-2 gap-y-1 mt-2">
              {/* "My Workouts" is the auto-created Quick-Create bucket — no
                  weekly schedule, so the "X weeks" stat is meaningless and
                  hidden here. Workout count is always shown. */}
              {program.name !== 'My Workouts' && (
                <>
                  <span className="text-[11px] text-white/80 font-light">{program.weekCount} {program.weekCount === 1 ? 'week' : 'weeks'}</span>
                  <span className="text-white/40 text-[11px] leading-none select-none">·</span>
                </>
              )}
              <span className="text-[11px] text-white/80 font-light">{program.workoutCount} {program.workoutCount === 1 ? 'workout' : 'workouts'}</span>
            </div>
            {program.description && (
              <p className="text-[13px] text-white/60 font-light mt-2 leading-relaxed line-clamp-2">{program.description}</p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {/* Begin Program is gated by the parent — the caller controls
                whether to pass onBegin (My Workouts passes it since the
                program builder, 2026-11-23; hidden with no workouts). */}
            {onBegin && program.workoutCount > 0 && (
              <button
                data-tutorial="begin-program-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  if (program.isFeatured && onNavigateFeatured) {
                    onNavigateFeatured();
                  } else {
                    onBegin(e, program);
                  }
                }}
                className="text-white font-semibold text-xs px-3 py-2 rounded-xl active:scale-[0.97] transition-all"
                style={{ background: 'linear-gradient(135deg, rgba(255,255,255,0.15) 0%, rgba(255,255,255,0.05) 100%)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)', border: '1px solid rgba(255,255,255,0.2)', boxShadow: 'inset 0 1px 1px rgba(255,255,255,0.2), 0 4px 12px rgba(0,0,0,0.2)' }}
              >
                Begin Program
              </button>
            )}
            {onShare && (
              <button
                onClick={(e) => { e.stopPropagation(); onShare(program); }}
                className="w-9 h-9 rounded-xl bg-blue-500/10 flex items-center justify-center active:bg-blue-500/25 transition-colors"
                title="Share program"
              >
                <svg className="w-4 h-4 text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M7.217 10.907a2.25 2.25 0 100 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186l9.566-5.314m-9.566 7.5l9.566 5.314m0 0a2.25 2.25 0 103.935 2.186 2.25 2.25 0 00-3.935-2.186zm0-12.814a2.25 2.25 0 103.933-2.185 2.25 2.25 0 00-3.933 2.185z" />
                </svg>
              </button>
            )}
            {onDelete && (
              <button
                onClick={(e) => { e.stopPropagation(); onDelete(program.id); }}
                className="w-9 h-9 rounded-xl bg-red-500/10 flex items-center justify-center active:bg-red-500/25 transition-colors"
                title="Delete program"
              >
                <svg className="w-4 h-4 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
                </svg>
              </button>
            )}
          </div>
        </div>

        {/* Tap hint */}
        <div className="flex items-center justify-end mt-4">
          <span className="text-[10px] text-white/40 mr-1 uppercase tracking-[0.2em] font-medium">View Workouts</span>
          <svg className="w-3.5 h-3.5 text-white/40" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
          </svg>
        </div>
      </div>
    </div>
  );
}

// Featured hero counter — tweens from 0 to target over `duration`ms when `visible` is true.
// Remove along with the animated featured hero card if reverting.
function AnimatedCounter({ target, visible, duration = 1200 }) {
  const [val, setVal] = useState(0);
  useEffect(() => {
    if (!visible) return;
    let rafId;
    const start = performance.now();
    function tick(now) {
      const p = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - p, 3);
      setVal(Math.round(eased * target));
      if (p < 1) rafId = requestAnimationFrame(tick);
    }
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [target, visible, duration]);
  return <>{val}</>;
}

// Edit Workout opened from the My Workouts page: Save / Back return there.
const myWorkoutEditPath = (id) => `/clientworkouts/edit/${id}?from=my`;

// My Workouts page: one section per month created (newest first), each with a
// small header ("NOVEMBER 2026" / "EARLIER") and a thin white line between
// months. groups come from utils/workoutMonths.js groupWorkoutsByMonth.
function renderMonthGroups(groups, idPrefix, renderCard) {
  return (
    <div>
      {groups.map((g, gi) => {
        const headingId = `${idPrefix}-${g.key}`;
        return (
          <section
            key={g.key}
            aria-labelledby={headingId}
            data-testid="workout-month-group"
            className={gi > 0 ? 'mt-5 pt-5' : ''}
            style={gi > 0 ? { borderTop: '1px solid rgba(255,255,255,0.22)' } : undefined}
          >
            <h4
              id={headingId}
              className="text-[10px] uppercase font-bold text-white/45 mb-2.5"
              style={{ letterSpacing: '0.3em' }}
            >
              {g.label}
            </h4>
            <div className="space-y-3">{g.items.map(renderCard)}</div>
          </section>
        );
      })}
    </div>
  );
}

export default function Workouts() {
  const { user } = useAuth();
  const showToast = useToast();
  const confirmDialog = useConfirm();
  const { tutorial, startTutorial, completeTutorialAction, skipTutorial } = useTutorial();

  // Pre-launch gates — see client/src/utils/featureFlags.js for the unlock
  // instructions. Apple App Review's demo account never has these flags,
  // so reviewers see the consistent "Coming Soon" state across Featured
  // Workouts, Challenges, and Trainers.
  const featuredUnlocked = useFeatureFlag(FF_FEATURED);
  const challengesUnlocked = useFeatureFlag(FF_CHALLENGES);
  const trainersUnlocked = useFeatureFlag(FF_TRAINERS);
  const [selectedChallenge, setSelectedChallenge] = useState(null);
  const [challengeTab, setChallengeTab] = useState('active');
  const [challengeAccordion, setChallengeAccordion] = useState(null);
  const [programs, setPrograms] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [selectedGroup, setSelectedGroup] = useState(null); // 'browse' | 'my' | 'partners' | 'featured' | null
  const [featuredTransition, setFeaturedTransition] = useState(null); // 'card' | 'full' | 'logo' | 'fade' | null
  const [featuredCardRect, setFeaturedCardRect] = useState(null);
  const featuredCardRef = useRef(null);
  const [selectedProgram, setSelectedProgram] = useState(null);
  const [selectedTrainer, setSelectedTrainer] = useState(null);
  const [previewWorkout, setPreviewWorkout] = useState(null); // template object for detail view
  const [bioExpanded, setBioExpanded] = useState(false);
  const [expandedWorkoutCard, setExpandedWorkoutCard] = useState(null);
  const [expandedExercises, setExpandedExercises] = useState(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [browseSearch, setBrowseSearch] = useState('');
  const [browseSearchOpen, setBrowseSearchOpen] = useState(false);
  const [browseFilter, setBrowseFilter] = useState('all');
  // Set of programIds whose library card is showing its back face. Tap toggles.
  const [flippedLibraryCards, setFlippedLibraryCards] = useState(() => new Set());
  const toggleLibraryFlip = (id) => setFlippedLibraryCards((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const [showNotifications, setShowNotifications] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [streak, setStreak] = useState(0);
  const [streakPhase, setStreakPhase] = useState(0);
  const [prStats, setPrStats] = useState(null);
  const [bodyPartPRs, setBodyPartPRs] = useState([]);
  const [allPRsByMuscle, setAllPRsByMuscle] = useState([]);
  const [expandedPR, setExpandedPR] = useState(null); // key: `${muscle}::${exercise}`
  const [prSortMode, setPrSortMode] = useState('weight'); // 'weight' | 'volume'
  const [lastWorkout, setLastWorkout] = useState(null);
  const [currentProgram, setCurrentProgram] = useState(null); // { name, week }
  const [featuredEnrollment, setFeaturedEnrollment] = useState({ enrolled: false });
  // Featured hero card — counter-roll visibility (animates once when card enters viewport)
  // Uses a callback ref because the Featured view is conditionally rendered —
  // useEffect with ref.current fires too early (before the node exists).
  const [heroStatsVisible, setHeroStatsVisible] = useState(false);
  const heroStatsObserverRef = useRef(null);
  const setHeroStatsRef = useCallback((node) => {
    if (heroStatsObserverRef.current) {
      heroStatsObserverRef.current.disconnect();
      heroStatsObserverRef.current = null;
    }
    if (!node) return;
    // If already in viewport at mount (common for this hero), fire immediately.
    const rect = node.getBoundingClientRect();
    if (rect.top < window.innerHeight && rect.bottom > 0) {
      setHeroStatsVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) setHeroStatsVisible(true); },
      { threshold: 0.3 }
    );
    observer.observe(node);
    heroStatsObserverRef.current = observer;
  }, []);
  const [showCreateMenu, setShowCreateMenu] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [editName, setEditName] = useState('');
  const [selectedWeek, setSelectedWeek] = useState(null); // week number (1-based)
  // Program detail: List (the week / workout cards) or the program builder's
  // sample calendar (Weekly / Monthly, components/ProgramCalendar). Back to
  // List whenever another program is opened, unless it was opened with a
  // view (location state from Create Program / Create a Workout / Edit).
  const [programView, setProgramView] = useState('list'); // 'list' | 'week' | 'month'
  const [programViewWeek, setProgramViewWeek] = useState(0); // 0-based
  // { programId, view, week } to apply when that program opens.
  const pendingProgramViewRef = useRef(null);
  // Begin Program modal state
  const [beginModal, setBeginModal] = useState(null); // program object
  const [beginDateInput, setBeginDateInput] = useState('');
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [conflictInfo, setConflictInfo] = useState(null); // { conflicts: string[], pendingEntries: [] }
  const [beginSaving, setBeginSaving] = useState(false);
  // Optional warm-up prompt state. When non-null we ask the user if they
  // want to run the program's prehab template before the actual workout.
  // Shape: { templateId, date, prehabTemplateId }.
  const [prehabPrompt, setPrehabPrompt] = useState(null);
  // Missed-workouts prompt (see hooks/useMissedWorkoutsPrompt): shows on page
  // open and again on any Start tap until Resume or Skip. From a Start tap,
  // Skip or closing it carries on into the workout they tapped.
  const missedPromptCtl = useMissedWorkoutsPrompt({
    trigger: 'start',
    promptOnLoad: true,
    onProceed: (templateId, date, opts) => navigateToWorkout(templateId, date, { ...opts, skipMissedCheck: true }),
    onResolved: () => { fetchData().catch(() => {}); },
  });
  // Add Workout modal state
  const [addWorkoutModal, setAddWorkoutModal] = useState(null); // template object
  const [addDateInput, setAddDateInput] = useState('');
  const [showAddDatePicker, setShowAddDatePicker] = useState(false);
  const [addConflictInfo, setAddConflictInfo] = useState(null);
  // Move-to-Program modal state (My Workouts flat list)
  const [moveTemplateModal, setMoveTemplateModal] = useState(null); // template object
  const [moveTemplateBusy, setMoveTemplateBusy] = useState(false);
  // Move dialog's "New Program" name (null = the field is closed).
  const [moveNewProgramName, setMoveNewProgramName] = useState(null);
  // Rename-workout modal state (My Workouts cards). renameModal holds the
  // template being renamed; renameValue is the live input text.
  const [renameModal, setRenameModal] = useState(null); // template object
  const [renameValue, setRenameValue] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  // "Log as you go" (main card, nothing scheduled): same Start Empty
  // Workout name prompt as the Calendar, for today's date.
  const [logAsYouGoName, setLogAsYouGoName] = useState(null); // null = closed
  const [logAsYouGoSaving, setLogAsYouGoSaving] = useState(false);
  const [logAsYouGoError, setLogAsYouGoError] = useState('');
  // Create a Workout name prompt (create menu) — opens the session screen in create mode.
  const [createWorkoutOpen, setCreateWorkoutOpen] = useState(false);
  // Share program state
  const [shareModal, setShareModal] = useState(null); // program object
  const [prToShare, setPrToShare] = useState(null); // PR the Share PR screen is open for
  const [shareInput, setShareInput] = useState('');
  const [shareLoading, setShareLoading] = useState(false);
  const [shareResult, setShareResult] = useState(null); // { success, message }
  // Invite (share browse workout) state
  const [inviteModal, setInviteModal] = useState(null); // template object
  const [inviteInput, setInviteInput] = useState('');
  const [inviteLoading, setInviteLoading] = useState(false);
  const [inviteResult, setInviteResult] = useState(null);
  const [pendingShares, setPendingShares] = useState([]);
  // Focus traps for the various dialog modals rendered by this page.
  const inviteTrapRef = useFocusTrap(!!inviteModal);
  const prehabTrapRef = useFocusTrap(!!prehabPrompt);
  const beginModalTrapRef = useFocusTrap(!!beginModal && !conflictInfo);
  const conflictTrapRef = useFocusTrap(!!conflictInfo);
  const addWorkoutTrapRef = useFocusTrap(!!addWorkoutModal && !addConflictInfo);
  const addConflictTrapRef = useFocusTrap(!!addConflictInfo);
  const shareTrapRef = useFocusTrap(!!shareModal);
  const moveTemplateTrapRef = useFocusTrap(!!moveTemplateModal);
  const renameTrapRef = useFocusTrap(!!renameModal);
  const [undoToast, setUndoToast] = useState(null); // { message, undoFn, commitFn }
  const [acceptedSharesMap, setAcceptedSharesMap] = useState({}); // { programId: { senderName, senderUsername, senderPhoto } }
  const [shareUsers, setShareUsers] = useState([]); // all users for share picker
  const [shareUserSearch, setShareUserSearch] = useState('');
  // Trainer application state
  const [trainerApp, setTrainerApp] = useState(null); // { status, message, created_at } | null
  const [trainerAppLoading, setTrainerAppLoading] = useState(false);
  const [trainerAppMsg, setTrainerAppMsg] = useState('');
  const [showTrainerForm, setShowTrainerForm] = useState(false);
  const [trainerAppSubmitting, setTrainerAppSubmitting] = useState(false);
  // Next workout card state
  const [nextWorkoutInfo, setNextWorkoutInfo] = useState(null);
  const [totalWorkouts, setTotalWorkouts] = useState(0);
  const [workoutsThisMonth, setWorkoutsThisMonth] = useState(0); // { status, templateName, templateId, date, dayLabel }
  const navigate = useNavigate();
  const location = useLocation();
  const beginDateRef = useRef(null);
  const addDateRef = useRef(null);
  // Coalesces revalidation fetches triggered by visibility-change + the
  // midnight-rollover timer so two refreshes can't race and write to
  // setNextWorkoutInfo out of order.
  const inFlightFetchRef = useRef(false);
  const [tutorialPointer, setTutorialPointer] = useState(null); // 'create' | null
  const [pointerRect, setPointerRect] = useState(null);

  // Open a specific section when navigated to with state (e.g. from FeaturedWorkoutSession back button)
  useEffect(() => {
    if (location.state?.openSection) {
      setSelectedGroup(location.state.openSection);
      // Open a program straight onto its sample calendar (program builder).
      if (location.state.openProgram) {
        const view = location.state.programView;
        pendingProgramViewRef.current = {
          programId: location.state.openProgram,
          view: view === 'month' || view === 'week' ? view : 'list',
          week: Number(location.state.programWeek) || 0,
        };
        setSelectedProgram(location.state.openProgram);
        setSelectedWeek(null);
        setEditMode(false);
      }
      // Clear the state so it doesn't re-trigger on re-render
      window.history.replaceState({}, '');
    }
  }, [location.key]);

  // Pull-to-refresh state
  const [refreshing, setRefreshing] = useState(false);
  const pullStartY = useRef(0);
  const pullDist = useRef(0);
  const [pullOffset, setPullOffset] = useState(0);

  // Check for tutorial pointer in URL
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('tutorialPointer') === 'create') {
      setTutorialPointer('create');
      // Clean up URL
      navigate('/', { replace: true });
    }
  }, [location.search]);

  // Measure pointer target after loading completes
  useEffect(() => {
    if (!tutorialPointer || loading) return;
    const tryMeasure = () => {
      const el = document.querySelector('[data-tutorial="create-btn"]');
      if (!el) return;
      requestAnimationFrame(() => {
        setPointerRect(el.getBoundingClientRect());
      });
    };
    const timerId = setTimeout(tryMeasure, 300);
    return () => clearTimeout(timerId);
  }, [tutorialPointer, loading]);

  useEffect(() => { window.scrollTo(0, 0); }, []);

  useEffect(() => {
    const pending = pendingProgramViewRef.current;
    if (pending && selectedProgram != null && pending.programId === selectedProgram) {
      pendingProgramViewRef.current = null;
      setProgramView(pending.view);
      setProgramViewWeek(pending.week);
      return;
    }
    setProgramView('list');
    setProgramViewWeek(0);
  }, [selectedProgram]);

  // Fetch trainer application status when viewing partners page
  useEffect(() => {
    if (selectedGroup !== 'partners' || user?.role === 'trainer') return;
    setTrainerAppLoading(true);
    api('/auth/trainer-application')
      .then(data => { setTrainerApp(data.application); })
      .catch(() => {})
      .finally(() => setTrainerAppLoading(false));
  }, [selectedGroup, user?.role]);

  // opts.fromCache: run the same loader on the saved copies (savedPath) so
  // the screen paints instantly / offline; otherwise fetch live and refresh
  // the saved copies.
  async function fetchData(opts = {}) {
    const { fromCache, ...reqOpts } = opts;
    const get = fromCache ? (p) => savedPath(p) : (p, o) => loadPath(p, o);
    opts = reqOpts;
    // Use local date parts to avoid UTC timezone shift
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;

    const [progs, tmpls, sessions, shares, accepted, prStatsData, scheduleData, completedData, bodyPartPRData, allPRsByMuscleData] = await Promise.all([
      get('/programs', opts), get('/templates', opts), get('/sessions', opts),
      get('/sharing/pending', opts).catch(() => []), get('/sharing/accepted', opts).catch(() => ({})),
      get('/pbs/stats', opts).catch(() => null),
      get(`/schedule?from=${todayStr}&to=${tomorrowStr}`, opts).catch(() => []),
      get('/sessions/completed', opts).catch(() => []),
      get('/pbs/by-body-part', opts).catch(() => []),
      get('/pbs/all-by-muscle', opts).catch(() => []),
    ]);

    // Lazy-fetch featured enrollment — only if a featured program exists
    let fullScheduleData = null;
    const featuredProg = progs.find(p => p.isFeatured);
    if (featuredProg) {
      const futureDate = new Date(today);
      futureDate.setDate(futureDate.getDate() + 90);
      const futureDateStr = `${futureDate.getFullYear()}-${String(futureDate.getMonth() + 1).padStart(2, '0')}-${String(futureDate.getDate()).padStart(2, '0')}`;
      fullScheduleData = await get(`/schedule?from=${todayStr}&to=${futureDateStr}`, opts).catch(() => []);
    }
    setPrStats(prStatsData);
    setBodyPartPRs(bodyPartPRData || []);
    setAllPRsByMuscle(allPRsByMuscleData || []);
    const restTemplateIds = new Set(tmpls.filter(t => t.isRest).map(t => t.id));
    const nonRestCompleted = completedData.filter(c => !restTemplateIds.has(c.templateId));
    setTotalWorkouts(nonRestCompleted.length);
    const monthPrefix = todayStr.slice(0, 7); // "YYYY-MM"
    setWorkoutsThisMonth(nonRestCompleted.filter(c => c.date && c.date.startsWith(monthPrefix)).length);

    // Compute last workout
    if (nonRestCompleted.length > 0) {
      const sorted = [...nonRestCompleted].sort((a, b) => b.date.localeCompare(a.date));
      const last = sorted[0];
      const tmpl = tmpls.find(t => t.id === last.templateId);
      // Prefer the session's server-side display name (the day's own rename,
      // else the template's current name).
      const lastSession = sessions.find(s => s.templateId === last.templateId && s.date === last.date);
      const daysAgo = Math.floor((today - new Date(last.date + 'T00:00:00')) / 86400000);
      const ago = daysAgo === 0 ? 'Today' : daysAgo === 1 ? 'Yesterday' : `${daysAgo} days ago`;
      setLastWorkout({ name: lastSession?.templateName || tmpl?.name || 'Workout', ago });
    }

    setPrograms(progs);
    setTemplates(tmpls);
    setPendingShares(shares || []);
    setAcceptedSharesMap(accepted || {});

    // Compute next workout info
    const todaySchedule = scheduleData.find(s => s.date === todayStr);
    const tomorrowSchedule = scheduleData.find(s => s.date === tomorrowStr);
    // Session-existence fallback: if a session row exists for today (started
    // but not completed), surface it as "Resume" regardless of whether the
    // schedule_days lookup found a matching entry. Covers schedule rows that
    // weren't written (e.g. /sessions/start-empty path), date-format edge
    // cases between schedule_days.schedule_date (DATE) and the client's local
    // todayStr, and workouts started from a non-schedule entry point.
    // Only sessions with something actually logged count: opening a workout
    // creates an empty session shell, and if that workout is then removed
    // from the Calendar the shell must not keep the card on "Resume".
    const todayInProgressSession = sessions.find(s =>
      s.date === todayStr && s.templateId != null && !s.completed && s.hasLoggedData
    );
    const todayCompleted = todaySchedule && todaySchedule.templateId
      ? completedData.some(c => c.templateId === todaySchedule.templateId && c.date === todayStr)
      : (todayInProgressSession
          ? completedData.some(c => c.templateId === todayInProgressSession.templateId && c.date === todayStr)
          : false);
    const todayStarted = todaySchedule && todaySchedule.templateId && !todaySchedule.isRest
      ? sessions.some(s => s.templateId === todaySchedule.templateId && s.date === todayStr)
      : !!todayInProgressSession;

    // If today's workout was completed, surface that on nextWorkoutInfo so the
    // card's bottom-left button can deeplink to the summary regardless of what
    // the card itself ends up displaying (today's workout or tomorrow's).
    const completedTemplateId = (todaySchedule?.templateId) ?? todayInProgressSession?.templateId;
    const completedToday = todayCompleted
      ? {
          templateId: completedTemplateId,
          // Shown as the card title ("<name> Completed") once today is done.
          // Schedule + session names are server display names (the day's own
          // rename, else the template's current name).
          templateName: todaySchedule?.templateName
            || sessions.find(s => s.templateId === completedTemplateId && s.date === todayStr)?.templateName
            || tmpls.find(t => t.id === completedTemplateId)?.name
            || 'Workout',
          date: todayStr,
        }
      : null;

    if (todaySchedule && todaySchedule.templateId && !todaySchedule.isRest && !todayCompleted) {
      // Today has an active workout that's not completed
      setNextWorkoutInfo({
        status: todayStarted ? 'resume' : 'start',
        templateName: todaySchedule.templateName,
        templateId: todaySchedule.templateId,
        date: todayStr,
        dayLabel: 'Today',
        completedToday,
      });
    } else if (todayInProgressSession && !todayCompleted) {
      // Schedule lookup found nothing for today (or didn't match), but a
      // session row exists and isn't completed — the user has an in-progress
      // workout and the card should let them return to it.
      const tmpl = tmpls.find(t => t.id === todayInProgressSession.templateId);
      setNextWorkoutInfo({
        status: 'resume',
        templateName: todayInProgressSession.templateName || tmpl?.name || 'Workout',
        templateId: todayInProgressSession.templateId,
        date: todayStr,
        dayLabel: 'Today',
        completedToday,
      });
    } else if (todaySchedule && todaySchedule.isRest && !todayCompleted) {
      // Today is a rest day — show that first before looking at tomorrow
      setNextWorkoutInfo({ status: 'rest', dayLabel: 'Today', completedToday });
    } else {
      // Today is done/empty — look at tomorrow
      if (tomorrowSchedule && tomorrowSchedule.templateId && !tomorrowSchedule.isRest) {
        setNextWorkoutInfo({
          status: 'upcoming',
          templateName: tomorrowSchedule.templateName,
          templateId: tomorrowSchedule.templateId,
          date: tomorrowStr,
          dayLabel: 'Tomorrow',
          completedToday,
        });
      } else if (tomorrowSchedule && tomorrowSchedule.isRest) {
        setNextWorkoutInfo({ status: 'rest', dayLabel: 'Tomorrow', completedToday });
      } else {
        setNextWorkoutInfo({ status: 'none', completedToday });
      }
    }

    // Compute current program from the templateId the card is actually about
    // to display — mirrors the same precedence as nextWorkoutInfo above so a
    // rest-day "Today" card doesn't end up labeled with tomorrow's program.
    let displayedTemplateId = null;
    if (todaySchedule?.templateId && !todaySchedule.isRest && !todayCompleted) {
      displayedTemplateId = todaySchedule.templateId;
    } else if (todayInProgressSession && !todayCompleted) {
      displayedTemplateId = todayInProgressSession.templateId;
    } else if (tomorrowSchedule?.templateId && !tomorrowSchedule.isRest) {
      displayedTemplateId = tomorrowSchedule.templateId;
    }
    if (displayedTemplateId) {
      const tmpl = tmpls.find(t => t.id === displayedTemplateId);
      if (import.meta.env.DEV && !tmpl) {
        console.warn(`[next-workout] displayedTemplateId ${displayedTemplateId} not found in tmpls — schedule references a missing template`);
      }
      if (tmpl && tmpl.programId) {
        const prog = progs.find(p => p.id === tmpl.programId);
        if (prog) {
          // Compute week from sortOrder (7 days per week, 0-indexed)
          const week = Math.floor((tmpl.sortOrder || 0) / 7) + 1;
          setCurrentProgram({ name: prog.name, week });
        } else {
          setCurrentProgram(null);
        }
      } else {
        setCurrentProgram(null);
      }
    } else {
      setCurrentProgram(null);
    }

    // Compute featured program enrollment — check if user has scheduled featured workouts
    if (featuredProg) {
      const featuredTemplateIds = new Set(tmpls.filter(t => t.programId === featuredProg.id).map(t => t.id));
      const completedTemplateIds = new Set(completedData.map(c => `${c.templateId}-${c.date}`));
      // Find scheduled featured workouts from today onwards that are not completed and not rest days
      const upcomingFeatured = (fullScheduleData || [])
        .filter(s => s.templateId && featuredTemplateIds.has(s.templateId) && !s.isRest)
        .filter(s => !completedTemplateIds.has(`${s.templateId}-${s.date}`))
        .sort((a, b) => a.date.localeCompare(b.date));

      const hasAnyScheduled = (fullScheduleData || []).some(s => featuredTemplateIds.has(s.templateId));

      if (hasAnyScheduled && upcomingFeatured.length > 0) {
        const next = upcomingFeatured[0];
        const nextTmpl = tmpls.find(t => t.id === next.templateId);
        const groupToDay = {
          wills_hypertrophy_chest_a: 'chest', wills_hypertrophy_chest_b: 'chest',
          wills_hypertrophy_bis_rds_a: 'bis-rds', wills_hypertrophy_bis_rds_b: 'bis-rds',
          wills_hypertrophy_quads_a: 'quads', wills_hypertrophy_quads_b: 'quads',
          wills_hypertrophy_tris_shoulders_a: 'tris-shoulders', wills_hypertrophy_tris_shoulders_b: 'tris-shoulders',
          wills_hypertrophy_back_traps_a: 'back-traps', wills_hypertrophy_back_traps_b: 'back-traps',
          wills_hypertrophy_glutes_hams_a: 'glutes-hams', wills_hypertrophy_glutes_hams_b: 'glutes-hams',
        };
        const dayKey = nextTmpl ? (groupToDay[nextTmpl.groupId] || null) : null;
        const week = nextTmpl ? Math.floor((nextTmpl.sortOrder || 0) / 7) + 1 : 1;
        setFeaturedEnrollment({ enrolled: true, nextTemplateId: next.templateId, nextDate: next.date, nextDay: dayKey, nextWeek: week });
      } else if (hasAnyScheduled) {
        // Enrolled but all workouts completed
        setFeaturedEnrollment({ enrolled: true, nextTemplateId: null, nextDate: null, nextDay: null, nextWeek: null });
      } else {
        setFeaturedEnrollment({ enrolled: false });
      }
    } else {
      setFeaturedEnrollment({ enrolled: false });
    }

    // Calculate streak — consecutive days with a session going back from today (exclude rest days)
    const nonRestSessions = sessions.filter(s => !restTemplateIds.has(s.templateId));
    const sessionDates = new Set(nonRestSessions.map((s) => s.date));
    let count = 0;
    // Start from today; if today has no session, start from yesterday
    let startDay = new Date(today);
    if (!sessionDates.has(todayStr)) {
      startDay.setDate(startDay.getDate() - 1);
    }
    for (let d = startDay; ; d.setDate(d.getDate() - 1)) {
      const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (sessionDates.has(dateStr)) {
        count++;
      } else {
        break;
      }
    }
    setStreak(count);
  }

  // Rest day, add to a day, rename, delete, move, reorder: queued edits
  // (decision 10). The change shows right away; offline it's sent on
  // reconnect (counted in "N changes waiting to sync"). Refreshes this screen
  // from the server once it lands, or from the (already updated) saved copies
  // while it waits. Rejects when the server refuses it.
  async function saveEdit(request, patch, { refresh = true } = {}) {
    const result = await queueEdit({ ...request, patch });
    if (refresh) {
      const reload = result.outcome === 'sent' ? fetchData() : fetchData({ fromCache: true });
      reload.catch(() => {});
    }
    return result;
  }

  async function markRestDay() {
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    try {
      const days = [{ date: todayStr, isRest: true }];
      await saveEdit({ path: '/schedule', method: 'PUT', body: { schedule: days } }, { kind: 'schedule', days });
    } catch (err) {
      if (import.meta.env.DEV) console.error('Failed to mark rest day:', err);
      showToast(err.message || 'Failed to save. Please try again.', 'error');
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    let liveDone = false;
    // Saved copy first: paints instantly and works offline. Skipped when
    // there's no saved copy yet (first visit) — then the live load decides.
    fetchData({ fromCache: true })
      .then(() => {
        if (liveDone || controller.signal.aborted) return;
        setLoading(false);
        markShowingCached('workouts-home', savedAt('/programs'));
      })
      .catch(() => {});
    fetchData({ signal: controller.signal })
      .then(() => { setLoadError(null); clearShowingCached('workouts-home'); })
      .catch((err) => {
        if (err.name === 'AbortError') return undefined;
        // Show the saved copy if there is one (it may have finished
        // restoring after the first look); error only without it.
        if (savedAt('/programs') == null) { setLoadError('Failed to load workouts'); return undefined; }
        return fetchData({ fromCache: true })
          .then(() => markShowingCached('workouts-home', savedAt('/programs'), { immediate: true }))
          .catch(() => setLoadError('Failed to load workouts'));
      })
      .finally(() => { liveDone = true; setLoading(false); });
    return () => { controller.abort(); clearShowingCached('workouts-home'); };
  }, []);

  // Refresh data when user returns to page (e.g. after completing a workout).
  // Gated by inFlightFetchRef so foreground/background flicker doesn't kick off
  // overlapping fetches that race to setNextWorkoutInfo.
  useEffect(() => {
    function handleVisibility() {
      if (document.visibilityState !== 'visible' || inFlightFetchRef.current) return;
      inFlightFetchRef.current = true;
      fetchData()
        .catch(() => {})
        .finally(() => { inFlightFetchRef.current = false; });
    }
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  // Re-fetch right after midnight so the "Today/Tomorrow" copy on the Your
  // Next Workout card stays accurate for users who leave the app foregrounded
  // overnight (e.g. logging an evening workout then scrolling stats). Re-arms
  // itself after each fire.
  useEffect(() => {
    let timeoutId;
    function scheduleMidnightRefresh() {
      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
      timeoutId = setTimeout(() => {
        if (!inFlightFetchRef.current) {
          inFlightFetchRef.current = true;
          fetchData()
            .catch(() => {})
            .finally(() => { inFlightFetchRef.current = false; });
        }
        scheduleMidnightRefresh();
      }, midnight.getTime() - now.getTime());
    }
    scheduleMidnightRefresh();
    return () => { if (timeoutId) clearTimeout(timeoutId); };
  }, []);

  // Breathing blob animation for streak card + featured waveform
  const [wavePhase, setWavePhase] = useState(0);
  useEffect(() => {
    if (streak <= 0 && selectedGroup !== 'featured') return;
    const interval = setInterval(() => {
      setStreakPhase(p => (p + 1) % 100);
      setWavePhase(p => (p + 1) % 1000);
    }, 80);
    return () => clearInterval(interval);
  }, [streak, selectedGroup]);

  async function openBeginProgram(e, program) {
    e.stopPropagation();
    setBeginModal(program);
    // Program builder "Day 1 is Monday": open on the date picker, set to the
    // next Monday (today if it is one) — still editable. Same flow after that.
    const startWeekday = startWeekdayOf(program);
    setBeginDateInput(startWeekday == null ? '' : nextDateOnWeekday(startWeekday));
    setShowDatePicker(startWeekday != null);
    setConflictInfo(null);
    completeTutorialAction('begin-program-tapped');
  }

  function closeBeginModal() {
    setBeginModal(null);
    setBeginDateInput('');
    setShowDatePicker(false);
    setConflictInfo(null);
  }

  function buildEntries(program, startDate) {
    // Schedule every template in the program. Library programs ship with
    // unique templates per week (e.g. Nippard PPL = 16 weeks × 7 days =
    // 112 templates), so anything less than .templates clips the calendar
    // to a partial program. User-built programs with only a handful of
    // templates still get every template scheduled — same behavior as
    // before for that case.
    const templatesToSchedule = program.templates;
    return templatesToSchedule.map((t, i) => {
      const date = new Date(startDate);
      date.setDate(date.getDate() + i);
      const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      return { date: dateStr, templateId: t.id, isRest: t.isRest || false, displayDate: date };
    });
  }

  async function tryApply(program, startDate) {
    if (!program || beginSaving) return;
    const programId = program.id;
    const entries = buildEntries(program, startDate);
    if (tutorial.active) {
      await applyEntries(entries);
      return;
    }
    setBeginSaving(true);
    try {
      const fromDate = entries[0].date;
      const toDate = entries[entries.length - 1].date;
      const schedule = await api(`/schedule?from=${fromDate}&to=${toDate}`);
      if (beginModal?.id !== programId) return;
      const conflicts = entries
        .filter((e) => schedule.some((s) => s.date === e.date && s.templateId))
        .map((e) => {
          const existing = schedule.find((s) => s.date === e.date && s.templateId);
          const dayLabel = `${DAY_NAMES_FULL[e.displayDate.getDay()]}, ${e.displayDate.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`;
          return { dayLabel, workoutName: existing?.templateName || 'Unknown workout' };
        });
      if (conflicts.length > 0) {
        setConflictInfo({ conflicts, pendingEntries: entries });
      } else {
        await applyEntries(entries);
      }
    } catch (err) {
      showToast(err.message || 'Failed to load schedule. Please try again.', 'error');
    } finally {
      setBeginSaving(false);
    }
  }

  async function applyEntries(entries) {
    try {
      if (!tutorial.active) {
        await api('/schedule', {
          method: 'PUT',
          body: JSON.stringify({
            schedule: entries.map(({ date, templateId, isRest }) => ({ date, templateId, isRest: isRest || false })),
            // Posts a "started a program" event to the community feed.
            programStartId: beginModal?.id,
          }),
        });
      }
      completeTutorialAction('begin-confirmed');
      closeBeginModal();
      navigate(tutorial.active ? '/calendar?tutorialDone=1' : '/calendar');
    } catch (err) {
      showToast(err.message || 'Failed to save schedule. Please try again.', 'error');
    }
  }

  async function handleStartToday() {
    if (!beginModal) return;
    await tryApply(beginModal, new Date());
  }

  async function handleBeginDate() {
    if (!beginModal || !beginDateInput) return;
    await tryApply(beginModal, new Date(beginDateInput + 'T00:00:00'));
  }

  // "Or share externally" row (Share / Messenger / Instagram) for a workout,
  // or with { program: true } for a program.
  function renderExternalShareButtons(name, { program = false } = {}) {
    const text = program
      ? `Try the ${name ? `${workoutLabel(name)} ` : ''}program on the RepLab app! 💪\n\n${APP_SHARE_FOOTER}`
      : `Try ${name ? `this workout ${workoutLabel(name)}` : 'this workout'} on the RepLab app! 💪\n\n${APP_SHARE_FOOTER}`;
    return <ExternalShareButtons text={text} />;
  }

  // Guard: api() can resolve to {} if the response is 2xx but empty/unparseable
  // (e.g. Vite dev SPA-fallback HTML when the backend is briefly unreachable,
  // or an empty 204). Coerce anything non-array to [] before storing.
  const setShareUsersSafe = (v) => setShareUsers(Array.isArray(v) ? v : []);

  function openShareModal(program) {
    // Results populate from the debounced search effect below once the user
    // types 2+ chars. Loading the full directory up-front is no longer allowed
    // by /sharing/users — that endpoint requires a `q` query for privacy.
    setShareResult(null); setShareInput(''); setShareUserSearch(''); setShareUsers([]); setShareModal(program);
  }

  function openInviteModal(template) {
    setInviteResult(null); setInviteInput(''); setShareUserSearch(''); setShareUsers([]); setInviteModal(template);
  }

  // Debounced search against /sharing/users. Fires whenever a share/invite
  // modal is open — empty query is allowed now (server returns the first 25
  // users alphabetically) so the picker shows a default list as soon as the
  // modal opens, then filters in-place as the user types. 200ms debounce
  // keeps us from spamming the API on every keystroke.
  useEffect(() => {
    if (!shareModal && !inviteModal) return;
    const q = shareUserSearch.trim();
    let cancelled = false;
    const handle = setTimeout(() => {
      api(`/sharing/users?q=${encodeURIComponent(q)}`)
        .then((v) => { if (!cancelled) setShareUsersSafe(v); })
        .catch(() => { if (!cancelled) setShareUsers([]); });
    }, 200);
    return () => { cancelled = true; clearTimeout(handle); };
  }, [shareUserSearch, shareModal, inviteModal]);

  async function handleShareProgram() {
    if (!shareInput.trim() || !shareModal) return;
    setShareLoading(true);
    setShareResult(null);
    try {
      const data = await api('/sharing/send', { method: 'POST', body: JSON.stringify({ programId: shareModal.id, recipientIdentifier: shareInput.trim() }) });
      setShareResult({ success: true, message: `Shared with ${data.recipientName}!` });
      setShareInput('');
    } catch (err) {
      setShareResult({ success: false, message: err.message || 'Failed to share' });
    } finally {
      setShareLoading(false);
    }
  }

  async function handleSendInvite() {
    if (!inviteInput.trim() || !inviteModal) return;
    setInviteLoading(true);
    setInviteResult(null);
    try {
      const data = await api('/sharing/invite', { method: 'POST', body: JSON.stringify({ templateId: inviteModal.id, recipientIdentifier: inviteInput.trim() }) });
      setInviteResult({ success: true, message: `Invited ${data.recipientName}!` });
      setInviteInput('');
    } catch (err) {
      // After a timeout + Retry, the first attempt may already have reached
      // the server — its duplicate guard then answers "already invited",
      // which means the invite did go through.
      if (err?.status === 400 && /already invited/i.test(err.message || '')) {
        setInviteResult({ success: true, message: 'Invite sent!' });
        setInviteInput('');
        return;
      }
      setInviteResult({ success: false, message: err.message || 'Failed to invite' });
    } finally {
      setInviteLoading(false);
    }
  }

  async function handleAcceptShare(shareId) {
    try {
      const result = await api(`/sharing/${shareId}/accept`, { method: 'POST' });
      const share = pendingShares.find(s => s.id === shareId);
      setPendingShares(prev => prev.filter(s => s.id !== shareId));

      if (result.type === 'invite' && share) {
        // Workout invites: the server copied the workout into this user's
        // My Workouts (result.template is the copy). Refresh, then open the
        // add-to-calendar modal on it.
        const [progs, tmpls] = await Promise.all([api('/programs'), api('/templates')]);
        setPrograms(progs);
        setTemplates(tmpls);
        const templateId = result.template?.id ?? share.templateId;
        const template = tmpls.find(t => t.id === templateId);
        if (template) {
          openAddWorkout(template);
        }
      } else {
        // For program shares, refresh programs and templates
        const [progs, tmpls] = await Promise.all([api('/programs'), api('/templates')]);
        setPrograms(progs);
        setTemplates(tmpls);
      }
    } catch (err) {
      showToast(err.message || 'Failed to accept', 'error');
    }
  }

  function handleDeclineShare(shareId) {
    const share = pendingShares.find(s => s.id === shareId);
    setPendingShares(prev => prev.filter(s => s.id !== shareId));
    setUndoToast({
      message: `Declined ${share?.programName || share?.templateName || 'workout'}`,
      undoFn: () => {
        if (share) setPendingShares(prev => [...prev, share]);
      },
      commitFn: async () => {
        try {
          await api(`/sharing/${shareId}/decline`, { method: 'POST' });
        } catch (err) {
          // Restore on error
          if (share) setPendingShares(prev => [...prev, share]);
        }
      },
    });
  }

  async function submitTrainerApplication() {
    setTrainerAppSubmitting(true);
    try {
      await api('/auth/apply-trainer', { method: 'POST', body: JSON.stringify({ message: trainerAppMsg }) });
      setTrainerApp({ status: 'pending', message: trainerAppMsg, created_at: new Date().toISOString() });
      setShowTrainerForm(false);
      setTrainerAppMsg('');
    } catch (err) {
      showToast(err.message || 'Failed to submit application', 'error');
    } finally {
      setTrainerAppSubmitting(false);
    }
  }

  function openAddWorkout(template) {
    setAddWorkoutModal(template);
    setAddDateInput('');
    setShowAddDatePicker(false);
    setAddConflictInfo(null);
  }

  function closeAddWorkoutModal() {
    setAddWorkoutModal(null);
    setAddDateInput('');
    setShowAddDatePicker(false);
    setAddConflictInfo(null);
  }

  async function tryAddWorkout(template, date) {
    if (!template) return;
    try {
      // User-local YYYY-MM-DD — avoids the UTC rollover bug where a user in
      // Sydney logging at 11pm Monday would send Tuesday's date.
      const dateStr = date.toLocaleDateString('en-CA');
      // Tutorial saves nothing, so skip the conflict check — its popup sits
      // under the tutorial overlay and would leave the user stuck.
      if (tutorial.active) {
        await applyAddWorkout({ date: dateStr, templateId: template.id });
        return;
      }
      const schedule = await api(`/schedule?from=${dateStr}&to=${dateStr}`);
      const existing = schedule.find((s) => s.date === dateStr && s.templateId);
      if (existing) {
        setAddConflictInfo({
          dayName: `${DAY_NAMES_FULL[date.getDay()]}, ${date.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`,
          workoutName: existing.templateName || 'Unknown workout',
          entry: { date: dateStr, templateId: template.id },
        });
      } else {
        await applyAddWorkout({ date: dateStr, templateId: template.id });
      }
    } catch (err) {
      showToast(err.message || 'Failed to add workout. Please try again.', 'error');
    }
  }

  async function applyAddWorkout(entry) {
    try {
      if (!tutorial.active) {
        await saveEdit(
          { path: '/schedule', method: 'PUT', body: { schedule: [entry] } },
          { kind: 'schedule', days: [entry] },
          { refresh: false },
        );
      }
      closeAddWorkoutModal();
      if (tutorial.active) {
        skipTutorial();
        navigate('/calendar?tutorialDone=1');
      } else {
        navigate('/calendar');
      }
    } catch (err) {
      showToast(err.message || 'Failed to save. Please try again.', 'error');
    }
  }

  async function handleAddToday() {
    if (!addWorkoutModal) return;
    await tryAddWorkout(addWorkoutModal, new Date());
  }

  async function handleAddDate() {
    if (!addWorkoutModal || !addDateInput) return;
    await tryAddWorkout(addWorkoutModal, new Date(addDateInput + 'T00:00:00'));
  }

  // Build enriched program list by matching templates to their programId
  function getEnrichedPrograms() {
    return programs.map((p) => {
      // Hide prehab templates from the weekly grid — they're optional
      // warm-ups invoked via the Begin Workout popup, not standalone days.
      const programTemplates = (templates || [])
        .filter((t) => t.programId === p.id && !t.isPrehab)
        .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
      const nonRest = programTemplates.filter((t) => !t.isRest);
      const totalExercises = nonRest.reduce((sum, t) => sum + (t.exercises?.length || 0), 0);
      const colorMap = buildProgramColorMap(programTemplates);
      return {
        ...p,
        templates: programTemplates,
        weekCount: Math.max(1, Math.ceil(programTemplates.length / 7)),
        workoutCount: nonRest.length,
        exerciseCount: totalExercises,
        colorMap,
      };
    });
  }

  const enrichedPrograms = getEnrichedPrograms();
  // Browse list excludes featured programs — Will's Hypertrophy lives in the
  // dedicated Featured Workouts card on the homepage instead. Re-include later
  // by dropping the !isFeatured guard.
  // Client-side ordering pin for the Browse Library. Programs not listed
  // here fall to the bottom and keep their existing sort_order. Match by
  // case-insensitive substring so quote/character variants don't break the
  // mapping.
  const BROWSE_LIBRARY_ORDER = [
    'nippard',          // Jeff Nippard's Push Pull Legs
    '5000 rep',         // Muscle & Fitness 5000 Rep Arm Specialization
    'stoppani',         // Jim Stoppani's Shortcut to Shred
    'smolov',           // Smolov Squat & Bench Program
    'mentzer',          // Mike Mentzer Workout
    'summer shred',     // Summer Shred
    'gallant',          // Robin Gallant's Intensive Max Glute Hypertrophy
    'katie sonier',     // Katie Sonier's 6-Week Glute Building Program
  ];
  const browseLibraryRank = (p) => {
    const n = (p.name || '').toLowerCase();
    const idx = BROWSE_LIBRARY_ORDER.findIndex((needle) => n.includes(needle));
    return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
  };
  const browsePrograms = enrichedPrograms
    .filter((p) => p.userId === null && !p.isFeatured)
    .slice()
    .sort((a, b) => {
      const ra = browseLibraryRank(a);
      const rb = browseLibraryRank(b);
      if (ra !== rb) return ra - rb;
      // Tie-break for unlisted programs: preserve existing sort_order, then id.
      return (a.sortOrder || 0) - (b.sortOrder || 0) || (a.id - b.id);
    });
  const myPrograms = enrichedPrograms.filter((p) => p.userId !== null);

  // If the active browse-library filter no longer matches any program (e.g., the
  // category was emptied), drop back to 'All' so the user isn't stuck on an
  // invisible filter with zero results.
  const browseAvailableTypes = useMemo(
    () => new Set(browsePrograms.map((p) => p.programType).filter(Boolean)),
    [browsePrograms],
  );
  useEffect(() => {
    if (browseFilter !== 'all' && !browseAvailableTypes.has(browseFilter)) {
      setBrowseFilter('all');
    }
  }, [browseFilter, browseAvailableTypes]);

  // Bottom-nav play button: BottomNav sends { startToday } in location state.
  // Once the next-workout card has loaded, run the same flow as its
  // "Start Now" / "Resume" button. Rest days, finished days and empty days
  // just land on this page, where the card explains what's next.
  const startTodayRequest = location.state?.startToday;
  useEffect(() => {
    if (!startTodayRequest || !nextWorkoutInfo) return;
    navigate(location.pathname + location.search, { replace: true, state: {} });
    const info = nextWorkoutInfo;
    if (info.templateId && (info.status === 'start' || info.status === 'resume')) {
      navigateToWorkout(info.templateId, info.date);
    } else if (info.completedToday) {
      showToast("Today's workout is done");
    } else {
      showToast('No workout scheduled for today');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startTodayRequest, nextWorkoutInfo]);

  // Navigate to the right workout flow based on whether the template belongs to a featured program
  function navigateToWorkout(templateId, date, opts = {}) {
    const { skipPrehab = false, skipMissedCheck = false } = opts;

    // Unresolved missed workouts → ask Resume / Skip before starting anything.
    if (!skipMissedCheck && missedPromptCtl.guardStart(templateId, date, opts)) return;

    const tmpl = templates.find(t => t.id === templateId);

    // Optional warm-up gate: if the workout's program has a prehab template
    // attached (Robin Gallant lower/upper body prehab), prompt the user
    // before launching the actual session. Yes → run prehab session at the
    // same date; No → proceed straight to the workout.
    if (!skipPrehab && tmpl && tmpl.prehabTemplateId) {
      setPrehabPrompt({
        templateId,
        date,
        prehabTemplateId: tmpl.prehabTemplateId,
      });
      return;
    }

    if (tmpl && tmpl.programId) {
      const prog = programs.find(p => p.id === tmpl.programId);
      if (prog && prog.isFeatured) {
        // Featured Workout Flow — find the day key from the template's group_id
        const groupToDay = {
          wills_hypertrophy_chest_a: 'chest', wills_hypertrophy_chest_b: 'chest',
          wills_hypertrophy_bis_rds_a: 'bis-rds', wills_hypertrophy_bis_rds_b: 'bis-rds',
          wills_hypertrophy_quads_a: 'quads', wills_hypertrophy_quads_b: 'quads',
          wills_hypertrophy_tris_shoulders_a: 'tris-shoulders', wills_hypertrophy_tris_shoulders_b: 'tris-shoulders',
          wills_hypertrophy_back_traps_a: 'back-traps', wills_hypertrophy_back_traps_b: 'back-traps',
          wills_hypertrophy_glutes_hams_a: 'glutes-hams', wills_hypertrophy_glutes_hams_b: 'glutes-hams',
        };
        const dayKey = groupToDay[tmpl.groupId] || null;
        const week = Math.floor((tmpl.sortOrder || 0) / 7) + 1;
        navigate('/featured-session', { state: { week, day: dayKey, templateId, date } });
        return;
      }
    }
    // Normal Workout Session
    navigate(`/session/${templateId}/${date}`);
  }

  function enterEditMode(program) {
    setEditMode(true);
    setEditName(program.name);
  }

  async function exitEditMode(program) {
    // Save name if changed
    if (editName.trim() && editName.trim() !== program.name) {
      const name = editName.trim();
      setPrograms((prev) => prev.map((p) => p.id === program.id ? { ...p, name } : p));
      try {
        await saveEdit(
          { path: `/programs/${program.id}`, method: 'PUT', body: { name } },
          { kind: 'programRename', id: program.id, name },
          { refresh: false },
        );
      } catch (err) {
        if (import.meta.env.DEV) console.error(err);
        setPrograms((prev) => prev.map((p) => p.id === program.id ? { ...p, name: program.name } : p));
        showToast(err.message || 'Could not rename program. Please try again.', 'error');
      }
    }
    setEditMode(false);
  }

  async function handleMoveTemplate(program, idx, direction) {
    const tmplList = program.templates;
    const newIdx = idx + direction;
    if (newIdx < 0 || newIdx >= tmplList.length) return;

    // Swap in local state
    const reordered = [...tmplList];
    [reordered[idx], reordered[newIdx]] = [reordered[newIdx], reordered[idx]];
    const orderedIds = reordered.map((t) => t.id);

    // Update local templates order
    setTemplates((prev) => {
      const updated = [...prev];
      for (let i = 0; i < orderedIds.length; i++) {
        const t = updated.find((u) => u.id === orderedIds[i]);
        if (t) t.sortOrder = i;
      }
      return updated;
    });

    try {
      await saveEdit(
        { path: '/templates/reorder', method: 'PUT', body: { programId: program.id, templateIds: orderedIds } },
        { kind: 'templateReorder', programId: program.id, templateIds: orderedIds },
        { refresh: false },
      );
    } catch (err) {
      if (import.meta.env.DEV) console.error(err);
      showToast(err.message || 'Could not reorder. Please try again.', 'error');
      fetchData().catch(() => {});
    }
  }

  async function handleDeleteTemplate(templateId) {
    if (!(await confirmDialog({
      title: 'Delete this workout?',
      message: 'This will also remove its history and personal bests.',
      confirmLabel: 'Delete',
      danger: true,
    }))) return;
    try {
      await saveEdit(
        { path: `/templates/${templateId}`, method: 'DELETE' },
        { kind: 'templateDelete', id: templateId },
        { refresh: false },
      );
      setTemplates((prev) => prev.filter((t) => t.id !== templateId));
    } catch (err) {
      if (import.meta.env.DEV) console.error(err);
      showToast(err.message || 'Could not delete workout. Please try again.', 'error');
    }
  }

  // Move a template (from the My Workouts list) into one of the user's own
  // programs. Server enforces owner-only on both the template and the target
  // program, and puts it on the first open day after the program's last
  // workout (server/db.js moveTemplateToProgram) — the toast says which day.
  // Queued edit (decision 10): optimistic, rolled back if the server refuses;
  // offline it's placed when it syncs. Reloads after so the program's days
  // (a rest day it replaced, a week it added) show.
  async function handleMoveTemplateToProgram(templateId, targetProgramId, programName) {
    if (!templateId || !targetProgramId) return;
    setMoveTemplateBusy(true);
    const prev = templates;
    const name = programName || programs.find((p) => p.id === targetProgramId)?.name || 'your program';
    setTemplates((cur) => cur.map((t) => (t.id === templateId ? { ...t, programId: targetProgramId } : t)));
    try {
      const result = await saveEdit(
        { path: `/templates/${templateId}/program`, method: 'PUT', body: { programId: targetProgramId } },
        { kind: 'templateProgram', id: templateId, programId: targetProgramId },
      );
      closeMoveModal();
      const placed = result?.outcome === 'sent' ? result.data : null;
      showToast(placed?.week
        ? `Moved to ${placed.programName || name} — Week ${placed.week}, Day ${placed.day}.`
        : `Moved to ${name}. It will be added to the end of the program when you're back online.`);
    } catch (err) {
      setTemplates(prev);
      showToast(err.message || 'Failed to move workout. Please try again.', 'error');
    } finally {
      setMoveTemplateBusy(false);
    }
  }

  function closeMoveModal() {
    setMoveTemplateModal(null);
    setMoveNewProgramName(null);
  }

  // "New Program" in the Move dialog: create the program, then move the
  // workout into it (Week 1, Day 1). Needs a connection (decision 10: create
  // program isn't queued).
  async function handleMoveToNewProgram() {
    const tmpl = moveTemplateModal;
    const programName = (moveNewProgramName || '').trim();
    if (!tmpl || !programName || moveTemplateBusy) return;
    const taken = programs.some((p) => p.userId != null && (p.name || '').trim().toLowerCase() === programName.toLowerCase());
    if (taken || programName.toLowerCase() === 'my workouts') {
      showToast('You already have a program with that name.', 'error');
      return;
    }
    setMoveTemplateBusy(true);
    let created;
    try {
      requireOnline();
      created = await api('/programs', { method: 'POST', body: JSON.stringify({ name: programName }) });
    } catch (err) {
      setMoveTemplateBusy(false);
      showToast(offlineMessage(err, err.message || 'Could not create the program. Please try again.'), 'error');
      return;
    }
    setPrograms((cur) => [...cur, created]);
    await handleMoveTemplateToProgram(tmpl.id, created.id, created.name);
  }

  // "Log as you go": open the Start Empty Workout name prompt for today,
  // pre-filled like the Calendar's ("9/30/26 custom workout").
  function openLogAsYouGo() {
    const d = new Date();
    setLogAsYouGoError('');
    setLogAsYouGoName(`${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(-2)} custom workout`);
  }

  async function handleConfirmLogAsYouGo() {
    // Entry guard against double-tap / Enter-held, same as the Calendar flow.
    if (logAsYouGoSaving) return;
    const trimmed = (logAsYouGoName || '').trim();
    if (!trimmed) {
      setLogAsYouGoError('Please enter a workout name.');
      return;
    }
    setLogAsYouGoSaving(true);
    try {
      requireOnline();
      const date = localDateStr();
      const result = await api('/sessions/start-empty', {
        method: 'POST',
        body: JSON.stringify({ name: trimmed, date }),
      });
      setLogAsYouGoName(null);
      navigate(`/session/${result.templateId}/${date}`);
    } catch (err) {
      if (import.meta.env.DEV) console.error(err);
      setLogAsYouGoError(offlineMessage(err, 'Failed to create workout. Please try again.'));
    } finally {
      setLogAsYouGoSaving(false);
    }
  }

  // Open the rename modal for a template, seeding the input with its name.
  function openRenameTemplate(t) {
    setRenameValue(t.name || '');
    setRenameModal(t);
  }

  // Save a renamed workout (name only — exercises untouched, see
  // PUT /templates/:id/name). Optimistic update with rollback on failure.
  async function handleRenameTemplate() {
    if (!renameModal) return;
    const id = renameModal.id;
    const prevName = renameModal.name;
    const newName = renameValue.trim();
    if (!newName || newName === prevName) { setRenameModal(null); return; }
    setRenameBusy(true);
    setTemplates((cur) => cur.map((t) => (t.id === id ? { ...t, name: newName } : t)));
    try {
      // Renames are linked everywhere: saveEdit refreshes so the top card,
      // last-workout line and other derived names pick up the new name.
      await saveEdit(
        { path: `/templates/${id}/name`, method: 'PUT', body: { name: newName } },
        { kind: 'templateRename', id, name: newName },
      );
      setRenameModal(null);
    } catch (err) {
      setTemplates((cur) => cur.map((t) => (t.id === id ? { ...t, name: prevName } : t)));
      showToast(err.message || 'Could not rename workout. Please try again.', 'error');
    } finally {
      setRenameBusy(false);
    }
  }

  async function handleDeleteProgram(programId) {
    if (!(await confirmDialog({
      title: 'Delete this program?',
      message: 'All workouts in this program will be deleted, along with their history and personal records. This cannot be undone.',
      confirmLabel: 'Delete Program',
      danger: true,
    }))) return;
    try {
      const templateIds = templates.filter((t) => t.programId === programId).map((t) => t.id);
      await saveEdit(
        { path: `/programs/${programId}`, method: 'DELETE' },
        { kind: 'programDelete', id: programId, templateIds },
        { refresh: false },
      );
      setPrograms((prev) => prev.filter((p) => p.id !== programId));
      setTemplates((prev) => prev.filter((t) => t.programId !== programId));
      setSelectedProgram(null);
      setSelectedWeek(null);
      setEditMode(false);
    } catch (err) {
      if (import.meta.env.DEV) console.error(err);
      showToast(err.message || 'Could not delete program. Please try again.', 'error');
    }
  }

  async function handleDeleteWeek(program, weekIndex) {
    const weeks = [];
    for (let i = 0; i < program.templates.length; i += 7) {
      weeks.push(program.templates.slice(i, i + 7));
    }
    const weekToDelete = weeks[weekIndex];
    if (!weekToDelete) return;
    if (!(await confirmDialog({
      title: `Delete Week ${weekIndex + 1}?`,
      message: 'All workouts in this week will be deleted, along with their history and personal records. Remaining weeks will be renumbered. This cannot be undone.',
      confirmLabel: 'Delete Week',
      danger: true,
    }))) return;
    try {
      // Delete all templates in this week
      for (const t of weekToDelete) {
        await saveEdit(
          { path: `/templates/${t.id}`, method: 'DELETE' },
          { kind: 'templateDelete', id: t.id },
          { refresh: false },
        );
      }
      // Remove deleted templates from state
      const deletedIds = new Set(weekToDelete.map((t) => t.id));
      setTemplates((prev) => {
        const remaining = prev.filter((t) => !deletedIds.has(t.id));
        // Renumber sort orders for templates in this program
        let sort = 0;
        return remaining.map((t) => {
          if (t.programId === program.id) {
            return { ...t, sortOrder: sort++ };
          }
          return t;
        });
      });
      // Update sort orders on server
      const remaining = program.templates.filter((t) => !deletedIds.has(t.id));
      for (let i = 0; i < remaining.length; i++) {
        if (remaining[i].sortOrder !== i) {
          const templateIds = remaining.map((t) => t.id);
          await saveEdit(
            { path: '/templates/reorder', method: 'PUT', body: { programId: program.id, templateIds } },
            { kind: 'templateReorder', programId: program.id, templateIds },
            { refresh: false },
          );
          break;
        }
      }
    } catch (err) {
      if (import.meta.env.DEV) console.error(err);
      showToast(err.message || 'Could not delete week. Please try again.', 'error');
      fetchData().catch(() => {});
    }
  }

  // Workout detail/preview view
  if (previewWorkout) {
    const pw = previewWorkout;
    const pwProgram = enrichedPrograms.find((p) => p.id === pw.programId);
    const pwColor = pwProgram ? getColorFromMap(pwProgram.colorMap, pw.name, pw.isRest) : getColorFromMap(new Map(), pw.name, pw.isRest);
    const totalSets = pw.exercises?.reduce((sum, ex) => sum + (ex.sets?.length || 0), 0) || 0;
    return (
      <div>
        <StickyHeader title={pw.name} titleStyle={{ fontSize: '26.4px' }} />

        {/* Back button — sticky below header */}
        <div className="sticky top-[52px] z-20 bg-black/80 backdrop-blur-xl px-4 py-2">
          <button
            onClick={() => setPreviewWorkout(null)}
            className="inline-flex items-center gap-1 text-sm text-wf-gray-400 active:text-white transition-colors"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
            </svg>
            Back
          </button>
        </div>

        <div className="px-4 pb-4">
          {/* Workout header card */}
          <div className={`glass-card rounded-xl p-4 mb-4 border-l-4 ${pwColor.border} fade-slide-up`}>
            <div className="flex items-center justify-between mb-1">
              <div className="flex items-center gap-2">
                <div className={`w-3 h-3 rounded-full ${pwColor.dot}`} />
                <h2 className="text-xl font-black text-white">{pw.name}</h2>
              </div>
              <button
                onClick={() => openAddWorkout(pw)}
                className="btn-create active:scale-[0.98] px-3.5 py-2 transition-all shrink-0"
              >
                + Add Workout
              </button>
            </div>
            {pw.description && (
              <p className="text-wf-gray-400 text-sm ml-5">{pw.description}</p>
            )}
            <p className="text-wf-gray-500 text-xs mt-1 ml-5">
              {pw.exercises?.length || 0} exercises &middot; {totalSets} total sets
            </p>
          </div>

          {/* Exercise cards */}
          {pw.exercises?.filter(ex => !ex.isRest).map((ex, exIdx) => (
            <div
              key={ex.name}
              className="glass-card rounded-xl overflow-hidden mb-3 fade-slide-up"
              style={{ animationDelay: `${(exIdx + 1) * 60}ms` }}
            >
              {/* Exercise header */}
              <div className="px-4 py-3 border-b border-white/10">
                <h3 className="text-base font-semibold text-white">{ex.name}</h3>
                {ex.repRange && (
                  <p className="text-xs text-wf-gray-500 mt-0.5">Target: {ex.repRange} reps</p>
                )}
              </div>

              {/* Set rows */}
              <div className="px-4 py-2">
                {/* Column headers */}
                <div className="flex items-center gap-2 py-1.5 mb-1">
                  <span className="w-12 text-[10px] uppercase tracking-widest text-wf-gray-600">Set</span>
                  <span className="flex-1 text-[10px] uppercase tracking-widest text-wf-gray-600 text-center">Weight</span>
                  <span className="flex-1 text-[10px] uppercase tracking-widest text-wf-gray-600 text-center">Reps</span>
                </div>

                {(ex.sets || []).map((set, setIdx) => (
                    <div
                      key={setIdx}
                      className="flex items-center gap-2 py-2 border-t border-white/5"
                    >
                      <span className="w-12 text-sm font-mono-stat text-wf-gray-500">{setIdx + 1}</span>
                      <div className="flex-1 text-center">
                        <span className="text-sm font-mono-stat text-wf-gray-400">
                          {set.suggestedWeight ? `${set.suggestedWeight} lbs` : '—'}
                        </span>
                      </div>
                      <div className="flex-1 text-center">
                        <span className="text-sm font-mono-stat text-wf-gray-400">
                          {set.plannedReps || '—'}
                        </span>
                      </div>
                    </div>
                ))}
              </div>

              {/* Notes section */}
              {ex.notes && (
                <div className="px-4 py-2.5 border-t border-white/10 bg-white/[0.02]">
                  <div className="flex items-start gap-2">
                    <svg className="w-3.5 h-3.5 text-wf-gray-500 mt-0.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
                    </svg>
                    <p className="text-xs text-wf-gray-500 leading-relaxed">{ex.notes}</p>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  // Program detail view — show individual templates
  if (selectedProgram) {
    const program = enrichedPrograms.find((p) => p.id === selectedProgram);
    // A program opened from another screen (e.g. just created) may not be
    // in the saved copy yet — wait for the live load.
    if (!program) return loading ? <LoadingSpinnerOverlay /> : null;

    // List / Weekly / Monthly toggle — not for the My Workouts bucket or the
    // featured program (own screen). The calendar is editable only for the
    // user's own programs; library programs are view-only.
    const canShowCalendar = !program.isFeatured && (program.name || '').trim().toLowerCase() !== 'my workouts';
    const programViewToggle = canShowCalendar && !editMode && (
      <div className="mb-3">
        <CalendarViewToggle
          value={programView}
          onChange={(v) => { if (v !== 'list' && programView === 'list') setProgramViewWeek(selectedWeek ? selectedWeek - 1 : 0); setProgramView(v); }}
          options={[{ id: 'list', label: 'List' }, { id: 'week', label: 'Weekly' }, { id: 'month', label: 'Monthly' }]}
          ariaLabel="Program view"
        />
      </div>
    );
    const showProgramCalendar = canShowCalendar && programView !== 'list';
    // Begin Program for the user's own programs (library programs have it in
    // the header). Same begin modal / buildEntries / tryApply flow.
    const ownBeginButton = canShowCalendar && program.userId !== null && !editMode && program.workoutCount > 0 && (
      <button
        onClick={(e) => openBeginProgram(e, program)}
        className="w-full mb-3 active:scale-[0.98] transition-all text-white text-[11px] font-bold uppercase py-3"
        style={{
          letterSpacing: '0.2em',
          borderRadius: '2px',
          background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
          boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
        }}
      >
        Begin Program
      </button>
    );
    const programCalendar = showProgramCalendar && (
      <ProgramCalendar
        key={`${program.id}-${programViewWeek}`}
        program={program}
        allTemplates={templates}
        programs={programs}
        view={programView}
        initialWeek={programViewWeek}
        editable={program.userId !== null}
        onSaved={() => fetchData()}
      />
    );

    // In My Workouts, hide rest-day templates from the program-detail list —
    // they're scheduling placeholders, not workouts the user wants to see
    // listed alongside their custom workouts. Browse (library) view keeps
    // them so structured programs still show their full week shape.
    const visibleTemplates = selectedGroup === 'my'
      ? program.templates.filter((t) => !t.isRest)
      : program.templates;

    // Group templates into weeks (7 days per week) — Browse Library only.
    // My Workouts mode flattens everything into a single bucket so user
    // programs don't get an artificial weekly breakdown; combined with
    // the auto-selectedWeek=1 set on program tap (below), the user goes
    // straight to a flat list of workouts in their program.
    const weeks = [];
    if (selectedGroup === 'my') {
      if (visibleTemplates.length) weeks.push(visibleTemplates);
    } else {
      for (let i = 0; i < visibleTemplates.length; i += 7) {
        weeks.push(visibleTemplates.slice(i, i + 7));
      }
    }
    // Show week picker when no week is selected — but never in My Workouts
    // mode. User-owned programs in My Workouts are flattened into a single
    // bucket (weeks[0] = all visibleTemplates), so the "week picker" is
    // degenerate (always one WEEK 1 card). Skip it entirely; we jump
    // straight to the flat workout list and the back button below goes
    // straight to My Workouts home. Browse Library still uses the week-by-
    // week breakdown for structured programs.
    if (selectedWeek === null && selectedGroup !== 'my') {
      return (
        <div>
          <StickyHeader title={program.shortName || program.name} titleStyle={{ fontSize: '26.4px' }}>
            {/* Begin Program only renders inside the Browse (library) tab.
                User-owned programs in My Workouts don't get a Begin CTA. */}
            {selectedGroup !== 'my' && program.workoutCount > 0 && (
              <button
                data-tutorial="begin-program-btn"
                onClick={(e) => openBeginProgram(e, program)}
                className="shrink-0 text-white font-semibold text-xs px-3 py-2 rounded-xl active:scale-[0.97] transition-all"
                style={{ background: 'linear-gradient(135deg, rgba(255,255,255,0.15) 0%, rgba(255,255,255,0.05) 100%)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)', border: '1px solid rgba(255,255,255,0.2)', boxShadow: 'inset 0 1px 1px rgba(255,255,255,0.2), 0 4px 12px rgba(0,0,0,0.2)' }}
              >
                Begin Program
              </button>
            )}
          </StickyHeader>

          {/* Back button row — Download PDF (when available) sits on the right
              edge so it doesn't overlap any hero copy. */}
          <div className="px-4 mb-3 flex items-center justify-between gap-3">
            <button
              onClick={() => { setSelectedProgram(null); setSelectedWeek(null); }}
              className="inline-flex items-center gap-1 text-sm text-wf-gray-400 active:text-white transition-colors"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
              </svg>
              {selectedGroup === 'browse' ? 'Workout Library' : selectedGroup === 'my' ? 'My Workouts' : 'All Workouts'}
            </button>
            {program.programDetails?.PDF && (
              <a
                href={encodeURI(program.programDetails.PDF)}
                download
                target="_blank"
                rel="noreferrer"
                className="active:scale-[0.97] transition-all text-white text-[11px] font-bold uppercase px-3.5 py-2 whitespace-nowrap"
                style={{
                  letterSpacing: '0.15em',
                  borderRadius: '2px',
                  background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
                  boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
                }}
              >
                ↓ Download PDF
              </a>
            )}
          </div>

          <div className="px-4">
            <ProgramOverviewHero program={program} weekCount={weeks.length} />
            {program.programDetails && Object.keys(program.programDetails).some((k) => k !== 'startWeekday') && (
              <ProgramDetailsCard details={program.programDetails} />
            )}
            {programViewToggle}
            {programCalendar}
            <div className={`space-y-4 pb-4${showProgramCalendar ? ' hidden' : ''}`}>
              {(() => {
                // Track which phases have already appeared so we only show a
                // divider for their first occurrence. Programs whose phase
                // alternates every week (e.g. M&F 5000's Blast/Cruise) would
                // otherwise get a divider before every card.
                const phaseFirstSeen = new Set();
                return weeks.map((weekTemplates, wIdx) => {
                const weekNum = wIdx + 1;
                const weekWorkouts = weekTemplates.filter((t) => !t.isRest);
                // Get unique workout color dots for this week
                const uniqueNames = [];
                weekWorkouts.forEach((t) => {
                  const key = t.name.toLowerCase().replace(/\s*\(week\s*\d+\)\s*/gi, '').trim();
                  if (!uniqueNames.includes(key)) uniqueNames.push(key);
                });

                // Phase label — surface as (a) an inline tag on every week
                // card that has a phase and (b) a divider above the first
                // week where this phase appears in the program.
                const thisPhase = weekWorkouts.find((t) => t.phase)?.phase
                  || weekTemplates.find((t) => t.phase)?.phase
                  || null;
                const showPhaseHeader = thisPhase && !phaseFirstSeen.has(thisPhase);
                if (thisPhase) phaseFirstSeen.add(thisPhase);

                return (
                  <div key={`week-${wIdx}`} className="space-y-3">
                  {showPhaseHeader && (
                    <div className={wIdx === 0 ? '' : 'pt-3'}>
                      <div className="flex items-center gap-3 px-1">
                        <div className="h-px flex-1 bg-gradient-to-r from-transparent via-wf-red/50 to-wf-red/50" />
                        <span className="text-[10px] font-black tracking-[0.3em] uppercase text-wf-red">
                          {thisPhase}
                        </span>
                        <div className="h-px flex-1 bg-gradient-to-l from-transparent via-wf-red/50 to-wf-red/50" />
                      </div>
                    </div>
                  )}
                  {/*
                    NEW (2026-04-25): week cards restyled to match the
                    Featured Program (Will's Hypertrophy) week cards. Removed
                    the colored top strip + ambient red spotlight + 44px week
                    number block; replaced with the featured-style compact
                    "WEEK X" header + workout-names list + chevron. The
                    previous "classic" style is preserved in git history —
                    revert this hunk on commit/branch to restore.
                  */}
                  <div
                    key={wIdx}
                    data-tutorial={wIdx === 0 ? 'week-card' : undefined}
                    onClick={() => { setSelectedWeek(weekNum); if (tutorial.active) completeTutorialAction('week-selected'); }}
                    style={{
                      animationDelay: `${wIdx * 60}ms`,
                      background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                      borderRadius: '2px',
                      boxShadow: '0 8px 30px rgba(0,0,0,0.4), 0 2px 8px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.04)',
                      position: 'relative',
                      overflow: 'hidden',
                    }}
                    className="w-full text-left active:scale-[0.98] transition-transform fade-slide-up cursor-pointer"
                  >
                    <div style={{ padding: '16px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                      <div className="min-w-0">
                        <div className="text-[18px] font-black text-white tracking-tight" style={{ fontFamily: 'system-ui' }}>
                          WEEK {weekNum}
                        </div>
                        {thisPhase && (
                          <p className="text-[10px] font-bold uppercase tracking-wider text-wf-red mt-0.5" style={{ letterSpacing: '0.2em' }}>
                            {thisPhase}
                          </p>
                        )}
                        <div className="text-[11px] text-white/25 font-light mt-1 truncate">
                          {weekTemplates
                            .filter((t) => !t.isRest)
                            .map((t) => t.name.replace(/\s*\(week\s*\d+\)\s*/gi, '').trim())
                            .join(' · ')}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {selectedGroup === 'my' && weeks.length > 1 && (
                          <button
                            onClick={(e) => { e.stopPropagation(); handleDeleteWeek(program, wIdx); }}
                            className="w-8 h-8 flex items-center justify-center active:bg-red-500/25 transition-colors"
                            style={{ borderRadius: '2px', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.25)' }}
                            title="Delete week"
                          >
                            <svg className="w-3.5 h-3.5 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
                            </svg>
                          </button>
                        )}
                        <svg className="w-4 h-4" style={{ color: 'rgba(255,255,255,0.25)' }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                        </svg>
                      </div>
                    </div>
                  </div>
                  </div>
                );
                });
              })()}
            </div>
          </div>

          {renderBeginModals()}
        </div>
      );
    }

    // Show workouts for selected week. In My Workouts mode selectedWeek may
    // be null (the picker was skipped above) — treat it as 1 so we read the
    // flattened single-bucket weeks[0]. Title drops the "— Week N" suffix
    // in my-mode since there is no weekly concept for user-owned programs.
    const effectiveWeek = (selectedGroup === 'my' && selectedWeek === null) ? 1 : selectedWeek;
    const weekTemplates = weeks[effectiveWeek - 1] || [];
    // The sample calendar shows its own "WEEK N OF M", so the header drops
    // the week while it's open (it would contradict the calendar's week).
    const weekTitle = selectedGroup === 'my' || showProgramCalendar
      ? (program.shortName || program.name)
      : `${program.shortName || program.name} — Week ${effectiveWeek}`;

    return (
      <div>
        <StickyHeader title={editMode ? '' : weekTitle} titleStyle={{ fontSize: '26.4px' }}>
          {editMode ? (
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <input
                type="text"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="flex-1 min-w-0 glass-input rounded-lg px-3 py-2 text-white text-sm font-semibold focus:outline-none"
                ref={iosFocusRef}
              />
              <button
                onClick={() => exitEditMode(program)}
                className="text-wf-green font-semibold text-sm px-3 py-2 shrink-0"
              >
                Done
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 shrink-0">
              {program.userId !== null && (
                <button
                  onClick={() => enterEditMode(program)}
                  aria-label="Edit program"
                  className="relative w-10 h-10 rounded-full bg-white/10 flex items-center justify-center active:bg-white/20 transition-colors before:absolute before:content-[''] before:left-1/2 before:top-1/2 before:-translate-x-1/2 before:-translate-y-1/2 before:w-[44px] before:h-[44px]"
                >
                  <svg className="w-4.5 h-4.5 text-wf-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 011.37.49l1.296 2.247a1.125 1.125 0 01-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a7.723 7.723 0 010 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 01-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 01-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.941-1.11.941h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 01-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 01-1.369-.49l-1.297-2.247a1.125 1.125 0 01.26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 010-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 01-.26-1.43l1.297-2.247a1.125 1.125 0 011.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28z" />
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                  </svg>
                </button>
              )}
              {selectedGroup !== 'my' && program.workoutCount > 0 && (
                <button
                  data-tutorial="begin-program-btn"
                  onClick={(e) => openBeginProgram(e, program)}
                  className="shrink-0 text-white font-semibold text-xs px-3 py-2 rounded-xl active:scale-[0.97] transition-all"
                style={{ background: 'linear-gradient(135deg, rgba(255,255,255,0.15) 0%, rgba(255,255,255,0.05) 100%)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)', border: '1px solid rgba(255,255,255,0.2)', boxShadow: 'inset 0 1px 1px rgba(255,255,255,0.2), 0 4px 12px rgba(0,0,0,0.2)' }}
                >
                  Begin Program
                </button>
              )}
              {program.userId !== null && (
                <button
                  onClick={() => navigate(`/clientworkouts/create?programId=${program.id}`)}
                  className="btn-create px-3.5 py-2 active:scale-[0.98] transition-all shrink-0"
                >
                  + Add Workout
                </button>
              )}
            </div>
          )}
        </StickyHeader>

        {/* Back button. In My Workouts mode the week-picker stage is
            skipped, so back goes ALL the way out to the My Workouts home
            (clears both selectedProgram + selectedWeek) and the label is
            "My Workouts". In Browse mode it goes back to the week picker
            (clears only selectedWeek) and the label is the program name. */}
        <div className="px-4 mb-3">
          <button
            onClick={() => {
              if (selectedGroup === 'my') {
                setSelectedProgram(null);
              }
              setSelectedWeek(null);
              setEditMode(false);
            }}
            className="inline-flex items-center gap-1 text-sm text-wf-gray-400 active:text-white transition-colors"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
            </svg>
            {selectedGroup === 'my' ? 'My Workouts' : (program.shortName || program.name)}
          </button>
        </div>

        {(programViewToggle || programCalendar || ownBeginButton) && (
          <div className="px-4">
            {ownBeginButton}
            {programViewToggle}
            {programCalendar}
          </div>
        )}

        <div className={`px-4${showProgramCalendar ? ' hidden' : ''}`}>
          <div className="space-y-3 pb-4">
            {weekTemplates.map((t, idx) => {
              const isExpanded = expandedWorkoutCard === t.id;
              return (
                <div
                  key={t.id}
                  style={{
                    animationDelay: `${idx * 60}ms`,
                    position: 'relative',
                    overflow: 'hidden',
                    borderRadius: '2px',
                    background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                    boxShadow: '0 8px 30px rgba(0,0,0,0.4), 0 2px 8px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.04)',
                  }}
                  className="transition-transform fade-slide-up"
                >
                  {/*
                    NEW (2026-04-25): day cards restyled to match the
                    Featured Program week-card aesthetic. Removed the
                    workout-color top strip + ambient colored spotlight
                    + 40px exercise-count number block. Action buttons
                    (Add / Share / Edit / Invite / Delete) and the
                    expand-to-show-exercises behavior are preserved.
                  */}
                  <div
                    onClick={() => {
                      if (editMode || t.isRest) return;
                      setExpandedWorkoutCard(isExpanded ? null : t.id);
                    }}
                    className={(editMode || t.isRest) ? '' : 'cursor-pointer active:scale-[0.99] transition-transform'}
                    style={{ padding: '16px 20px' }}
                  >
                    {/* Title + exercise-count subtitle, then a full-width
                        action button row. Restructured to mirror the MY
                        WORKOUTS uncategorized card pattern (line 4599+):
                        + Calendar / Move / Share on the left, Delete pushed
                        to the far right via ml-auto. Replaces the previous
                        Add/Share/Edit cluster so the two surfaces look the
                        same — title row + count + button row. */}
                    <div className="flex items-start gap-2">
                      <div className="flex-1 min-w-0 text-[17.1px] font-black text-white tracking-tight uppercase truncate" style={{ fontFamily: 'system-ui' }}>
                        {t.name}
                      </div>
                      {/* Rename — top-right of the card. Owner-only, non-rest;
                          edit-mode has its own controls so it's omitted there. */}
                      {!editMode && !t.isRest && program.userId !== null && (
                        <button
                          onClick={(e) => { e.stopPropagation(); openRenameTemplate(t); }}
                          aria-label="Rename workout"
                          title="Rename workout"
                          className="shrink-0 w-8 h-8 -mr-1 -mt-0.5 flex items-center justify-center active:scale-90 transition-all"
                          style={{ borderRadius: '2px', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)', color: 'rgba(255,255,255,0.65)' }}
                        >
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125" />
                          </svg>
                        </button>
                      )}
                    </div>
                    <div className="text-[11px] text-white/25 font-light mt-1">
                      {t.isRest ? 'Rest day' : `${(t.exercises || []).length} ${(t.exercises || []).length === 1 ? 'exercise' : 'exercises'}`}
                    </div>
                    {editMode ? (
                      <div className="flex items-center gap-2 mt-3" onClick={(e) => e.stopPropagation()}>
                        <button
                          onClick={() => handleMoveTemplate(program, idx, -1)}
                          disabled={idx === 0}
                          aria-label="Move up"
                          className="w-8 h-8 rounded-lg bg-white/10 flex items-center justify-center disabled:opacity-25 active:bg-white/20 transition-colors"
                        >
                          <svg className="w-3.5 h-3.5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 15.75l7.5-7.5 7.5 7.5" />
                          </svg>
                        </button>
                        <button
                          onClick={() => handleMoveTemplate(program, idx, 1)}
                          disabled={idx === weekTemplates.length - 1}
                          aria-label="Move down"
                          className="w-8 h-8 rounded-lg bg-white/10 flex items-center justify-center disabled:opacity-25 active:bg-white/20 transition-colors"
                        >
                          <svg className="w-3.5 h-3.5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
                          </svg>
                        </button>
                        <button
                          onClick={() => handleDeleteTemplate(t.id)}
                          aria-label="Delete workout"
                          className="ml-auto w-10 h-10 rounded-full bg-red-500/20 flex items-center justify-center shrink-0 active:bg-red-500/40 transition-colors"
                        >
                          <svg className="w-5 h-5 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </div>
                    ) : !t.isRest && program.userId !== null ? (
                      <div className="flex items-center gap-2 mt-3" onClick={(e) => e.stopPropagation()}>
                        <button
                          data-tutorial={idx === weekTemplates.findIndex(w => !w.isRest) ? 'week-add-btn' : undefined}
                          onClick={() => openAddWorkout(t)}
                          className="active:scale-[0.97] transition-all text-white text-[10px] font-bold uppercase px-3 py-2 whitespace-nowrap"
                          style={{
                            letterSpacing: '0.15em',
                            borderRadius: '2px',
                            background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
                            boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
                          }}
                          title="Add to calendar"
                        >
                          + Calendar
                        </button>
                        <button
                          onClick={() => setMoveTemplateModal(t)}
                          className="active:scale-[0.97] transition-all text-white/80 text-[10px] font-bold uppercase px-3 py-2 whitespace-nowrap flex items-center gap-1.5"
                          style={{
                            letterSpacing: '0.15em',
                            borderRadius: '2px',
                            background: 'rgba(255,255,255,0.06)',
                            border: '1px solid rgba(255,255,255,0.12)',
                          }}
                          title="Move to a program"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M3 7.5h12m0 0l-3-3m3 3l-3 3M21 16.5H9m0 0l3 3m-3-3l3-3" />
                          </svg>
                          Move
                        </button>
                        <button
                          onClick={() => setInviteModal(t)}
                          className="active:scale-[0.97] transition-all text-white/80 text-[10px] font-bold uppercase px-3 py-2 whitespace-nowrap flex items-center gap-1.5"
                          style={{
                            letterSpacing: '0.15em',
                            borderRadius: '2px',
                            background: 'rgba(255,255,255,0.06)',
                            border: '1px solid rgba(255,255,255,0.12)',
                          }}
                          title="Share workout"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M7.217 10.907a2.25 2.25 0 100 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186l9.566-5.314m-9.566 7.5l9.566 5.314m0 0a2.25 2.25 0 103.935 2.186 2.25 2.25 0 00-3.935-2.186zm0-12.814a2.25 2.25 0 103.933-2.185 2.25 2.25 0 00-3.933 2.185z" />
                          </svg>
                          Share
                        </button>
                        <button
                          onClick={() => handleDeleteTemplate(t.id)}
                          aria-label="Delete workout"
                          className="ml-auto w-8 h-8 flex items-center justify-center active:bg-red-500/25 transition-colors"
                          style={{ borderRadius: '2px', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.25)' }}
                          title="Delete workout"
                        >
                          <svg className="w-3.5 h-3.5 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
                          </svg>
                        </button>
                      </div>
                    ) : !t.isRest ? (
                      // Library program (program.userId === null) — owner of
                      // the program is the admin/seed, so users can only Add
                      // to calendar + Invite a friend. No Move/Delete since
                      // they don't own the underlying template.
                      <div className="flex items-center gap-2 mt-3" onClick={(e) => e.stopPropagation()}>
                        <button
                          onClick={() => openAddWorkout(t)}
                          className="active:scale-[0.97] transition-all text-white text-[10px] font-bold uppercase px-3 py-2 whitespace-nowrap"
                          style={{
                            letterSpacing: '0.15em',
                            borderRadius: '2px',
                            background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
                            boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
                          }}
                          title="Add to calendar"
                        >
                          + Calendar
                        </button>
                        <button
                          onClick={() => { openInviteModal(t); }}
                          className="ml-auto w-9 h-9 flex items-center justify-center shrink-0 active:bg-blue-500/25 transition-colors"
                          style={{
                            borderRadius: '2px',
                            background: 'rgba(59,130,246,0.12)',
                            border: '1px solid rgba(59,130,246,0.3)',
                          }}
                          title="Invite a friend"
                        >
                          <svg className="w-4 h-4 text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M7.217 10.907a2.25 2.25 0 100 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186l9.566-5.314m-9.566 7.5l9.566 5.314m0 0a2.25 2.25 0 103.935 2.186 2.25 2.25 0 00-3.935-2.186zm0-12.814a2.25 2.25 0 103.933-2.185 2.25 2.25 0 00-3.933 2.185z" />
                          </svg>
                        </button>
                      </div>
                    ) : null}
                  </div>

                  {/* Exercise accordion cards — primary accordion (hidden in edit mode, shown when card expanded) */}
                  {!editMode && !t.isRest && expandedWorkoutCard === t.id && (t.exercises || []).length > 0 && (
                    <div className="relative border-t border-white/10 px-4 py-4 space-y-2">
                      {t.exercises.map((ex, exIdx) => {
                        if (ex.isSectionHeader) {
                          return (
                            <div key={`section-${exIdx}`} className="rounded-xl overflow-hidden border border-white/10 bg-gradient-to-r from-wf-red/10 via-transparent to-transparent">
                              <div className="px-4 py-3 flex items-center gap-3">
                                <div className="w-1 h-6 rounded-full bg-wf-red shrink-0" />
                                <span className="text-[9px] text-wf-red uppercase tracking-widest font-bold shrink-0">Section</span>
                                <span className="text-sm font-black text-white uppercase tracking-wide">{ex.name}</span>
                              </div>
                              {ex.sectionNotes && (
                                <div className="px-4 pb-3 pl-8">
                                  <div className="ml-0.5 pl-3 border-l border-white/10">
                                    <p className="text-xs text-wf-gray-400 leading-relaxed">{ex.sectionNotes}</p>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        }
                        const exKey = `${t.id}-${ex.name}`;
                        const isExpanded = expandedExercises.has(exKey);
                        const sets = ex.sets || [];
                        const topWeight = Math.max(...sets.map(s => s.suggestedWeight || 0), 0);
                        const reps = ex.repRange || sets[0]?.plannedReps || '—';
                        return (
                          <div key={ex.name} className="rounded-xl overflow-hidden bg-white/[0.03] border border-white/5">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedExercises(prev => {
                                  const next = new Set(prev);
                                  if (next.has(exKey)) next.delete(exKey);
                                  else next.add(exKey);
                                  return next;
                                });
                              }}
                              className="w-full px-3.5 py-2.5 flex items-center justify-between active:bg-white/5 transition-colors"
                            >
                              <div className="text-left min-w-0">
                                <h4 className="text-sm font-semibold text-white truncate">{ex.name}</h4>
                                <p className="text-xs text-wf-gray-500 mt-0.5">
                                  {sets.length} sets{topWeight > 0 ? ` · ${topWeight} lbs` : ''}{reps !== '—' ? ` · ${reps} reps` : ''}
                                </p>
                              </div>
                              <svg
                                className={`w-4 h-4 text-wf-gray-400 transition-transform duration-200 shrink-0 ml-2 ${isExpanded ? 'rotate-180' : ''}`}
                                fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
                               aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
                              </svg>
                            </button>
                            {isExpanded && (
                              <div className="border-t border-white/5 px-3.5 py-2.5 space-y-1.5 bg-white/[0.02]">
                                {sets.map((set, sIdx) => {
                                  const typeLabel = set.setType === 'warm_up' ? 'WU' : set.setType === 'touch_up' ? 'TU' : set.setType === 'drop' ? 'DS' : set.setType === 'rest_pause' ? 'RP' : set.setType === 'superset' ? 'SS' : set.setType === 'alternating' ? 'Alt' : set.setType === 'pre_exhaust' ? 'PrEx' : 'REG';
                                  const isWarmup = set.setType === 'warm_up' || set.setType === 'touch_up';
                                  return (
                                    <div key={sIdx} className="flex items-center justify-between py-1.5">
                                      <div className="flex items-center gap-2">
                                        <span className="text-xs text-wf-gray-500 font-bold w-8">Set {sIdx + 1}</span>
                                        <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${isWarmup ? 'bg-yellow-500/15 text-yellow-400' : 'bg-white/5 text-wf-gray-400'}`}>{typeLabel}</span>
                                      </div>
                                      <div className="flex items-center gap-2">
                                        <span className="text-sm font-bold text-white">
                                          {set.suggestedWeight ? `${set.suggestedWeight} lbs` : '—'}
                                        </span>
                                        <span className="text-xs text-wf-gray-600">&times;</span>
                                        <span className="text-sm font-bold text-wf-red">
                                          {set.plannedReps || '—'} reps
                                        </span>
                                      </div>
                                    </div>
                                  );
                                })}
                                {ex.exerciseDescription && (
                                  <div className="pt-2 mt-1 border-t border-white/5">
                                    <p className="text-[11px] text-wf-gray-500 italic leading-relaxed">{ex.exerciseDescription}</p>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Delete Program button (edit mode only) */}
          {editMode && (
            <button
              onClick={() => handleDeleteProgram(program.id)}
              className="w-full glass-card !border-red-800/50 hover:!border-red-700 text-red-400 font-semibold py-4 rounded-xl text-sm transition-all active:scale-[0.98] mb-6"
            >
              Delete Program
            </button>
          )}
        </div>

        {renderAddWorkoutModals()}
        {renderBeginModals()}
        {/* Invite Workout Modal (week detail view) */}
        {inviteModal && (
          <div
            className="fixed inset-0 z-50 flex flex-col"
            onClick={() => setInviteModal(null)}
            role="dialog"
            aria-modal="true"
            aria-labelledby="workouts-invite-title"
          >
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
            <div
              ref={inviteTrapRef}
              className="relative flex-1 flex flex-col mt-12 overflow-hidden animate-drop-down"
              style={{
                background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                borderRadius: '2px',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Red accent line */}
              <div className="h-[3px] shrink-0" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25), transparent)' }} />
              {/* Ambient red spotlight */}
              <div className="absolute top-0 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />

              <div className="relative shrink-0 pt-5 pb-4 px-6">
                <div className="flex items-start justify-between">
                  <div>
                    <p className="text-[11px] uppercase font-light mb-2" style={{ letterSpacing: '0.3em', color: 'rgba(239,68,68,0.8)' }}>Partner Up</p>
                    <h3 id="workouts-invite-title" className="text-[22px] font-black text-white tracking-tight" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>INVITE TO WORKOUT</h3>
                  </div>
                  <button
                    onClick={() => setInviteModal(null)}
                    aria-label="Close"
                    className="w-7 h-7 flex items-center justify-center active:scale-90 transition-all shrink-0"
                    style={{ color: 'rgba(255,255,255,0.3)' }}
                    onMouseEnter={(e) => { e.currentTarget.style.color = 'rgba(255,255,255,0.8)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.color = 'rgba(255,255,255,0.3)'; }}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
              </div>
              <div className="relative flex-1 overflow-y-auto px-6 pb-24">
              <p className="text-[12px] text-white/50 font-light leading-relaxed mb-4">
                Invite someone to do <span className="text-white font-semibold">{inviteModal.name}</span> with you today.
              </p>
              <input
                type="text"
                value={shareUserSearch}
                onChange={(e) => { setShareUserSearch(e.target.value); setInviteResult(null); }}
                placeholder="Search users..."
                className="w-full px-4 py-3 text-sm text-white placeholder:text-white/25 focus:outline-none mb-3"
                style={{
                  background: 'rgba(0,0,0,0.3)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  borderRadius: '2px',
                }}
                onFocus={(e) => { e.currentTarget.style.borderColor = 'rgba(239,68,68,0.6)'; }}
                onBlur={(e) => { e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)'; }}
                autoFocus
              />
              {inviteResult && (
                <p className={`text-sm mb-3 ${inviteResult.success ? 'text-green-400' : 'text-red-400'}`}>
                  {inviteResult.message}
                </p>
              )}
              <div className="max-h-64 overflow-y-auto space-y-1 mb-3">
                {shareUsers
                  .map(u => (
                    <button
                      key={u.id}
                      onClick={() => { setInviteInput(u.username || u.name); setInviteResult(null); }}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 transition-colors ${inviteInput === (u.username || u.name) ? 'border' : 'hover:bg-white/5 active:bg-white/10 border border-transparent'}`}
                      style={inviteInput === (u.username || u.name) ? {
                        background: 'rgba(239,68,68,0.12)',
                        borderColor: 'rgba(239,68,68,0.4)',
                        borderRadius: '2px',
                      } : { borderRadius: '2px' }}
                    >
                      {u.photo ? (
                        <img src={u.photo} alt="" className="w-9 h-9 rounded-full object-cover shrink-0" />
                      ) : (
                        <div className="w-9 h-9 rounded-full bg-gradient-to-br from-wf-red to-orange-500 flex items-center justify-center shrink-0">
                          <span className="text-white text-sm font-bold">{(u.name || 'U')[0].toUpperCase()}</span>
                        </div>
                      )}
                      <div className="text-left min-w-0">
                        <p className="text-sm font-semibold text-white truncate">{u.name}</p>
                        {u.username && <p className="text-xs text-white/50">@{u.username}</p>}
                      </div>
                      {inviteInput === (u.username || u.name) && (
                        <svg className="w-5 h-5 shrink-0 ml-auto" style={{ color: '#ef4444' }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                        </svg>
                      )}
                    </button>
                  ))}
                {shareUsers.length === 0 && (
                  <p className="text-center text-white/50 text-sm py-4">No users found</p>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setInviteModal(null)}
                  className="flex-1 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all border"
                  style={{
                    background: 'transparent',
                    borderColor: 'rgba(255,255,255,0.15)',
                    color: 'rgba(255,255,255,0.5)',
                    borderRadius: '2px',
                    letterSpacing: '0.2em',
                  }}
                >
                  Cancel
                </button>
                <button
                  onClick={handleSendInvite}
                  disabled={inviteLoading || !inviteInput.trim()}
                  className="flex-1 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all disabled:opacity-50"
                  style={{
                    background: 'linear-gradient(135deg, #fff 0%, #e0e0e0 100%)',
                    color: '#000',
                    borderRadius: '2px',
                    letterSpacing: '0.2em',
                    boxShadow: '0 4px 14px rgba(255,255,255,0.1)',
                  }}
                >
                  {inviteLoading ? 'Sending...' : 'Send Invite'}
                </button>
              </div>
              {renderExternalShareButtons(inviteModal?.name)}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  function renderCreateMenu() {
    if (!showCreateMenu) return null;
    return (
      <div className="fixed inset-0 z-50" onClick={() => setShowCreateMenu(false)}>
        <div className="absolute inset-0 bg-black/50" />
        <div
          className="absolute top-16 right-4 left-4 max-w-sm ml-auto animate-drop-down"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Nike-style card — sharp 2px corners, dark gradient, red accent
              line, ambient red spotlight, big tracked eyebrow + title.
              Mirrors the "Your Next Workout" / "My Workouts" cards. */}
          <div
            className="relative overflow-hidden"
            style={{
              background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
              borderRadius: '2px',
              boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
            }}
          >
            <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25))' }} />
            <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />

            <div className="relative px-5 pt-5 pb-3">
              <p className="text-[10px] text-white/30 uppercase font-light" style={{ letterSpacing: '0.3em' }}>Create</p>
              <h2 className="text-[26px] font-black text-white tracking-tight mt-1" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>
                NEW WORKOUT
              </h2>
            </div>
            <div className="border-t border-white/10" />

            <div className="relative p-2 space-y-0.5">
              <button
                data-tutorial="create-workout-option"
                onClick={() => { completeTutorialAction('create-workout-chosen'); setShowCreateMenu(false); setCreateWorkoutOpen(true); }}
                className="w-full text-left p-3 flex items-center gap-3.5 active:scale-[0.98] transition-all hover:bg-white/5 active:bg-white/10"
                style={{ borderRadius: '2px' }}
              >
                <div className="w-10 h-10 flex items-center justify-center shrink-0" style={{ borderRadius: '2px', background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)', boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)' }}>
                  <svg className="w-5 h-5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M8 20L11 4h2l3 16" />
                    <line x1="9.5" y1="12" x2="14.5" y2="12" />
                    <line x1="8.8" y1="16" x2="15.2" y2="16" />
                    <circle cx="12" cy="8" r="1.8" />
                    <circle cx="10" cy="12" r="1.8" />
                    <circle cx="14" cy="12" r="1.8" />
                    <circle cx="8.8" cy="16.5" r="2" />
                    <circle cx="15.2" cy="16.5" r="2" />
                    <line x1="3" y1="21" x2="21" y2="21" />
                    <circle cx="3" cy="21" r="1" fill="currentColor" />
                    <circle cx="21" cy="21" r="1" fill="currentColor" />
                  </svg>
                </div>
                <div className="flex-1 min-w-0">
                  <h4 className="text-[11.05px] font-bold uppercase text-white tracking-wider" style={{ letterSpacing: '0.1em' }}>Create a Workout</h4>
                  <p className="text-[9.35px] text-white/40 font-light mt-0.5">Build a standalone workout</p>
                </div>
                <svg className="w-4 h-4 text-wf-gray-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                </svg>
              </button>
              <div className="border-t border-white/5 mx-3" />
              <button
                onClick={() => { setShowCreateMenu(false); navigate('/programs/create'); }}
                className="w-full text-left p-3 flex items-center gap-3.5 active:scale-[0.98] transition-all hover:bg-white/5 active:bg-white/10"
                style={{ borderRadius: '2px' }}
              >
                <div className="w-10 h-10 bg-wf-blue/20 flex items-center justify-center shrink-0" style={{ borderRadius: '2px' }}>
                  <svg className="w-5 h-5 text-wf-blue" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 12h16.5m-16.5 3.75h16.5M3.75 19.5h16.5M5.625 4.5h12.75a1.875 1.875 0 010 3.75H5.625a1.875 1.875 0 010-3.75z" />
                  </svg>
                </div>
                <div className="flex-1 min-w-0">
                  <h4 className="text-[11.05px] font-bold uppercase text-white tracking-wider" style={{ letterSpacing: '0.1em' }}>New Program</h4>
                  <p className="text-[9.35px] text-white/40 font-light mt-0.5">Create a group of workouts</p>
                </div>
                <svg className="w-4 h-4 text-wf-gray-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                </svg>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  function renderBeginModals() {
    return (
      <>
        {/* Optional warm-up prompt — fires when navigating to a workout
            whose program has a prehab template attached (Robin Gallant).
            Yes routes to the prehab session; No skips straight to the
            real workout via skipPrehab=true. */}
        <MissedWorkoutsModal {...missedPromptCtl.modalProps} />
        {createWorkoutOpen && (
          <CreateWorkoutModal
            programs={programs}
            onCancel={() => setCreateWorkoutOpen(false)}
            onConfirm={(values) => { setCreateWorkoutOpen(false); navigate(createWorkoutUrl(values)); }}
          />
        )}
        {logAsYouGoName !== null && (
          <StartEmptyWorkoutModal
            name={logAsYouGoName}
            onNameChange={setLogAsYouGoName}
            saving={logAsYouGoSaving}
            error={logAsYouGoError}
            onCancel={() => setLogAsYouGoName(null)}
            onConfirm={handleConfirmLogAsYouGo}
          />
        )}
        {prehabPrompt && (
          <div
            className="fixed inset-0 z-[110] flex items-center justify-center px-5"
            onClick={() => setPrehabPrompt(null)}
            role="dialog"
            aria-modal="true"
            aria-labelledby="workouts-prehab-title"
          >
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
            <div
              ref={prehabTrapRef}
              className="relative w-full max-w-sm overflow-hidden"
              style={{
                background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                borderRadius: '2px',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25))' }} />
              <div className="p-5">
                <p className="text-[10px] uppercase font-light mb-1" style={{ color: 'rgba(239,68,68,0.85)', letterSpacing: '0.3em' }}>Optional</p>
                <h3 id="workouts-prehab-title" className="text-[20px] font-black text-white tracking-tight mb-2">WARM-UP</h3>
                <p className="text-[13px] text-white/65 leading-relaxed mb-5">
                  Would you like to do the prehabilitation warm-up before this workout?
                </p>
                <div className="flex gap-2">
                  <button
                    onClick={() => {
                      const p = prehabPrompt;
                      setPrehabPrompt(null);
                      navigateToWorkout(p.templateId, p.date, { skipPrehab: true });
                    }}
                    className="flex-1 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all text-white/80"
                    style={{ letterSpacing: '0.2em', borderRadius: '2px', border: '1px solid rgba(255,255,255,0.2)', background: 'transparent' }}
                  >
                    No
                  </button>
                  <button
                    onClick={() => {
                      const p = prehabPrompt;
                      setPrehabPrompt(null);
                      navigate(`/session/${p.prehabTemplateId}/${p.date}`);
                    }}
                    className="flex-1 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all text-white"
                    style={{
                      letterSpacing: '0.2em',
                      borderRadius: '2px',
                      background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
                      boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
                    }}
                  >
                    Yes
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
        {beginModal && !conflictInfo && (
          <div
            className={`fixed inset-0 flex items-center justify-center px-5 ${tutorial.active ? 'z-[200]' : 'z-50'}`}
            onClick={closeBeginModal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="workouts-begin-title"
          >
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
            <div
              ref={beginModalTrapRef}
              data-tutorial="begin-modal"
              className="relative w-full max-w-sm overflow-hidden"
              style={{
                background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                borderRadius: '2px',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Red accent line */}
              <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25), transparent)' }} />
              {/* Ambient red spotlight */}
              <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />

              <div className="relative p-6">
                <div className="flex items-start justify-between mb-4">
                  <div>
                    <p className="text-[11px] uppercase font-light mb-2" style={{ letterSpacing: '0.3em', color: 'rgba(239,68,68,0.8)' }}>Schedule</p>
                    <h3 id="workouts-begin-title" className="text-[22px] font-black text-white tracking-tight" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>BEGIN PROGRAM</h3>
                  </div>
                  <button
                    onClick={closeBeginModal}
                    aria-label="Close"
                    className="w-7 h-7 flex items-center justify-center active:scale-90 transition-all shrink-0"
                    style={{ color: 'rgba(255,255,255,0.3)' }}
                    onMouseEnter={(e) => { e.currentTarget.style.color = 'rgba(255,255,255,0.8)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.color = 'rgba(255,255,255,0.3)'; }}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
                <p className="text-[12px] text-white/50 font-light leading-relaxed mb-5">
                  {beginModal.isFeatured
                    ? <>Schedule the full <span className="text-white font-semibold">{beginModal.weekCount}-week {beginModal.name}</span> to your calendar. This will add {beginModal.templates.length} days of workouts and rest days.</>
                    : <>Schedule <span className="text-white font-semibold">{beginModal.name}</span> starting from a day of your choice.</>}
                  {startWeekdayOf(beginModal) != null && (
                    <> Day 1 of this program is a {WEEKDAY_FULL[startWeekdayOf(beginModal)]}, so it starts on the next {WEEKDAY_FULL[startWeekdayOf(beginModal)]} — change the date if you like.</>
                  )}
                </p>
                {!showDatePicker ? (
                  <div className="flex gap-3">
                    <button
                      data-tutorial="start-today-btn"
                      onClick={handleStartToday}
                      disabled={beginSaving}
                      className={`flex-1 py-3.5 text-[11px] font-bold uppercase active:scale-[0.97] transition-all ${beginSaving ? 'opacity-50 pointer-events-none' : ''}`}
                      style={{
                        background: 'linear-gradient(135deg, #fff 0%, #e0e0e0 100%)',
                        color: '#000',
                        borderRadius: '2px',
                        letterSpacing: '0.2em',
                        boxShadow: '0 4px 14px rgba(255,255,255,0.1)',
                      }}
                    >
                      {beginSaving ? 'Saving...' : 'Start Today'}
                    </button>
                    <button
                      onClick={() => {
                        // flushSync renders the input synchronously so showPicker()
                        // still runs inside the user-gesture window the browser needs.
                        flushSync(() => setShowDatePicker(true));
                        const el = beginDateRef.current;
                        if (el) {
                          el.focus();
                          try { el.showPicker?.(); } catch {}
                        }
                      }}
                      className="flex-1 py-3.5 text-[11px] font-bold uppercase active:scale-[0.97] transition-all border"
                      style={{
                        background: 'transparent',
                        borderColor: 'rgba(255,255,255,0.15)',
                        color: 'rgba(255,255,255,0.5)',
                        borderRadius: '2px',
                        letterSpacing: '0.2em',
                      }}
                    >
                      Choose Date
                    </button>
                  </div>
                ) : (
                  <div className="flex gap-2 mt-1">
                    <input
                      type="date"
                      value={beginDateInput}
                      min={new Date().toLocaleDateString('en-CA')}
                      onChange={(e) => setBeginDateInput(e.target.value)}
                      className="flex-1 px-3 py-3 text-white text-sm focus:outline-none"
                      style={{
                        background: 'rgba(0,0,0,0.3)',
                        border: '1px solid rgba(255,255,255,0.08)',
                        borderRadius: '2px',
                      }}
                      onFocus={(e) => { e.currentTarget.style.borderColor = 'rgba(239,68,68,0.6)'; }}
                      onBlur={(e) => { e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)'; }}
                      ref={beginDateRef}
                    />
                    <button
                      onClick={handleBeginDate}
                      disabled={!beginDateInput || beginSaving}
                      className="px-5 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all disabled:opacity-40"
                      style={{
                        background: 'linear-gradient(135deg, #fff 0%, #e0e0e0 100%)',
                        color: '#000',
                        borderRadius: '2px',
                        letterSpacing: '0.2em',
                        boxShadow: '0 4px 14px rgba(255,255,255,0.1)',
                      }}
                    >
                      Schedule
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {conflictInfo && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center px-5"
            onClick={() => setConflictInfo(null)}
            role="dialog"
            aria-modal="true"
            aria-labelledby="workouts-conflict-title"
          >
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
            <div
              ref={conflictTrapRef}
              className="relative w-full max-w-sm overflow-hidden"
              style={{
                background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                borderRadius: '2px',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Red accent line */}
              <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25), transparent)' }} />
              {/* Ambient red spotlight */}
              <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />

              <div className="relative p-6">
                <p className="text-[11px] uppercase font-light mb-2" style={{ letterSpacing: '0.3em', color: 'rgba(239,68,68,0.8)' }}>Warning</p>
                <h3 id="workouts-conflict-title" className="text-[22px] font-black text-white tracking-tight mb-3" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>OVERWRITE<br/>WORKOUTS?</h3>
                <p className="text-[12px] text-white/50 font-light leading-relaxed mb-4">
                  {beginModal?.isFeatured
                    ? 'You already have workouts for these dates. Beginning this program will remove them from the calendar:'
                    : 'This will overwrite your current workout on:'}
                </p>
                <ul className="mb-5 space-y-2 max-h-48 overflow-y-auto">
                  {(conflictInfo.conflicts.length > 10 ? conflictInfo.conflicts.slice(0, 8) : conflictInfo.conflicts).map((c) => (
                    <li key={c.dayLabel} className="flex items-start gap-2">
                      <div className="w-1.5 h-1.5 rounded-full bg-wf-red mt-1.5 shrink-0" />
                      <div>
                        <span className="text-sm font-semibold text-wf-red">{c.dayLabel}</span>
                        <span className="text-xs text-white/50 ml-1">({c.workoutName})</span>
                      </div>
                    </li>
                  ))}
                  {conflictInfo.conflicts.length > 10 && (
                    <li className="text-xs text-white/50 pl-3.5">
                      ...and {conflictInfo.conflicts.length - 8} more workouts
                    </li>
                  )}
                </ul>
                <div className="flex gap-2">
                  <button
                    onClick={() => setConflictInfo(null)}
                    className="flex-1 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all border"
                    style={{
                      background: 'transparent',
                      borderColor: 'rgba(255,255,255,0.15)',
                      color: 'rgba(255,255,255,0.5)',
                      borderRadius: '2px',
                      letterSpacing: '0.2em',
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => applyEntries(conflictInfo.pendingEntries)}
                    className="flex-1 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all"
                    style={{
                      background: 'linear-gradient(135deg, #ef4444 0%, #b91c1c 100%)',
                      color: '#fff',
                      borderRadius: '2px',
                      letterSpacing: '0.2em',
                      boxShadow: '0 4px 14px rgba(239,68,68,0.25)',
                    }}
                  >
                    Overwrite
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </>
    );
  }

  function renderAddWorkoutModals() {
    return (
      <>
        {addWorkoutModal && !addConflictInfo && (
          <div
            className={`fixed inset-0 flex ${tutorial.active ? 'z-[200] items-center justify-center px-5' : 'z-50 items-start justify-center pt-24 px-5'}`}
            onClick={closeAddWorkoutModal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="workouts-add-title"
          >
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
            <div
              ref={addWorkoutTrapRef}
              className={`relative w-full max-w-sm overflow-hidden ${tutorial.active ? '' : 'animate-drop-down'}`}
              style={{
                background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                borderRadius: '2px',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Red accent line */}
              <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25), transparent)' }} />
              {/* Ambient red spotlight */}
              <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />

              <div className="relative p-6">
                <div className="flex items-start justify-between mb-4">
                  <div>
                    <p className="text-[11px] uppercase font-light mb-2" style={{ letterSpacing: '0.3em', color: 'rgba(239,68,68,0.8)' }}>Calendar</p>
                    <h3 id="workouts-add-title" className="text-[22px] font-black text-white tracking-tight" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>ADD WORKOUT</h3>
                  </div>
                  <button
                    onClick={closeAddWorkoutModal}
                    aria-label="Close"
                    className="w-7 h-7 flex items-center justify-center active:scale-90 transition-all shrink-0"
                    style={{ color: 'rgba(255,255,255,0.3)' }}
                    onMouseEnter={(e) => { e.currentTarget.style.color = 'rgba(255,255,255,0.8)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.color = 'rgba(255,255,255,0.3)'; }}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
                <p className="text-[12px] text-white/50 font-light leading-relaxed mb-5">
                  Add <span className="text-white font-semibold">{addWorkoutModal.name}</span> to your calendar.
                </p>
                {!showAddDatePicker ? (
                  <div className="flex gap-3">
                    <button
                      onClick={handleAddToday}
                      className="flex-1 py-3.5 text-[11px] font-bold uppercase active:scale-[0.97] transition-all"
                      style={{
                        background: 'linear-gradient(135deg, #fff 0%, #e0e0e0 100%)',
                        color: '#000',
                        borderRadius: '2px',
                        letterSpacing: '0.2em',
                        boxShadow: '0 4px 14px rgba(255,255,255,0.1)',
                      }}
                    >
                      Begin Today
                    </button>
                    <button
                      onClick={() => {
                        flushSync(() => setShowAddDatePicker(true));
                        const el = addDateRef.current;
                        if (el) {
                          el.focus();
                          try { el.showPicker?.(); } catch {}
                        }
                      }}
                      className="flex-1 py-3.5 text-[11px] font-bold uppercase active:scale-[0.97] transition-all border"
                      style={{
                        background: 'transparent',
                        borderColor: 'rgba(255,255,255,0.15)',
                        color: 'rgba(255,255,255,0.5)',
                        borderRadius: '2px',
                        letterSpacing: '0.2em',
                      }}
                    >
                      Choose Date
                    </button>
                  </div>
                ) : (
                  <div className="flex gap-2 mt-1">
                    <input
                      type="date"
                      value={addDateInput}
                      min={new Date().toLocaleDateString('en-CA')}
                      onChange={(e) => setAddDateInput(e.target.value)}
                      className="flex-1 px-3 py-3 text-white text-sm focus:outline-none"
                      style={{
                        background: 'rgba(0,0,0,0.3)',
                        border: '1px solid rgba(255,255,255,0.08)',
                        borderRadius: '2px',
                      }}
                      onFocus={(e) => { e.currentTarget.style.borderColor = 'rgba(239,68,68,0.6)'; }}
                      onBlur={(e) => { e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)'; }}
                      ref={addDateRef}
                    />
                    <button
                      onClick={handleAddDate}
                      disabled={!addDateInput}
                      className="px-5 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all disabled:opacity-40"
                      style={{
                        background: 'linear-gradient(135deg, #fff 0%, #e0e0e0 100%)',
                        color: '#000',
                        borderRadius: '2px',
                        letterSpacing: '0.2em',
                        boxShadow: '0 4px 14px rgba(255,255,255,0.1)',
                      }}
                    >
                      Schedule
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {addConflictInfo && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center px-5"
            onClick={() => setAddConflictInfo(null)}
            role="dialog"
            aria-modal="true"
            aria-labelledby="workouts-add-conflict-title"
          >
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
            <div
              ref={addConflictTrapRef}
              className="relative w-full max-w-sm overflow-hidden"
              style={{
                background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                borderRadius: '2px',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Red accent line */}
              <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25), transparent)' }} />
              {/* Ambient red spotlight */}
              <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />

              <div className="relative p-6">
                <p className="text-[11px] uppercase font-light mb-2" style={{ letterSpacing: '0.3em', color: 'rgba(239,68,68,0.8)' }}>Warning</p>
                <h3 id="workouts-add-conflict-title" className="text-[22px] font-black text-white tracking-tight mb-3" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>OVERWRITE<br/>WORKOUT?</h3>
                <p className="text-[12px] text-white/50 font-light leading-relaxed mb-3">
                  This will replace the current workout on:
                </p>
                <div className="flex items-start gap-2 mb-5">
                  <div className="w-1.5 h-1.5 rounded-full bg-wf-red mt-1.5 shrink-0" />
                  <div>
                    <span className="text-sm font-semibold text-wf-red">{addConflictInfo.dayName}</span>
                    <span className="text-xs text-white/50 ml-1">({addConflictInfo.workoutName})</span>
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => setAddConflictInfo(null)}
                    className="flex-1 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all border"
                    style={{
                      background: 'transparent',
                      borderColor: 'rgba(255,255,255,0.15)',
                      color: 'rgba(255,255,255,0.5)',
                      borderRadius: '2px',
                      letterSpacing: '0.2em',
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => applyAddWorkout(addConflictInfo.entry)}
                    className="flex-1 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all"
                    style={{
                      background: 'linear-gradient(135deg, #ef4444 0%, #b91c1c 100%)',
                      color: '#fff',
                      borderRadius: '2px',
                      letterSpacing: '0.2em',
                      boxShadow: '0 4px 14px rgba(239,68,68,0.25)',
                    }}
                  >
                    Overwrite
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </>
    );
  }

  // Trainers section — pre-launch gate. If somehow selectedGroup gets set
  // to 'partners' without the FF_TRAINERS flag (deep link via
  // location.state.openSection, stale state, anything weird), bounce back
  // to the default group instead of rendering the mock-trainer content.
  // The non-clickable Trainers card on the main Workouts page (search for
  // "Trainers card — Nike style" further down in this file) is the
  // primary defense; this is belt-and-suspenders. Also clears any
  // selectedTrainer so the trainer profile sub-view can't render either.
  if (selectedGroup === 'partners' && !trainersUnlocked) {
    if (selectedTrainer) setSelectedTrainer(null);
    setSelectedGroup(null);
    return null;
  }

  // Trainer profile view
  if (selectedGroup === 'partners' && selectedTrainer) {
    const trainerData = getTrainerById(selectedTrainer);
    if (!trainerData) return null;

    async function handleTrainerAddToday(workout) {
      let templateId;
      try {
        const res = await api('/templates', {
          method: 'POST',
          body: JSON.stringify({
            name: `${workout.name} - ${trainerData.name}`,
            description: workout.description || '',
            exercises: workout.exercises,
          }),
        });
        templateId = res.id;
      } catch (err) {
        if (import.meta.env.DEV) console.error(err);
        return;
      }
      // User-local "today" so a user in Asia logging at 11pm doesn't roll over to tomorrow (UTC).
      const dateStr = new Date().toLocaleDateString('en-CA');
      const schedule = await api(`/schedule?from=${dateStr}&to=${dateStr}`);
      const existing = schedule.find((s) => s.date === dateStr && s.templateId);
      if (existing) {
        setAddConflictInfo({
          dayName: `${DAY_NAMES_FULL[new Date().getDay()]}, ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`,
          workoutName: existing.templateName || 'Unknown workout',
          entry: { date: dateStr, templateId },
        });
      } else {
        await api('/schedule', {
          method: 'PUT',
          body: JSON.stringify({ schedule: [{ date: dateStr, templateId }] }),
        });
        navigate('/calendar');
      }
    }

    async function handleTrainerAddDate(workout) {
      if (!addDateInput) return;
      let templateId;
      try {
        const res = await api('/templates', {
          method: 'POST',
          body: JSON.stringify({
            name: `${workout.name} - ${trainerData.name}`,
            description: workout.description || '',
            exercises: workout.exercises,
          }),
        });
        templateId = res.id;
      } catch (err) {
        if (import.meta.env.DEV) console.error(err);
        return;
      }
      const date = new Date(addDateInput + 'T00:00:00');
      const dateStr = addDateInput;
      const schedule = await api(`/schedule?from=${dateStr}&to=${dateStr}`);
      const existing = schedule.find((s) => s.date === dateStr && s.templateId);
      if (existing) {
        setAddConflictInfo({
          dayName: `${DAY_NAMES_FULL[date.getDay()]}, ${date.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`,
          workoutName: existing.templateName || 'Unknown workout',
          entry: { date: dateStr, templateId },
        });
      } else {
        await api('/schedule', {
          method: 'PUT',
          body: JSON.stringify({ schedule: [{ date: dateStr, templateId }] }),
        });
        navigate('/calendar');
      }
    }

    return (
      <TrainerProfile
        trainer={trainerData}
        bioExpanded={bioExpanded}
        setBioExpanded={setBioExpanded}
        expandedWorkoutCard={expandedWorkoutCard}
        setExpandedWorkoutCard={setExpandedWorkoutCard}
        onBack={() => setSelectedTrainer(null)}
        onPreviewWorkout={setPreviewWorkout}
        onAddToday={handleTrainerAddToday}
        onChooseDate={() => setShowAddDatePicker(true)}
        showAddDatePicker={showAddDatePicker}
        setShowAddDatePicker={setShowAddDatePicker}
        addDateInput={addDateInput}
        setAddDateInput={setAddDateInput}
        onAddDate={handleTrainerAddDate}
        addConflictInfo={addConflictInfo}
        setAddConflictInfo={setAddConflictInfo}
        onApplyAddWorkout={applyAddWorkout}
      />
    );
  }

  // Challenges view — pre-launch gate. If somehow selectedGroup gets set
  // to 'challenges' without the FF_CHALLENGES flag (deep link, stale
  // state, anything weird), bounce back to the default group instead of
  // rendering. The card-level gate above is the primary defense; this is
  // belt-and-suspenders.
  if (selectedGroup === 'challenges' && !challengesUnlocked) {
    setSelectedGroup(null);
    return null;
  }
  if (selectedGroup === 'challenges') {
    return (
      <div className="pb-24">
        <StickyHeader title="CHALLENGES" titleStyle={{ fontSize: '26.4px' }} />
        <div className="px-4 mb-3">
          <button
            onClick={() => { setSelectedGroup(null); setChallengeTab('active'); setChallengeAccordion(null); }}
            className="inline-flex items-center gap-1 text-sm text-wf-gray-400 active:text-white transition-colors"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
            </svg>
            All Workouts
          </button>
        </div>

        <div className="px-4">
          {/* Segmented Control — Nike style */}
          <div
            className="flex p-[3px] mb-4"
            style={{
              background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
              borderRadius: '2px',
              boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
            }}
          >
            {['active', 'upcoming', 'completed'].map(tab => {
              const isActive = challengeTab === tab;
              return (
                <button
                  key={tab}
                  onClick={() => { setChallengeTab(tab); setChallengeAccordion(null); }}
                  className="flex-1 text-[11px] font-bold uppercase py-2.5 active:scale-[0.97] transition-all"
                  style={{
                    borderRadius: '2px',
                    letterSpacing: '0.2em',
                    background: isActive ? 'linear-gradient(135deg, #fff 0%, #e0e0e0 100%)' : 'transparent',
                    color: isActive ? '#000' : 'rgba(255,255,255,0.45)',
                    boxShadow: isActive ? '0 4px 14px rgba(255,255,255,0.1)' : 'none',
                    border: 'none',
                    cursor: 'pointer',
                  }}
                >
                  {tab}
                </button>
              );
            })}
          </div>

          {/* Active Tab */}
          {challengeTab === 'active' && (
            <div className="space-y-4">
              {/* Challenge Card 1: Max Push-Ups */}
              <div style={{
                borderRadius: '20px', overflow: 'hidden', position: 'relative',
                background: 'linear-gradient(135deg, #1a0a0a 0%, #0a0808 50%, #1a0505 100%)',
                border: '1px solid rgba(239,68,68,0.15)',
              }}>
                <div style={{ position: 'absolute', inset: 0, background: 'radial-gradient(circle at 30% 40%, rgba(239,68,68,0.2) 0%, transparent 60%)', filter: 'blur(20px)' }} />
                <div style={{ position: 'relative', zIndex: 1, padding: '24px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                    <div style={{ fontSize: '9px', color: 'rgba(239,68,68,0.7)', letterSpacing: '3px', textTransform: 'uppercase', fontWeight: 700 }}>Active Challenge</div>
                    <span style={{ fontSize: '9px', fontWeight: 700, color: 'rgba(239,68,68,0.8)', letterSpacing: '2px', textTransform: 'uppercase', background: 'rgba(239,68,68,0.12)', padding: '3px 8px', borderRadius: '6px', border: '1px solid rgba(239,68,68,0.3)' }}>Live</span>
                  </div>
                  <div style={{ fontSize: '22px', fontWeight: 800, color: 'white', marginBottom: '4px' }}>Max Push-Ups</div>
                  <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.4)', marginBottom: '16px' }}>60 seconds — how many can you do?</div>

                  {/* Stats */}
                  <div style={{ display: 'flex', justifyContent: 'center', gap: '24px', marginBottom: '16px' }}>
                    <div style={{ textAlign: 'center' }}>
                      <span style={{ fontSize: '28px', fontWeight: 200, color: 'white', fontFamily: 'system-ui', letterSpacing: '-2px' }}>47</span>
                      <div style={{ fontSize: '8px', color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginTop: '2px' }}>Your Best</div>
                    </div>
                    <div style={{ textAlign: 'center' }}>
                      <span style={{ fontSize: '28px', fontWeight: 200, color: '#ef4444', fontFamily: 'system-ui', letterSpacing: '-2px' }}>63</span>
                      <div style={{ fontSize: '8px', color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginTop: '2px' }}>#1 Spot</div>
                    </div>
                    <div style={{ textAlign: 'center' }}>
                      <span style={{ fontSize: '28px', fontWeight: 200, color: '#fbbf24', fontFamily: 'system-ui', letterSpacing: '-2px' }}>#3</span>
                      <div style={{ fontSize: '8px', color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginTop: '2px' }}>Your Rank</div>
                    </div>
                  </div>

                  {/* Countdown */}
                  <div style={{ display: 'flex', justifyContent: 'center', gap: '12px', marginBottom: '16px' }}>
                    {[{ val: '2', label: 'Days' }, { val: '14', label: 'Hours' }, { val: '23', label: 'Min' }].map((t, i) => (
                      <div key={i} style={{ background: 'rgba(255,255,255,0.06)', borderRadius: '10px', padding: '8px 14px', textAlign: 'center' }}>
                        <div style={{ fontSize: '18px', fontWeight: 200, color: 'white', fontFamily: 'system-ui', letterSpacing: '-1px' }}>{t.val}</div>
                        <div style={{ fontSize: '8px', color: 'rgba(255,255,255,0.3)', letterSpacing: '1px', textTransform: 'uppercase' }}>{t.label}</div>
                      </div>
                    ))}
                  </div>

                  {/* Accordion sections */}
                  <div style={{ borderRadius: '14px', overflow: 'hidden', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
                    {[
                      { key: 'rules', title: 'Rules & Scoring', icon: '📋', content: 'Complete as many push-ups as possible in 60 seconds. Must have full range of motion. Record a video for verification. Top 3 win prizes.' },
                      { key: 'submit', title: 'Submit Your Entry', icon: '🎯', content: 'Record yourself doing push-ups for 60 seconds. Count your total and submit with video proof. You can submit multiple times — only your best counts.' },
                      { key: 'leaders', title: 'Leaderboard', icon: '🏆', content: '1. Will M. — 63 push-ups\n2. ZJ — 58 push-ups\n3. You — 47 push-ups\n4. Mike T. — 42 push-ups\n5. Sarah K. — 38 push-ups' },
                    ].map((row) => (
                      <div key={row.key}>
                        <button onClick={() => setChallengeAccordion(challengeAccordion === row.key ? null : row.key)} style={{
                          width: '100%', display: 'flex', alignItems: 'center', gap: '12px',
                          padding: '14px 16px', background: 'transparent', border: 'none',
                          borderBottom: '1px solid rgba(255,255,255,0.04)', cursor: 'pointer',
                        }}>
                          <span style={{ fontSize: '16px' }}>{row.icon}</span>
                          <span style={{ flex: 1, fontSize: '14px', fontWeight: 600, color: 'white', textAlign: 'left' }}>{row.title}</span>
                          <svg style={{ width: '16px', height: '16px', color: 'rgba(255,255,255,0.4)', transform: challengeAccordion === row.key ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform 0.2s ease' }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" /></svg>
                        </button>
                        {challengeAccordion === row.key && (
                          <div style={{ padding: '12px 16px 16px 44px', fontSize: '13px', color: 'rgba(255,255,255,0.5)', lineHeight: 1.7, whiteSpace: 'pre-line', borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                            {row.content}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Submit button — Nike dark variant */}
                  <button
                    style={{
                      width: '100%', padding: '14px', borderRadius: '2px', border: 'none', marginTop: '16px',
                      background: 'linear-gradient(135deg, #0a0a0a 0%, #1a1a1a 100%)',
                      color: '#9ca3af',
                      fontSize: '11px', fontWeight: 700, cursor: 'pointer',
                      letterSpacing: '0.2em', textTransform: 'uppercase',
                      boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
                    }}
                    className="active:scale-[0.98] transition-all"
                  >
                    Submit Your Entry
                  </button>
                </div>
              </div>

              {/* Challenge Card 2: Plank Hold (Coming Soon) */}
              <div style={{
                borderRadius: '20px', overflow: 'hidden',
                background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)',
                padding: '24px',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <div style={{ fontSize: '9px', color: 'rgba(249,115,22,0.6)', letterSpacing: '3px', textTransform: 'uppercase', fontWeight: 700 }}>Coming Soon</div>
                  <span style={{ fontSize: '9px', fontWeight: 700, color: 'rgba(249,115,22,0.7)', background: 'rgba(249,115,22,0.1)', padding: '3px 8px', borderRadius: '6px', border: '1px solid rgba(249,115,22,0.2)' }}>Upcoming</span>
                </div>
                <div style={{ fontSize: '18px', fontWeight: 800, color: 'white', marginBottom: '4px' }}>Plank Hold Challenge</div>
                <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.4)' }}>How long can you hold a plank? Starts next Monday.</div>
              </div>

              {/* Timeline / Activity Feed */}
              <div style={{ marginTop: '8px' }}>
                <div style={{ fontSize: '10px', color: 'rgba(255,255,255,0.3)', letterSpacing: '3px', textTransform: 'uppercase', fontWeight: 600, marginBottom: '14px' }}>
                  Activity
                </div>
                {[
                  { time: 'Just now', text: 'You submitted 47 push-ups', color: '#22c55e' },
                  { time: '2h ago', text: 'ZJ beat your record with 58', color: '#ef4444' },
                  { time: '5h ago', text: 'Mike T. submitted 42 push-ups', color: '#3b82f6' },
                  { time: 'Yesterday', text: 'Challenge started — 128 participants', color: '#f97316' },
                  { time: '2 days ago', text: 'You joined Max Push-Ups Challenge', color: '#8b5cf6' },
                ].map((event, i, arr) => (
                  <div key={i} style={{ display: 'flex', gap: '14px' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '12px' }}>
                      <div style={{ width: '10px', height: '10px', borderRadius: '50%', background: event.color, flexShrink: 0 }} />
                      {i < arr.length - 1 && <div style={{ width: '2px', flex: 1, background: 'rgba(255,255,255,0.06)', marginTop: '4px' }} />}
                    </div>
                    <div style={{ flex: 1, paddingBottom: i < arr.length - 1 ? '16px' : '0' }}>
                      <div style={{ fontSize: '10px', color: 'rgba(255,255,255,0.3)', marginBottom: '2px' }}>{event.time}</div>
                      <div style={{ fontSize: '13px', color: 'rgba(255,255,255,0.7)', fontWeight: 500 }}>{event.text}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Upcoming Tab */}
          {challengeTab === 'upcoming' && (
            <div className="space-y-4">
              <div style={{ borderRadius: '20px', padding: '40px 20px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', textAlign: 'center' }}>
                <div style={{ fontSize: '40px', marginBottom: '12px' }}>⏳</div>
                <div style={{ fontSize: '18px', fontWeight: 700, color: 'white', marginBottom: '6px' }}>Plank Hold Challenge</div>
                <div style={{ fontSize: '13px', color: 'rgba(255,255,255,0.4)', marginBottom: '16px' }}>How long can you hold a plank?</div>
                <div style={{ fontSize: '11px', color: 'rgba(239,68,68,0.6)', letterSpacing: '2px', textTransform: 'uppercase', fontWeight: 600 }}>Starts next Monday</div>
              </div>
              <div style={{ borderRadius: '20px', padding: '40px 20px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', textAlign: 'center' }}>
                <div style={{ fontSize: '40px', marginBottom: '12px' }}>🏋️</div>
                <div style={{ fontSize: '18px', fontWeight: 700, color: 'white', marginBottom: '6px' }}>1-Rep Max Week</div>
                <div style={{ fontSize: '13px', color: 'rgba(255,255,255,0.4)', marginBottom: '16px' }}>Test your limits on the big 3</div>
                <div style={{ fontSize: '11px', color: 'rgba(249,115,22,0.6)', letterSpacing: '2px', textTransform: 'uppercase', fontWeight: 600 }}>Coming in 3 weeks</div>
              </div>
            </div>
          )}

          {/* Completed Tab */}
          {challengeTab === 'completed' && (
            <div className="space-y-4">
              <div style={{ borderRadius: '20px', padding: '24px 20px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '16px' }}>
                  <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: 'rgba(34,197,94,0.15)', border: '1px solid rgba(34,197,94,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '24px' }}>✓</div>
                  <div>
                    <div style={{ fontSize: '16px', fontWeight: 700, color: 'white' }}>1-Rep Max Week</div>
                    <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.4)' }}>Completed Oct 12, 2025</div>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '12px' }}>
                  <div style={{ flex: 1, padding: '12px', borderRadius: '12px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', textAlign: 'center' }}>
                    <div style={{ fontSize: '22px', fontWeight: 200, color: 'white', fontFamily: 'system-ui' }}>225</div>
                    <div style={{ fontSize: '8px', color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginTop: '2px' }}>Your Max</div>
                  </div>
                  <div style={{ flex: 1, padding: '12px', borderRadius: '12px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', textAlign: 'center' }}>
                    <div style={{ fontSize: '22px', fontWeight: 200, color: '#fbbf24', fontFamily: 'system-ui' }}>#5</div>
                    <div style={{ fontSize: '8px', color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginTop: '2px' }}>Final Rank</div>
                  </div>
                  <div style={{ flex: 1, padding: '12px', borderRadius: '12px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', textAlign: 'center' }}>
                    <div style={{ fontSize: '22px', fontWeight: 200, color: 'white', fontFamily: 'system-ui' }}>42</div>
                    <div style={{ fontSize: '8px', color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginTop: '2px' }}>Participants</div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Featured Workouts view
  if (selectedGroup === 'featured') {
    return (
      <div>
        <StickyHeader title="FEATURED WORKOUTS" titleStyle={{ fontSize: '26.4px' }} />

        {/* Back button */}
        <div className="px-4 mb-3">
          <button
            onClick={() => setSelectedGroup(null)}
            className="inline-flex items-center gap-1 text-sm text-wf-gray-400 active:text-white transition-colors"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
            </svg>
            All Workouts
          </button>
        </div>

        <div className="px-4 pb-4 space-y-3">
          {/* Will's Beginner Program — teaser card, sits above Hypertrophy. */}
          <div
            onClick={() => navigate('/pre-gym')}
            className="fade-slide-up"
            style={{ position: 'relative', overflow: 'hidden', borderRadius: '4px', cursor: 'pointer' }}
          >
            {/* Shimmering blue accent bar at top — distinct from Hypertrophy's red */}
            <div style={{
              position: 'absolute', top: 0, left: 0, right: 0, height: '3px', zIndex: 3,
              background: 'linear-gradient(90deg, rgba(56,189,248,0.15) 0%, rgba(56,189,248,1) 45%, rgba(255,255,255,0.8) 50%, rgba(56,189,248,1) 55%, rgba(56,189,248,0.15) 100%)',
              backgroundSize: '200% 100%',
              animation: 'heroAccentShimmer 8s linear infinite',
            }} />
            {/* Studio backdrop gradient */}
            <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(180deg, #1a1a1a 0%, #252525 30%, #2a2a2a 50%, #1a1a1a 80%, #0d0d0d 100%)', borderRadius: '4px' }} />
            {/* Spotlight glow */}
            <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', width: '500px', height: '500px', background: 'radial-gradient(circle, rgba(56,189,248,0.06) 0%, rgba(56,189,248,0.02) 40%, transparent 70%)', filter: 'blur(20px)', pointerEvents: 'none' }} />

            <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '28px 32px 32px' }}>
              <p style={{ fontSize: '10px', color: 'rgba(56,189,248,0.7)', letterSpacing: '0.3em', textTransform: 'uppercase', fontWeight: 600, marginBottom: '10px' }}>New Program</p>
              <h2 style={{ fontSize: '26px', fontWeight: 900, lineHeight: 1, letterSpacing: '-0.5px', marginBottom: '14px', textAlign: 'center', fontFamily: 'system-ui', color: 'white' }}>
                WILL'S BEGINNER PROGRAM
              </h2>
              <p style={{ fontSize: '13px', color: 'rgba(255,255,255,0.45)', fontWeight: 300, textAlign: 'center', maxWidth: '320px', lineHeight: 1.5 }}>
                An at-home starter program for anyone not quite ready for the gym yet — pick your body parts and whatever equipment you have (bodyweight, bands, dumbbells, a pull-up bar) and build your own workout.
              </p>
            </div>
          </div>

          {/* ----- Original Will's Hypertrophy Program card — kept so you can swap back (flip `false` → `true` below, and flip the animated version off) ----- */}
          {false && (
          <div
            onClick={() => {
              track('featured_program_viewed', {
                program: 'wills_hypertrophy',
                enrolled: !!featuredEnrollment.enrolled,
                source: 'hero_card',
              });
              navigate('/featured-session');
            }}
            className="fade-slide-up cursor-pointer active:scale-[0.98] transition-transform"
            style={{ position: 'relative', overflow: 'hidden' }}
          >
            {/* Studio backdrop gradient */}
            <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(180deg, #1a1a1a 0%, #252525 30%, #2a2a2a 50%, #1a1a1a 80%, #0d0d0d 100%)', borderRadius: '4px' }} />
            {/* Spotlight glow behind subject */}
            <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', width: '500px', height: '500px', background: 'radial-gradient(circle, rgba(255,255,255,0.08) 0%, rgba(255,255,255,0.02) 40%, transparent 70%)', filter: 'blur(20px)', pointerEvents: 'none' }} />
            {/* Secondary warm glow */}
            <div style={{ position: 'absolute', top: '30%', left: '20%', width: '300px', height: '300px', background: 'radial-gradient(circle, rgba(239,68,68,0.05) 0%, transparent 60%)', filter: 'blur(40px)', pointerEvents: 'none' }} />

            <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center', paddingTop: '24px', paddingBottom: '32px' }}>
              {/* Program label */}
              <p style={{ fontSize: '10px', color: 'rgba(255,255,255,0.4)', letterSpacing: '0.3em', textTransform: 'uppercase', fontWeight: 300, marginBottom: '8px' }}>Featured Program</p>
              <h2 className="replab-title-shimmer" style={{ fontSize: '26px', fontWeight: 900, lineHeight: 1, letterSpacing: '-0.5px', marginBottom: '24px', textAlign: 'center', fontFamily: 'system-ui' }}>
                WILL'S HYPERTROPHY PROGRAM
              </h2>

              {/* Floating photo */}
              <div style={{ position: 'relative' }}>
                {/* Floor shadow */}
                <div style={{ position: 'absolute', bottom: '-16px', left: '50%', transform: 'translateX(-50%)', width: '70%', height: '32px', background: 'radial-gradient(ellipse, rgba(0,0,0,0.6) 0%, transparent 70%)', filter: 'blur(8px)' }} />
                <img
                  src="/RepLabPhotoShoot.png"
                  alt="Will training"
                  style={{ position: 'relative', width: '280px', maxWidth: '75vw', objectFit: 'contain', filter: 'drop-shadow(0 10px 30px rgba(0,0,0,0.5))' }}
                />
              </div>

              {/* Text + CTA below photo */}
              <div style={{ marginTop: '24px', textAlign: 'center', padding: '0 32px' }}>
                <p style={{ fontSize: '13px', color: 'rgba(255,255,255,0.4)', fontWeight: 300, marginBottom: '10px' }}>12 weeks. 6 workouts per week. Built for growth.</p>
                <p style={{ fontSize: '11px', color: 'rgba(255,255,255,0.25)', fontWeight: 300, marginBottom: '20px' }}>
                  Chest · Bis/RDs · Quads · Tris/Shoulders · Back/Traps · Glutes/Hams · Rest
                </p>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    if (featuredEnrollment.enrolled && featuredEnrollment.nextDay) {
                      // Enrolled with upcoming workouts — go directly to next workout
                      navigate('/featured-session', { state: { week: featuredEnrollment.nextWeek, day: featuredEnrollment.nextDay } });
                    } else if (featuredEnrollment.enrolled && !featuredEnrollment.nextDay) {
                      // All workouts completed — open scheduling modal to restart
                      const fp = enrichedPrograms.find(p => p.isFeatured);
                      if (fp) openBeginProgram(e, fp);
                      else navigate('/featured-session');
                    } else {
                      // Not enrolled — open scheduling modal to pick start date
                      const fp = enrichedPrograms.find(p => p.isFeatured);
                      if (fp) openBeginProgram(e, fp);
                      else navigate('/featured-session');
                    }
                  }}
                  className="active:bg-white/10 transition-colors"
                  style={{ padding: '12px 40px', borderRadius: '100px', border: '1px solid rgba(255,255,255,0.7)', background: 'transparent', color: 'white', fontSize: '11px', fontWeight: 600, letterSpacing: '0.2em', textTransform: 'uppercase', cursor: 'pointer', boxShadow: '0 4px 15px rgba(0,0,0,0.3)' }}
                >
                  {featuredEnrollment.enrolled
                    ? (featuredEnrollment.nextDay ? 'Resume Program' : 'Restart Program')
                    : 'Start Program'}
                </button>
                <div style={{ marginTop: '12px' }}>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      navigate('/featured-session');
                    }}
                    className="active:bg-white/10 transition-colors"
                    style={{ padding: '12px 40px', borderRadius: '100px', border: '1px solid rgba(255,255,255,0.7)', background: 'transparent', color: 'white', fontSize: '11px', fontWeight: 600, letterSpacing: '0.2em', textTransform: 'uppercase', cursor: 'pointer', boxShadow: '0 4px 15px rgba(0,0,0,0.3)' }}
                  >
                    Program Overview
                  </button>
                </div>
              </div>
            </div>
          </div>
          )}

          {/* Will's Hypertrophy Program — Nike-style animated hero (Ken Burns photo + shimmer accent + counter roll) */}
          <div
            onClick={() => {
              track('featured_program_viewed', {
                program: 'wills_hypertrophy',
                enrolled: !!featuredEnrollment.enrolled,
                source: 'hero_card',
              });
              navigate('/featured-session');
            }}
            className="fade-slide-up cursor-pointer active:scale-[0.98] transition-transform"
            style={{ position: 'relative', overflow: 'hidden', borderRadius: '4px' }}
          >
            {/* Shimmering red accent bar at top */}
            <div style={{
              position: 'absolute', top: 0, left: 0, right: 0, height: '3px', zIndex: 3,
              background: 'linear-gradient(90deg, rgba(239,68,68,0.15) 0%, rgba(239,68,68,1) 45%, rgba(255,255,255,0.8) 50%, rgba(239,68,68,1) 55%, rgba(239,68,68,0.15) 100%)',
              backgroundSize: '200% 100%',
              animation: 'heroAccentShimmer 8s linear infinite',
            }} />
            {/* Studio backdrop gradient */}
            <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(180deg, #1a1a1a 0%, #252525 30%, #2a2a2a 50%, #1a1a1a 80%, #0d0d0d 100%)', borderRadius: '4px' }} />
            {/* Spotlight glow behind subject */}
            <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', width: '500px', height: '500px', background: 'radial-gradient(circle, rgba(255,255,255,0.08) 0%, rgba(255,255,255,0.02) 40%, transparent 70%)', filter: 'blur(20px)', pointerEvents: 'none' }} />
            {/* Secondary warm glow */}
            <div style={{ position: 'absolute', top: '30%', left: '20%', width: '300px', height: '300px', background: 'radial-gradient(circle, rgba(239,68,68,0.05) 0%, transparent 60%)', filter: 'blur(40px)', pointerEvents: 'none' }} />

            <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center', paddingTop: '24px', paddingBottom: '32px' }}>
              {/* Program label */}
              <p style={{ fontSize: '10px', color: 'rgba(255,255,255,0.4)', letterSpacing: '0.3em', textTransform: 'uppercase', fontWeight: 300, marginBottom: '8px' }}>Featured Program</p>
              <h2 className="replab-title-shimmer" style={{ fontSize: '26px', fontWeight: 900, lineHeight: 1, letterSpacing: '-0.5px', marginBottom: '24px', textAlign: 'center', fontFamily: 'system-ui' }}>
                WILL'S HYPERTROPHY PROGRAM
              </h2>

              {/* Floating photo — Ken Burns slow zoom */}
              <div style={{ position: 'relative' }}>
                {/* Floor shadow */}
                <div style={{ position: 'absolute', bottom: '-16px', left: '50%', transform: 'translateX(-50%)', width: '70%', height: '32px', background: 'radial-gradient(ellipse, rgba(0,0,0,0.6) 0%, transparent 70%)', filter: 'blur(8px)' }} />
                <img
                  src="/RepLabPhotoShoot.png"
                  alt="Will training"
                  style={{
                    position: 'relative', width: '280px', maxWidth: '75vw', objectFit: 'contain',
                    filter: 'drop-shadow(0 10px 30px rgba(0,0,0,0.5))',
                    animation: 'kenBurns 18s ease-in-out infinite',
                    transformOrigin: 'center center',
                  }}
                />
              </div>

              {/* Counter-roll stats row (replaces the static "12 weeks. 6 workouts per week" line) */}
              <div ref={setHeroStatsRef} style={{ marginTop: '28px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '20px' }}>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: '30px', fontWeight: 900, color: 'white', fontFamily: 'system-ui', letterSpacing: '-1px', lineHeight: '0.9' }}>
                    <AnimatedCounter target={12} visible={heroStatsVisible} />
                  </div>
                  <div style={{ fontSize: '9px', color: 'rgba(255,255,255,0.4)', letterSpacing: '0.25em', textTransform: 'uppercase', fontWeight: 600, marginTop: '4px' }}>Weeks</div>
                </div>
                <div style={{ width: '1px', height: '28px', background: 'rgba(255,255,255,0.12)' }} />
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: '30px', fontWeight: 900, color: 'white', fontFamily: 'system-ui', letterSpacing: '-1px', lineHeight: '0.9' }}>
                    <AnimatedCounter target={6} visible={heroStatsVisible} />
                  </div>
                  <div style={{ fontSize: '9px', color: 'rgba(255,255,255,0.4)', letterSpacing: '0.25em', textTransform: 'uppercase', fontWeight: 600, marginTop: '4px' }}>Per Week</div>
                </div>
                <div style={{ width: '1px', height: '28px', background: 'rgba(255,255,255,0.12)' }} />
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: '30px', fontWeight: 900, color: '#ef4444', fontFamily: 'system-ui', letterSpacing: '-1px', lineHeight: '0.9' }}>
                    <AnimatedCounter target={72} visible={heroStatsVisible} />
                  </div>
                  <div style={{ fontSize: '9px', color: 'rgba(255,255,255,0.4)', letterSpacing: '0.25em', textTransform: 'uppercase', fontWeight: 600, marginTop: '4px' }}>Sessions</div>
                </div>
              </div>

              {/* Text + CTA below counter row */}
              <div style={{ marginTop: '20px', textAlign: 'center', padding: '0 32px' }}>
                <p style={{ fontSize: '10px', color: 'rgba(255,255,255,0.3)', letterSpacing: '0.25em', textTransform: 'uppercase', fontWeight: 500, marginBottom: '10px' }}>Built for growth</p>
                <p style={{ fontSize: '11px', color: 'rgba(255,255,255,0.25)', fontWeight: 300, marginBottom: '20px' }}>
                  Chest · Bis/RDs · Quads · Tris/Shoulders · Back/Traps · Glutes/Hams · Rest
                </p>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    if (featuredEnrollment.enrolled && featuredEnrollment.nextDay) {
                      navigate('/featured-session', { state: { week: featuredEnrollment.nextWeek, day: featuredEnrollment.nextDay } });
                    } else if (featuredEnrollment.enrolled && !featuredEnrollment.nextDay) {
                      const fp = enrichedPrograms.find(p => p.isFeatured);
                      if (fp) openBeginProgram(e, fp);
                      else navigate('/featured-session');
                    } else {
                      const fp = enrichedPrograms.find(p => p.isFeatured);
                      if (fp) openBeginProgram(e, fp);
                      else navigate('/featured-session');
                    }
                  }}
                  className="active:bg-white/10 transition-colors"
                  style={{ padding: '12px 40px', borderRadius: '100px', border: '1px solid rgba(255,255,255,0.7)', background: 'transparent', color: 'white', fontSize: '11px', fontWeight: 600, letterSpacing: '0.2em', textTransform: 'uppercase', cursor: 'pointer', boxShadow: '0 4px 15px rgba(0,0,0,0.3)' }}
                >
                  {featuredEnrollment.enrolled
                    ? (featuredEnrollment.nextDay ? 'Resume Program' : 'Restart Program')
                    : 'Start Program'}
                </button>
                <div style={{ marginTop: '12px' }}>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      navigate('/featured-session');
                    }}
                    className="active:bg-white/10 transition-colors"
                    style={{ padding: '12px 40px', borderRadius: '100px', border: '1px solid rgba(255,255,255,0.7)', background: 'transparent', color: 'white', fontSize: '11px', fontWeight: 600, letterSpacing: '0.2em', textTransform: 'uppercase', cursor: 'pointer', boxShadow: '0 4px 15px rgba(0,0,0,0.3)' }}
                  >
                    Program Overview
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* More coming soon */}
          <div className="fade-slide-up" style={{
            animationDelay: '80ms',
            marginTop: '50px',
            background: 'linear-gradient(135deg, #0a0a0a 0%, #1a0808 50%, #0a0606 100%)',
            borderRadius: '24px',
            padding: '28px 24px',
            position: 'relative',
            overflow: 'hidden',
            border: '0.75px solid rgba(255,255,255,0.15)',
          }}>
            <div style={{ position: 'absolute', top: '40%', left: '50%', width: '160px', height: '160px', transform: 'translate(-50%, -50%)', borderRadius: '50%', background: 'radial-gradient(circle, rgba(239,68,68,0.15) 0%, transparent 70%)', filter: 'blur(25px)' }} />
            <div style={{ position: 'relative', zIndex: 1, textAlign: 'center' }}>
              <div style={{ fontSize: '10px', color: 'rgba(239,68,68,0.5)', letterSpacing: '3px', textTransform: 'uppercase', fontWeight: 600, marginBottom: '8px' }}>
                Coming Soon
              </div>
              <p style={{ fontSize: '13px', color: 'rgba(255,255,255,0.35)' }}>More featured programs dropping soon</p>
            </div>
          </div>

        </div>

        {renderBeginModals()}

      </div>
    );
  }

  // Featured Trainers list view
  if (selectedGroup === 'partners') {
    return (
      <div>
        <StickyHeader title="Featured Trainers" />

        {/* Back button */}
        <div className="px-4 mb-3">
          <button
            onClick={() => setSelectedGroup(null)}
            className="inline-flex items-center gap-1 text-sm text-wf-gray-400 active:text-white transition-colors"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
            </svg>
            All Workouts
          </button>
        </div>

        <div className="px-4 space-y-3 pb-4">
          {getTrainers().map((trainer, idx) => (
            <div
              key={trainer.id}
              onClick={() => setSelectedTrainer(trainer.id)}
              className="glass-card rounded-xl p-4 fade-slide-up cursor-pointer active:scale-[0.98] transition-transform"
              style={{ animationDelay: `${idx * 80}ms` }}
            >
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-full overflow-hidden shrink-0">
                  {trainer.photo ? (
                    <img src={trainer.photo} alt={trainer.name} className="w-full h-full object-cover" />
                  ) : (
                    <div className="w-full h-full bg-purple-500/20 flex items-center justify-center">
                      <span className="text-lg font-bold text-purple-400">{trainer.initials}</span>
                    </div>
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-lg font-semibold text-white">{trainer.name}</h3>
                  <p className="text-xs text-wf-gray-500">{trainer.tags.slice(0, 3).join(' \u00b7 ')}</p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <svg className="w-3 h-3 text-yellow-400" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path fillRule="evenodd" d="M10.868 2.884c-.321-.772-1.415-.772-1.736 0l-1.83 4.401-4.753.381c-.833.067-1.171 1.107-.536 1.651l3.62 3.102-1.106 4.637c-.194.813.691 1.456 1.405 1.02L10 15.591l4.069 2.485c.713.436 1.598-.207 1.404-1.02l-1.106-4.637 3.62-3.102c.635-.544.297-1.584-.536-1.65l-4.752-.382-1.831-4.401z" clipRule="evenodd" />
                  </svg>
                  <span className="text-xs font-semibold text-wf-gray-400">{trainer.stats.rating}</span>
                </div>
                <svg className="w-4 h-4 text-wf-gray-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                </svg>
              </div>
            </div>
          ))}

          {/* Become a Trainer */}
          {user?.role !== 'trainer' && (
            <div className="glass-card rounded-xl overflow-hidden fade-slide-up" style={{ animationDelay: `${getTrainers().length * 80}ms` }}>
              <div className="h-1.5 bg-gradient-to-r from-wf-cyan to-purple-500" />
              <div className="p-5">
                <div className="flex items-center gap-3 mb-3">
                  <div className="w-10 h-10 rounded-full bg-wf-cyan/15 flex items-center justify-center shrink-0">
                    <svg className="w-5 h-5 text-wf-cyan" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
                    </svg>
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-white">Become a Trainer</h3>
                    <p className="text-xs text-wf-gray-500">Share your workouts with the community</p>
                  </div>
                </div>

                {trainerAppLoading ? (
                  <p className="text-sm text-wf-gray-500">Loading...</p>
                ) : trainerApp?.status === 'pending' ? (
                  <div className="bg-yellow-500/10 border border-yellow-500/20 rounded-xl p-4">
                    <div className="flex items-center gap-2 mb-1">
                      <div className="w-2 h-2 rounded-full bg-yellow-400 animate-pulse" />
                      <span className="text-sm font-semibold text-yellow-400">Application Pending</span>
                    </div>
                    <p className="text-xs text-wf-gray-400">Your application is being reviewed. We'll notify you once a decision is made.</p>
                  </div>
                ) : trainerApp?.status === 'rejected' ? (
                  <div className="bg-red-500/10 border border-red-500/20 rounded-xl p-4">
                    <div className="flex items-center gap-2 mb-1">
                      <div className="w-2 h-2 rounded-full bg-red-400" />
                      <span className="text-sm font-semibold text-red-400">Application Not Approved</span>
                    </div>
                    <p className="text-xs text-wf-gray-400 mb-3">Your previous application was not approved. You can submit a new one.</p>
                    <button
                      onClick={() => { setShowTrainerForm(true); setTrainerApp(null); }}
                      className="text-sm font-semibold text-wf-cyan active:opacity-70 transition-opacity"
                    >
                      Apply Again
                    </button>
                  </div>
                ) : showTrainerForm ? (
                  <div className="space-y-3">
                    <p className="text-sm text-wf-gray-400">Tell us about your fitness experience and why you'd like to be a trainer on RepLab.</p>
                    <textarea
                      value={trainerAppMsg}
                      onChange={(e) => setTrainerAppMsg(e.target.value)}
                      placeholder="Your experience, certifications, specialties..."
                      rows={4}
                      className="w-full glass-input rounded-xl px-4 py-3 text-sm text-white placeholder:text-wf-gray-600 focus:outline-none resize-none"
                    />
                    <div className="flex gap-2">
                      <button
                        onClick={() => { setShowTrainerForm(false); setTrainerAppMsg(''); }}
                        className="flex-1 glass-card text-wf-gray-400 font-semibold py-3 rounded-xl text-sm active:scale-[0.98] transition-all"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={submitTrainerApplication}
                        disabled={trainerAppSubmitting}
                        className="flex-1 btn-create py-3 active:scale-[0.98] transition-all disabled:opacity-50"
                      >
                        {trainerAppSubmitting ? 'Submitting...' : 'Submit Application'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    onClick={() => setShowTrainerForm(true)}
                    className="w-full btn-create py-3 active:scale-[0.98] transition-all"
                  >
                    Apply Now
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Group list view — programs within Browse or My Workouts
  if (selectedGroup && !selectedProgram) {
    const isBrowse = selectedGroup === 'browse';
    const groupPrograms = isBrowse ? browsePrograms : myPrograms;
    const groupTitle = isBrowse ? 'WORKOUT LIBRARY' : 'MY WORKOUTS';

    return (
      <div>
        <StickyHeader title={groupTitle} titleStyle={{ fontSize: '26.4px' }}>
          {!isBrowse && (
            // Matches the "+ Create" button on the main Workouts hub
            // (StickyHeader CTA at the top of the Workouts page) so the two
            // CTAs read as the same control across pages.
            <button
              onClick={() => setShowCreateMenu(true)}
              className="active:scale-[0.97] transition-all text-white text-[11px] font-bold uppercase px-3.5 py-2 whitespace-nowrap shrink-0"
              style={{
                letterSpacing: '0.15em',
                borderRadius: '2px',
                background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
                boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
              }}
            >
              + Create
            </button>
          )}
        </StickyHeader>

        {/* Back row — "All Workouts" on the left, collapsible search on the
            right (browse only). Closed = magnifying-glass icon button.
            Tapping expands into a full-width input that pushes the back
            label off the row; tapping the X collapses + clears the term. */}
        <div className="px-4 mb-3">
          <div className="flex items-center gap-3 h-9">
            {!browseSearchOpen && (
              <button
                onClick={() => setSelectedGroup(null)}
                className="inline-flex items-center gap-1 text-sm text-wf-gray-400 active:text-white transition-colors"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
                </svg>
                All Workouts
              </button>
            )}

            {isBrowse && groupPrograms.length > 0 && (
              browseSearchOpen ? (
                <div className="relative flex-1">
                  <svg className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-wf-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
                  </svg>
                  <input
                    type="search"
                    aria-label="Search programs and workouts"
                    value={browseSearch}
                    onChange={(e) => setBrowseSearch(e.target.value)}
                    placeholder="Search programs and workouts..."
                    autoFocus
                    className="w-full glass-input rounded-xl pl-10 pr-9 py-2 text-white text-sm placeholder:text-wf-gray-500 focus:outline-none"
                  />
                  <button
                    onClick={() => { setBrowseSearchOpen(false); setBrowseSearch(''); }}
                    aria-label="Close search"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-wf-gray-500 active:text-white"
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setBrowseSearchOpen(true)}
                  aria-label="Search programs"
                  className="ml-auto w-9 h-9 rounded-xl bg-white/10 flex items-center justify-center active:scale-90 transition-all shrink-0"
                >
                  <svg className="w-4 h-4 text-wf-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
                  </svg>
                </button>
              )
            )}
          </div>
        </div>

        {/* Filter toggles (browse only) — fully dynamic: pills are derived
            from the programType values that actually exist in the DB. Any
            new type added server-side appears here automatically.
            LABEL_OVERRIDES only handles cases where the snake_case key reads
            poorly (e.g. "strength_conditioning" → "Shred"); anything else is
            auto-titlecased on display. */}
        {isBrowse && (() => {
          const LABEL_OVERRIDES = {
            strength_conditioning: 'Shred',
            hypertrophy_strength: 'Hypertrophy & Strength',
            glute_focused: 'Glute-Focused',
          };
          const titleCase = (s) =>
            String(s)
              .split('_')
              .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
              .join(' ');
          // Explicit display order: All → Hypertrophy → Glute-Focused →
          // Strength → Shred → anything else (alphabetical fallback for new
          // types that haven't been pinned yet).
          const PINNED_ORDER = ['hypertrophy', 'glute_focused', 'strength', 'strength_conditioning'];
          const orderedTypes = [
            ...PINNED_ORDER.filter((t) => browseAvailableTypes.has(t)),
            ...Array.from(browseAvailableTypes)
              .filter((t) => !PINNED_ORDER.includes(t))
              .sort(),
          ];
          const dynamicFilters = [
            { value: 'all', label: 'All' },
            ...orderedTypes.map((value) => ({
              value,
              label: LABEL_OVERRIDES[value] || titleCase(value),
            })),
          ];
          return (
            <div className="px-4">
              <FilterPillsRow
                value={browseFilter}
                onChange={setBrowseFilter}
                filters={dynamicFilters}
              />
            </div>
          );
        })()}

        <div className="px-4">
          {(() => {
            const typeFiltered = isBrowse && browseFilter !== 'all'
              ? groupPrograms.filter((p) => p.programType === browseFilter)
              : groupPrograms;
            // Search matches programs by their own name OR by any of the
            // program's individual workout (template) names. A program with a
            // matching workout still shows in the program card list so users
            // can drill in if they want the whole program.
            const q = browseSearch.trim().toLowerCase();
            const filtered = isBrowse && q
              ? typeFiltered.filter((p) => {
                  if (p.name.toLowerCase().includes(q)) return true;
                  return (p.templates || []).some(
                    (t) => !t.isRest && (t.name || '').toLowerCase().includes(q)
                  );
                })
              : typeFiltered;

            // Surface every individual workout that matches so users can add
            // a single day to their calendar without committing to the whole
            // program. Only shown in the Browse Library and only while
            // searching. Excludes rest days (no exercises to log) and prehab
            // templates (already filtered out by getEnrichedPrograms).
            const matchingWorkouts = isBrowse && q
              ? typeFiltered.flatMap((p) =>
                  (p.templates || [])
                    .filter((t) => !t.isRest && (t.name || '').toLowerCase().includes(q))
                    .map((t) => ({ template: t, programName: p.name, programId: p.id }))
                )
              : [];

            // Split into own programs and shared programs (My Workouts only)
            const ownProgramsRaw = isBrowse ? filtered : filtered.filter((p) => !acceptedSharesMap[p.id]);
            const sharedPrograms = isBrowse ? [] : filtered.filter((p) => acceptedSharesMap[p.id]);

            // Detect the "My Workouts" pseudo-program (server auto-creates
            // it on first empty-start; partial unique index keeps it 1-per-
            // user). In the My Workouts view we promote its templates into
            // a flat list and hide the program-card itself; the user's
            // OTHER custom programs still render below as cards.
            const myWorkoutsProgram = !isBrowse
              ? ownProgramsRaw.find((p) => (p.name || '').toLowerCase() === 'my workouts')
              : null;
            const ownPrograms = !isBrowse && myWorkoutsProgram
              ? ownProgramsRaw.filter((p) => p.id !== myWorkoutsProgram.id)
              : ownProgramsRaw;
            // Flat list of uncategorized custom workouts. Excludes rest days
            // (placeholders, no exercises to log) and prehab templates
            // (getEnrichedPrograms already strips those out, but be explicit).
            const myWorkoutsTemplatesAll = !isBrowse && myWorkoutsProgram
              ? (myWorkoutsProgram.templates || []).filter((t) => !t.isRest && !t.isPrehab)
              : [];
            // Split by ownership so user-created workouts and workouts
            // shared by other users live in separate sections on the My
            // Workouts page. Template.userId comes from the /templates
            // payload (server/db.js getTemplates: SELECT * FROM templates
            // WHERE user_id IS NULL OR user_id = $1, mapped to userId on
            // the way out). currentUserId is the auth user's id; null-
            // userId templates (global seeds) are treated as owned for
            // the user's surface since they're not "shared by another
            // person".
            const currentUserId = user?.id;
            // Newest first (by createdAt, then list position / id), grouped
            // by the month each workout was made — utils/workoutMonths.js.
            const myWorkoutsTemplates = myWorkoutsTemplatesAll
              .filter((t) => t.userId == null || t.userId === currentUserId)
              .sort(newestFirst);
            const sharedWorkoutsTemplates = myWorkoutsTemplatesAll
              .filter((t) => t.userId != null && t.userId !== currentUserId)
              .sort(newestFirst);
            const myWorkoutsMonths = groupWorkoutsByMonth(myWorkoutsTemplates);
            const sharedWorkoutsMonths = groupWorkoutsByMonth(sharedWorkoutsTemplates);
            // Position in its list (across month groups) for the fade-in stagger.
            const staggerIndex = new Map([
              ...myWorkoutsTemplates.map((t, i) => [t.id, i]),
              ...sharedWorkoutsTemplates.map((t, i) => [t.id, i]),
            ]);

            // Sort the user's other custom programs by their existing
            // sort_order (no more "My Workouts" pin — that program is now
            // promoted into the flat list above).
            if (!isBrowse) {
              ownPrograms.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
            }

            if (
              ownPrograms.length === 0 &&
              sharedPrograms.length === 0 &&
              matchingWorkouts.length === 0 &&
              myWorkoutsTemplates.length === 0 &&
              browseSearch.trim()
            ) {
              return (
                <div className="glass-card rounded-2xl p-8 text-center">
                  <p className="text-wf-gray-400 text-sm">No programs or workouts matching "{browseSearch}"</p>
                </div>
              );
            }
            if (
              ownPrograms.length === 0 &&
              sharedPrograms.length === 0 &&
              pendingShares.length === 0 &&
              myWorkoutsTemplates.length === 0
            ) {
              return (
                <div className="glass-card rounded-2xl p-8 flex flex-col items-center text-center">
                  <div className="w-16 h-16 rounded-2xl bg-wf-red/10 flex items-center justify-center mb-4">
                    <svg className="w-8 h-8 text-wf-red" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 12h16.5m-16.5 3.75h16.5M3.75 19.5h16.5M5.625 4.5h12.75a1.875 1.875 0 010 3.75H5.625a1.875 1.875 0 010-3.75z" />
                    </svg>
                  </div>
                  <h3 className="text-white font-bold text-lg mb-1">No Workouts Yet</h3>
                  <p className="text-wf-gray-400 text-sm mb-4">Create your first workout or browse the library to find a program that fits your goals.</p>
                  <div className="flex gap-2">
                    <button onClick={() => setShowCreateMenu(true)} className="btn-create px-5 py-3 active:scale-[0.98] transition-all">
                      Create Workout
                    </button>
                    <button onClick={() => setSelectedGroup('browse')} className="glass-card text-white font-semibold px-5 py-3 rounded-xl text-sm active:scale-[0.98] transition-all">
                      Browse Library
                    </button>
                  </div>
                </div>
              );
            }
            return (
              <>
                {/* Matching Workouts — only while searching the Browse Library.
                    Lets users add a single workout (one calendar day) without
                    committing to the whole program. Tapping a row opens the
                    existing add-workout modal (same flow as the calendar's
                    "+ Add Workout" tap). */}
                {matchingWorkouts.length > 0 && (
                  <div className="mb-5">
                    <p
                      className="text-[10px] uppercase font-bold mb-2"
                      style={{ color: 'rgba(239,68,68,0.85)', letterSpacing: '0.25em' }}
                    >
                      Workouts
                    </p>
                    <div className="space-y-2">
                      {matchingWorkouts.map(({ template, programName, programId }) => (
                        <button
                          key={`wk-${programId}-${template.id}`}
                          onClick={() => openAddWorkout(template)}
                          className="w-full glass-card rounded-xl px-4 py-3 flex items-center gap-3 active:scale-[0.99] transition-all text-left"
                        >
                          <div className="w-9 h-9 rounded-lg bg-wf-red/15 flex items-center justify-center shrink-0">
                            <svg className="w-4 h-4 text-wf-red" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                            </svg>
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="text-sm font-semibold text-white truncate">{template.name}</div>
                            <div className="text-[11px] text-wf-gray-500 truncate">
                              from {programName} · {template.exercises?.length || 0} {(template.exercises?.length || 0) === 1 ? 'exercise' : 'exercises'}
                            </div>
                          </div>
                          <svg className="w-4 h-4 text-wf-gray-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                          </svg>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* My Workouts landing order per user spec — program cards
                    render FIRST (this block, immediately below); the
                    uncategorized "MY WORKOUTS" flat list renders AFTER.
                    The Browse Library view (isBrowse=true) still flows the
                    same way: the uncategorized block is `!isBrowse`-gated
                    so it disappears entirely in Browse mode and the
                    programs render as the FlipCard scroller. */}
                {ownPrograms.length > 0 && (
                  isBrowse ? (
                    <div
                      className="flex flex-col gap-4 overflow-y-auto scrollbar-hide snap-y snap-mandatory pb-4"
                      style={{ WebkitOverflowScrolling: 'touch', maxHeight: 'calc(100vh - 260px)' }}
                    >
                      {ownPrograms.map((program, idx) => {
                        const BROWSE_COLORS = ['#ef4444', '#3b82f6', '#22c55e', '#a855f7'];
                        const programColor = BROWSE_COLORS[idx % BROWSE_COLORS.length];
                        return (
                          <LibraryFlipCard
                            key={program.id}
                            program={program}
                            programColor={programColor}
                            idx={idx}
                            isFlipped={flippedLibraryCards.has(program.id)}
                            onFlip={toggleLibraryFlip}
                            onView={(id) => {
                              setSelectedProgram(id);
                              setSelectedWeek(null);
                              setBrowseSearch('');
                              completeTutorialAction('program-selected');
                            }}
                            navigate={navigate}
                            openBeginProgram={openBeginProgram}
                            dataTutorial={idx === 0 ? 'program-card' : undefined}
                          />
                        );
                      })}
                    </div>
                  ) : (
                    <div>
                      <div className="flex items-baseline gap-2 mb-3">
                        <p
                          className="text-[11px] uppercase font-bold"
                          style={{ color: 'rgba(239,68,68,0.85)', letterSpacing: '0.3em' }}
                        >
                          // Programs
                        </p>
                        <h3 className="text-[16px] font-black text-white tracking-tight" style={{ fontFamily: 'system-ui' }}>
                          MY PROGRAMS
                        </h3>
                      </div>
                      <div className="space-y-4 pb-4">
                        {/* My Workouts list — own programs get Begin Program
                            too (program builder, 2026-11-23); ProgramCard hides
                            it when the program has no workouts. */}
                        {ownPrograms.map((program, idx) => (
                          // In My Workouts, jump straight to the program's
                          // workout list (selectedWeek=1) so the user never
                          // sees the week-card breakdown — their programs
                          // get rendered as one flat bucket via the
                          // selectedGroup==='my' branch in the weeks split
                          // above. Browse Library still uses selectedWeek=null
                          // (the existing onSelect for the Browse mount).
                          <ProgramCard key={program.id} program={program} idx={idx} dataTutorial={idx === 0 ? 'program-card' : undefined} onSelect={(id) => { setSelectedProgram(id); setSelectedWeek(1); setBrowseSearch(''); completeTutorialAction('program-selected'); }} onBegin={!isBrowse ? openBeginProgram : undefined} onDelete={!isBrowse ? handleDeleteProgram : undefined} onShare={!isBrowse ? (p) => openShareModal(p) : undefined} onNavigateFeatured={program.isFeatured ? () => navigate('/featured-session') : undefined} />
                        ))}
                      </div>
                    </div>
                  )
                )}

                {/* My Workouts — flat list of uncategorized custom workouts.
                    Renders AFTER the programs block above per user spec
                    ("programs on top, uncategorized workouts below").
                    The "My Workouts" pseudo-program is auto-created by
                    /sessions/start-empty and is no longer rendered as a
                    program card. Templates in it surface here with
                    Add-to-Calendar (reuses openAddWorkout) and
                    Move-to-Program (PUT /templates/:id/program). */}
                {!isBrowse && (myWorkoutsTemplates.length > 0 || myWorkoutsProgram) && (
                  <div className="mb-6">
                    <div className="flex items-baseline gap-2 mb-3">
                      <p
                        className="text-[11px] uppercase font-bold"
                        style={{ color: 'rgba(239,68,68,0.85)', letterSpacing: '0.3em' }}
                      >
                        // Uncategorized
                      </p>
                      <h3 className="text-[16px] font-black text-white tracking-tight" style={{ fontFamily: 'system-ui' }}>
                        MY WORKOUTS
                      </h3>
                    </div>
                    {myWorkoutsTemplates.length === 0 ? (
                      <div
                        className="px-5 py-6 text-center"
                        style={{
                          background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                          borderRadius: '2px',
                          boxShadow: '0 8px 30px rgba(0,0,0,0.4), 0 2px 8px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.04)',
                        }}
                      >
                        <p className="text-[12px] text-white/50 font-light leading-relaxed">
                          Start an empty workout from the calendar — it'll land here.
                        </p>
                      </div>
                    ) : (
                      renderMonthGroups(myWorkoutsMonths, 'my-workouts', (t) => (
                          <div
                            key={t.id}
                            data-testid="my-workout-card"
                            style={{
                              animationDelay: `${(staggerIndex.get(t.id) || 0) * 60}ms`,
                              position: 'relative',
                              overflow: 'hidden',
                              borderRadius: '2px',
                              background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                              boxShadow: '0 8px 30px rgba(0,0,0,0.4), 0 2px 8px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.04)',
                            }}
                            className="fade-slide-up"
                          >
                            {/* Red accent stripe on the left edge — matches
                                the program-detail week-card accent */}
                            <div
                              className="absolute left-0 top-0 bottom-0"
                              style={{ width: '2px', background: 'linear-gradient(180deg, #ef4444, rgba(239,68,68,0.25))' }}
                              aria-hidden="true"
                            />
                            <div style={{ padding: '14px 18px 14px 22px' }}>
                              <div
                                role="button"
                                tabIndex={0}
                                onClick={() => navigate(myWorkoutEditPath(t.id))}
                                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(myWorkoutEditPath(t.id)); } }}
                                className="cursor-pointer active:opacity-80 transition-opacity"
                              >
                                <div className="text-[15px] font-black text-white tracking-tight uppercase truncate" style={{ fontFamily: 'system-ui' }}>
                                  {t.name}
                                </div>
                                <div className="text-[11px] text-white/30 font-light mt-0.5">
                                  {(t.exercises || []).length} {(t.exercises || []).length === 1 ? 'exercise' : 'exercises'}
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center gap-x-1 gap-y-2 mt-3" onClick={(e) => e.stopPropagation()}>
                                <button
                                  onClick={() => openAddWorkout(t)}
                                  className="active:scale-[0.97] transition-all text-white text-[10px] font-bold uppercase px-2.5 py-2 whitespace-nowrap"
                                  style={{
                                    letterSpacing: '0.1em',
                                    borderRadius: '2px',
                                    background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
                                    boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
                                  }}
                                  title="Add to calendar"
                                >
                                  + Calendar
                                </button>
                                <button
                                  onClick={() => navigate(myWorkoutEditPath(t.id))}
                                  aria-label={`Edit ${t.name}`}
                                  className="active:scale-[0.97] transition-all text-white/80 text-[10px] font-bold uppercase px-2 py-2 whitespace-nowrap"
                                  style={{
                                    letterSpacing: '0.1em',
                                    borderRadius: '2px',
                                    background: 'rgba(255,255,255,0.06)',
                                    border: '1px solid rgba(255,255,255,0.12)',
                                  }}
                                  title="Edit workout"
                                >
                                  Edit
                                </button>
                                <button
                                  onClick={() => setMoveTemplateModal(t)}
                                  className="active:scale-[0.97] transition-all text-white/80 text-[10px] font-bold uppercase px-2 py-2 whitespace-nowrap"
                                  style={{
                                    letterSpacing: '0.1em',
                                    borderRadius: '2px',
                                    background: 'rgba(255,255,255,0.06)',
                                    border: '1px solid rgba(255,255,255,0.12)',
                                  }}
                                  title="Move to a program"
                                >
                                  Move
                                </button>
                                <button
                                  onClick={() => setInviteModal(t)}
                                  className="active:scale-[0.97] transition-all text-white/80 text-[10px] font-bold uppercase px-2 py-2 whitespace-nowrap"
                                  style={{
                                    letterSpacing: '0.1em',
                                    borderRadius: '2px',
                                    background: 'rgba(255,255,255,0.06)',
                                    border: '1px solid rgba(255,255,255,0.12)',
                                  }}
                                  title="Share workout"
                                >
                                  Share
                                </button>
                                <button
                                  onClick={() => handleDeleteTemplate(t.id)}
                                  aria-label="Delete workout"
                                  className="ml-auto w-8 h-8 flex items-center justify-center active:bg-red-500/25 transition-colors"
                                  style={{ borderRadius: '2px', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.25)' }}
                                  title="Delete workout"
                                >
                                  <svg className="w-3.5 h-3.5 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
                                  </svg>
                                </button>
                              </div>
                            </div>
                          </div>
                        ))
                    )}
                  </div>
                )}

                {/* Shared Workouts — individual templates whose userId
                    doesn't match the current user (i.e. templates that came
                    from another user, e.g. a workout-invite that copied a
                    template into this user's account). Same row treatment
                    as the "MY WORKOUTS" section above so the two read as
                    parallel collections, just sourced from different
                    ownership buckets. Hidden when there are no shared
                    workouts in the auto-created My Workouts pseudo-program.
                    Only renders in the My Workouts surface (!isBrowse). */}
                {!isBrowse && sharedWorkoutsTemplates.length > 0 && (
                  <div className="mb-6">
                    <div className="flex items-baseline gap-2 mb-3">
                      <p
                        className="text-[11px] uppercase font-bold"
                        style={{ color: 'rgba(239,68,68,0.85)', letterSpacing: '0.3em' }}
                      >
                        // Shared
                      </p>
                      <h3 className="text-[16px] font-black text-white tracking-tight" style={{ fontFamily: 'system-ui' }}>
                        SHARED WORKOUTS
                      </h3>
                    </div>
                    {renderMonthGroups(sharedWorkoutsMonths, 'shared-workouts', (t) => (
                        <div
                          key={t.id}
                          style={{
                            animationDelay: `${(staggerIndex.get(t.id) || 0) * 60}ms`,
                            position: 'relative',
                            overflow: 'hidden',
                            borderRadius: '2px',
                            background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                            boxShadow: '0 8px 30px rgba(0,0,0,0.4), 0 2px 8px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.04)',
                          }}
                          className="fade-slide-up"
                        >
                          {/* Blue accent stripe on the left edge — visually
                              differentiates shared rows from the red-rail
                              user-created rows above. */}
                          <div
                            className="absolute left-0 top-0 bottom-0"
                            style={{ width: '2px', background: 'linear-gradient(180deg, #3b82f6, rgba(59,130,246,0.25))' }}
                            aria-hidden="true"
                          />
                          <div style={{ padding: '14px 18px 14px 22px' }}>
                            <div
                              role="button"
                              tabIndex={0}
                              onClick={() => navigate(myWorkoutEditPath(t.id))}
                              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(myWorkoutEditPath(t.id)); } }}
                              className="cursor-pointer active:opacity-80 transition-opacity"
                            >
                              <div className="text-[15px] font-black text-white tracking-tight uppercase truncate" style={{ fontFamily: 'system-ui' }}>
                                {t.name}
                              </div>
                              <div className="text-[11px] text-white/30 font-light mt-0.5">
                                {(t.exercises || []).length} {(t.exercises || []).length === 1 ? 'exercise' : 'exercises'}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 mt-3" onClick={(e) => e.stopPropagation()}>
                              <button
                                onClick={() => openAddWorkout(t)}
                                className="active:scale-[0.97] transition-all text-white text-[10px] font-bold uppercase px-3 py-2 whitespace-nowrap"
                                style={{
                                  letterSpacing: '0.15em',
                                  borderRadius: '2px',
                                  background: 'linear-gradient(135deg, rgba(59,130,246,0.9) 0%, rgba(37,99,235,0.9) 100%)',
                                  boxShadow: '0 4px 14px rgba(59,130,246,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
                                }}
                                title="Add to calendar"
                              >
                                + Calendar
                              </button>
                              <button
                                onClick={() => handleDeleteTemplate(t.id)}
                                aria-label="Remove shared workout"
                                className="ml-auto w-8 h-8 flex items-center justify-center active:bg-red-500/25 transition-colors"
                                style={{ borderRadius: '2px', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.25)' }}
                                title="Remove from my workouts"
                              >
                                <svg className="w-3.5 h-3.5 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                                  <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
                                </svg>
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                  </div>
                )}

                {/* Shared With Me — accepted programs */}
                {!isBrowse && sharedPrograms.length > 0 && (
                  <div className="mt-6 pb-4">
                    <h3 className="text-sm font-semibold text-wf-gray-400 uppercase tracking-wider mb-3">Shared With Me</h3>
                    <div className="space-y-4">
                      {sharedPrograms.map((program, idx) => {
                        const sender = acceptedSharesMap[program.id];
                        return (
                          <div key={program.id} className="fade-slide-up" style={{ animationDelay: `${idx * 60}ms` }}>
                            <div className="flex items-center gap-2 mb-2">
                              {sender?.senderPhoto ? (
                                <img src={sender.senderPhoto} alt="" className="w-6 h-6 rounded-full object-cover" />
                              ) : (
                                <div className="w-6 h-6 rounded-full bg-gradient-to-br from-blue-500 to-purple-500 flex items-center justify-center">
                                  <span className="text-white text-[10px] font-bold">{(sender?.senderName || 'U')[0].toUpperCase()}</span>
                                </div>
                              )}
                              <span className="text-xs text-wf-gray-500">From <span className="text-blue-400 font-semibold">{sender?.senderName || 'a user'}{sender?.senderUsername ? ` (@${sender.senderUsername})` : ''}</span></span>
                            </div>
                            {/* Shared-With-Me programs live under My Workouts
                                and can be begun like the user's own. */}
                            {/* Shared-With-Me programs live under My Workouts —
                                same straight-to-workout-list behavior. */}
                            <ProgramCard program={program} idx={idx} onSelect={(id) => { setSelectedProgram(id); setSelectedWeek(1); setBrowseSearch(''); }} onBegin={openBeginProgram} onDelete={handleDeleteProgram} onShare={(p) => openShareModal(p)} onNavigateFeatured={program.isFeatured ? () => navigate('/featured-session') : undefined} />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Pending shares — awaiting accept/decline */}
                {!isBrowse && pendingShares.length > 0 && (
                  <div className="mt-6 pb-4">
                    <h3 className="text-sm font-semibold text-wf-gray-400 uppercase tracking-wider mb-3">Pending</h3>
                    <div className="space-y-3">
                      {pendingShares.map((share) => (
                        <div key={share.id} className="glass-card rounded-2xl overflow-hidden fade-slide-up">
                          <div className="h-1 bg-gradient-to-r from-blue-500 to-purple-500" />
                          <div className="p-4">
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-center gap-3 min-w-0">
                                {share.senderPhoto ? (
                                  <img src={share.senderPhoto} alt="" className="w-9 h-9 rounded-full object-cover shrink-0" />
                                ) : (
                                  <div className="w-9 h-9 rounded-full bg-gradient-to-br from-blue-500 to-purple-500 flex items-center justify-center shrink-0">
                                    <span className="text-white text-sm font-bold">{(share.senderName || 'U')[0].toUpperCase()}</span>
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <h4 className="text-base font-bold text-white">{share.type === 'invite' ? share.templateName : share.programName}</h4>
                                  {share.type === 'invite' && share.message ? (
                                    <p className="text-xs text-wf-gray-400 mt-0.5 leading-relaxed">{share.message}</p>
                                  ) : (
                                    <p className="text-xs text-wf-gray-500 mt-0.5">From <span className="text-blue-400 font-semibold">{share.senderName || 'a user'}{share.senderUsername ? ` (@${share.senderUsername})` : ''}</span></p>
                                  )}
                                </div>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  onClick={() => handleAcceptShare(share.id)}
                                  className="text-white font-semibold text-xs px-3 py-2 rounded-xl active:scale-[0.97] transition-all"
                style={{ background: 'linear-gradient(135deg, rgba(255,255,255,0.15) 0%, rgba(255,255,255,0.05) 100%)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)', border: '1px solid rgba(255,255,255,0.2)', boxShadow: 'inset 0 1px 1px rgba(255,255,255,0.2), 0 4px 12px rgba(0,0,0,0.2)' }}
                                >
                                  Accept
                                </button>
                                <button
                                  onClick={() => handleDeclineShare(share.id)}
                                  className="text-wf-gray-400 font-semibold text-xs px-3 py-2 rounded-xl bg-white/5 active:bg-white/10 transition-colors"
                                >
                                  Decline
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            );
          })()}
        </div>

        {renderBeginModals()}
        {renderAddWorkoutModals()}
        {showCreateMenu && renderCreateMenu()}

        {/* Move-to-Program Modal — lists only the user's own custom
            programs (excludes the My Workouts pseudo-program itself and
            any admin-seeded library programs). Server enforces ownership
            on both sides as a defense in depth. */}
        {renameModal && (
          <div
            className="fixed inset-0 z-50 flex items-start justify-center pt-24 px-5"
            onClick={() => !renameBusy && setRenameModal(null)}
            role="dialog"
            aria-modal="true"
            aria-labelledby="workouts-rename-title"
          >
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
            <div
              ref={renameTrapRef}
              className="relative w-full max-w-sm overflow-hidden animate-drop-down"
              style={{
                background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                borderRadius: '2px',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25), transparent)' }} />
              <div className="relative p-6">
                <div className="flex items-start justify-between mb-4">
                  <div>
                    <p className="text-[11px] uppercase font-light mb-2" style={{ letterSpacing: '0.3em', color: 'rgba(239,68,68,0.8)' }}>Rename</p>
                    <h3 id="workouts-rename-title" className="text-[22px] font-black text-white tracking-tight" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>EDIT NAME</h3>
                  </div>
                  <button
                    onClick={() => setRenameModal(null)}
                    disabled={renameBusy}
                    aria-label="Close"
                    className="w-7 h-7 flex items-center justify-center active:scale-90 transition-all shrink-0 disabled:opacity-40"
                    style={{ color: 'rgba(255,255,255,0.3)' }}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
                <form onSubmit={(e) => { e.preventDefault(); handleRenameTemplate(); }}>
                  <input
                    type="text"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    autoFocus
                    maxLength={200}
                    placeholder="Workout name"
                    className="w-full text-white text-[15px] font-medium px-3.5 py-3 mb-4 focus:outline-none"
                    style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.15)', borderRadius: '2px' }}
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setRenameModal(null)}
                      disabled={renameBusy}
                      className="flex-1 text-white/80 text-[11px] font-bold uppercase py-3 active:scale-[0.98] transition-all disabled:opacity-40"
                      style={{ letterSpacing: '0.15em', borderRadius: '2px', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)' }}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={renameBusy || !renameValue.trim()}
                      className="flex-1 text-white text-[11px] font-bold uppercase py-3 active:scale-[0.98] transition-all disabled:opacity-40"
                      style={{ letterSpacing: '0.15em', borderRadius: '2px', background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)', boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)' }}
                    >
                      {renameBusy ? 'Saving…' : 'Save'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        )}

        {moveTemplateModal && (
          <div
            className="fixed inset-0 z-50 flex items-start justify-center pt-24 px-5"
            onClick={() => !moveTemplateBusy && closeMoveModal()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="workouts-move-title"
          >
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
            <div
              ref={moveTemplateTrapRef}
              className="relative w-full max-w-sm overflow-hidden animate-drop-down"
              style={{
                background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                borderRadius: '2px',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25), transparent)' }} />
              <div className="relative p-6">
                <div className="flex items-start justify-between mb-4">
                  <div>
                    <p className="text-[11px] uppercase font-light mb-2" style={{ letterSpacing: '0.3em', color: 'rgba(239,68,68,0.8)' }}>Organize</p>
                    <h3 id="workouts-move-title" className="text-[22px] font-black text-white tracking-tight" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>MOVE TO PROGRAM</h3>
                  </div>
                  <button
                    onClick={closeMoveModal}
                    disabled={moveTemplateBusy}
                    aria-label="Close"
                    className="w-7 h-7 flex items-center justify-center active:scale-90 transition-all shrink-0 disabled:opacity-40"
                    style={{ color: 'rgba(255,255,255,0.3)' }}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
                <p className="text-[12px] text-white/50 font-light leading-relaxed mb-4">
                  Move <span className="text-white font-semibold">{moveTemplateModal.name}</span> into one of your programs. It goes on the first open day after the program's last workout.
                </p>
                {(() => {
                  // Filter rules match CreateWorkout's "Add to Program"
                  // dropdown lockdown: user-owned programs only, and
                  // exclude the My Workouts pseudo-program (the source).
                  const targetPrograms = myPrograms.filter(
                    (p) => (p.name || '').toLowerCase() !== 'my workouts'
                  );
                  // "New Program": name it here, then the workout moves in.
                  const newProgramForm = moveNewProgramName != null ? (
                    <form
                      className="mt-3 flex gap-2"
                      onSubmit={(e) => { e.preventDefault(); handleMoveToNewProgram(); }}
                    >
                      <input
                        autoFocus
                        aria-label="New program name"
                        placeholder="Program name"
                        maxLength={100}
                        value={moveNewProgramName}
                        onChange={(e) => setMoveNewProgramName(e.target.value)}
                        className="flex-1 min-w-0 glass-input rounded-[2px] px-3 py-2.5 text-white text-base placeholder:text-wf-gray-500 focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={moveTemplateBusy || !moveNewProgramName.trim()}
                        className="shrink-0 text-white text-[11px] font-bold uppercase px-3 py-2.5 active:scale-[0.97] transition-all disabled:opacity-40"
                        style={{
                          letterSpacing: '0.15em',
                          borderRadius: '2px',
                          background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
                          boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
                        }}
                      >
                        {moveTemplateBusy ? 'Moving…' : 'Create & Move'}
                      </button>
                    </form>
                  ) : null;
                  if (targetPrograms.length === 0) {
                    return (
                      <div className="text-center py-4">
                        <p className="text-[12px] text-white/50 font-light leading-relaxed mb-3">
                          You don't have any other programs yet. Create one and this workout moves into it.
                        </p>
                        {newProgramForm || (
                          <button
                            onClick={() => setMoveNewProgramName('')}
                            className="active:scale-[0.97] transition-all text-white text-[11px] font-bold uppercase px-4 py-2.5"
                            style={{
                              letterSpacing: '0.2em',
                              borderRadius: '2px',
                              background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
                              boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
                            }}
                          >
                            Create a Program
                          </button>
                        )}
                      </div>
                    );
                  }
                  return (
                    <>
                      <div className="max-h-72 overflow-y-auto space-y-2">
                        {targetPrograms.map((p) => (
                          <button
                            key={p.id}
                            onClick={() => handleMoveTemplateToProgram(moveTemplateModal.id, p.id, p.name)}
                            disabled={moveTemplateBusy}
                            className="w-full text-left px-4 py-3 active:bg-white/10 transition-colors flex items-center gap-3 disabled:opacity-50"
                            style={{
                              background: 'rgba(255,255,255,0.04)',
                              border: '1px solid rgba(255,255,255,0.08)',
                              borderRadius: '2px',
                            }}
                          >
                            <div className="flex-1 min-w-0">
                              <div className="text-sm font-semibold text-white truncate">{p.name}</div>
                              <div className="text-[11px] text-wf-gray-500 truncate">
                                {p.workoutCount} {p.workoutCount === 1 ? 'workout' : 'workouts'}
                              </div>
                            </div>
                            <svg className="w-4 h-4 text-wf-gray-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                            </svg>
                          </button>
                        ))}
                      </div>
                      {newProgramForm || (
                        <button
                          onClick={() => setMoveNewProgramName('')}
                          disabled={moveTemplateBusy}
                          className="mt-3 w-full text-[11px] font-bold uppercase text-white/70 py-2.5 active:bg-white/10 transition-colors disabled:opacity-50"
                          style={{ letterSpacing: '0.15em', borderRadius: '2px', border: '1px dashed rgba(255,255,255,0.2)' }}
                        >
                          + New Program
                        </button>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>
          </div>
        )}

        {/* Share Program Modal */}
        {shareModal && (
          <div
            className="fixed inset-0 z-50 flex items-end justify-center"
            onClick={() => setShareModal(null)}
            role="dialog"
            aria-modal="true"
            aria-labelledby="workouts-share-title"
          >
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
            <div
              ref={shareTrapRef}
              className="relative w-full overflow-hidden animate-drop-down"
              style={{
                background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                borderRadius: '2px',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Red accent line */}
              <div className="h-[3px]" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25), transparent)' }} />
              {/* Ambient red spotlight */}
              <div className="absolute -top-10 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />

              <div className="relative p-6 pb-24">
                <div className="flex items-start justify-between mb-4">
                  <div>
                    <p className="text-[11px] uppercase font-light mb-2" style={{ letterSpacing: '0.3em', color: 'rgba(239,68,68,0.8)' }}>Share</p>
                    <h3 id="workouts-share-title" className="text-[22px] font-black text-white tracking-tight" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>SHARE PROGRAM</h3>
                  </div>
                  <button
                    onClick={() => setShareModal(null)}
                    aria-label="Close"
                    className="w-7 h-7 flex items-center justify-center active:scale-90 transition-all shrink-0"
                    style={{ color: 'rgba(255,255,255,0.3)' }}
                    onMouseEnter={(e) => { e.currentTarget.style.color = 'rgba(255,255,255,0.8)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.color = 'rgba(255,255,255,0.3)'; }}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
                <p className="text-[12px] text-white/50 font-light leading-relaxed mb-4">
                  Share <span className="text-white font-semibold">{shareModal.name}</span> with a friend.
                </p>
                <input
                  type="text"
                  value={shareUserSearch}
                  onChange={(e) => { setShareUserSearch(e.target.value); setShareResult(null); }}
                  placeholder="Search users..."
                  className="w-full px-4 py-3 text-sm text-white placeholder:text-white/25 focus:outline-none mb-3"
                  style={{
                    background: 'rgba(0,0,0,0.3)',
                    border: '1px solid rgba(255,255,255,0.08)',
                    borderRadius: '2px',
                  }}
                  onFocus={(e) => { e.currentTarget.style.borderColor = 'rgba(239,68,68,0.6)'; }}
                  onBlur={(e) => { e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)'; }}
                  autoFocus
                />
                {shareResult && (
                  <p className={`text-sm mb-3 ${shareResult.success ? 'text-green-400' : 'text-red-400'}`}>
                    {shareResult.message}
                  </p>
                )}
                <div className="max-h-64 overflow-y-auto space-y-1 mb-3">
                  {shareUsers
                    .map(u => (
                      <button
                        key={u.id}
                        onClick={() => { setShareInput(u.username || u.name); setShareResult(null); }}
                        className={`w-full flex items-center gap-3 px-3 py-2.5 transition-colors ${shareInput === (u.username || u.name) ? 'border' : 'hover:bg-white/5 active:bg-white/10 border border-transparent'}`}
                        style={shareInput === (u.username || u.name) ? {
                          background: 'rgba(239,68,68,0.12)',
                          borderColor: 'rgba(239,68,68,0.4)',
                          borderRadius: '2px',
                        } : { borderRadius: '2px' }}
                      >
                        {u.photo ? (
                          <img src={u.photo} alt="" className="w-9 h-9 rounded-full object-cover shrink-0" />
                        ) : (
                          <div className="w-9 h-9 rounded-full bg-gradient-to-br from-wf-red to-orange-500 flex items-center justify-center shrink-0">
                            <span className="text-white text-sm font-bold">{(u.name || 'U')[0].toUpperCase()}</span>
                          </div>
                        )}
                        <div className="text-left min-w-0">
                          <p className="text-sm font-semibold text-white truncate">{u.name}</p>
                          {u.username && <p className="text-xs text-white/50">@{u.username}</p>}
                        </div>
                        {shareInput === (u.username || u.name) && (
                          <svg className="w-5 h-5 shrink-0 ml-auto" style={{ color: '#ef4444' }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                          </svg>
                        )}
                      </button>
                    ))}
                  {shareUsers.length === 0 && (
                    <p className="text-center text-white/50 text-sm py-4">No users found</p>
                  )}
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => setShareModal(null)}
                    className="flex-1 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all border"
                    style={{
                      background: 'transparent',
                      borderColor: 'rgba(255,255,255,0.15)',
                      color: 'rgba(255,255,255,0.5)',
                      borderRadius: '2px',
                      letterSpacing: '0.2em',
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleShareProgram}
                    disabled={shareLoading || !shareInput.trim()}
                    className="flex-1 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all disabled:opacity-50"
                    style={{
                      background: 'linear-gradient(135deg, #fff 0%, #e0e0e0 100%)',
                      color: '#000',
                      borderRadius: '2px',
                      letterSpacing: '0.2em',
                      boxShadow: '0 4px 14px rgba(255,255,255,0.1)',
                    }}
                  >
                    {shareLoading ? 'Sharing...' : 'Share'}
                  </button>
                </div>
                {renderExternalShareButtons(shareModal?.name, { program: true })}
              </div>
            </div>
          </div>
        )}

        {/* Invite Workout Modal (browse library) */}
        {inviteModal && (
          <div
            className="fixed inset-0 z-50 flex flex-col"
            onClick={() => setInviteModal(null)}
            role="dialog"
            aria-modal="true"
            aria-labelledby="workouts-invite-browse-title"
          >
            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
            <div
              ref={inviteTrapRef}
              className="relative flex-1 flex flex-col mt-12 overflow-hidden animate-drop-down"
              style={{
                background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                borderRadius: '2px',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Red accent line */}
              <div className="h-[3px] shrink-0" style={{ background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.25), transparent)' }} />
              {/* Ambient red spotlight */}
              <div className="absolute top-0 -right-10 w-[250px] h-[250px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.08) 0%, transparent 60%)', filter: 'blur(40px)' }} />

              <div className="relative shrink-0 pt-5 pb-4 px-6">
                <div className="flex items-start justify-between">
                  <div>
                    <p className="text-[11px] uppercase font-light mb-2" style={{ letterSpacing: '0.3em', color: 'rgba(239,68,68,0.8)' }}>Partner Up</p>
                    <h3 id="workouts-invite-browse-title" className="text-[22px] font-black text-white tracking-tight" style={{ fontFamily: 'system-ui', lineHeight: '0.95' }}>INVITE TO WORKOUT</h3>
                  </div>
                  <button
                    onClick={() => setInviteModal(null)}
                    aria-label="Close"
                    className="w-7 h-7 flex items-center justify-center active:scale-90 transition-all shrink-0"
                    style={{ color: 'rgba(255,255,255,0.3)' }}
                    onMouseEnter={(e) => { e.currentTarget.style.color = 'rgba(255,255,255,0.8)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.color = 'rgba(255,255,255,0.3)'; }}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
              </div>
              <div className="relative flex-1 overflow-y-auto px-6 pb-24">
              <p className="text-[12px] text-white/50 font-light leading-relaxed mb-4">
                Invite someone to do <span className="text-white font-semibold">{inviteModal.name}</span> with you today.
              </p>
              <input
                type="text"
                value={shareUserSearch}
                onChange={(e) => { setShareUserSearch(e.target.value); setInviteResult(null); }}
                placeholder="Search users..."
                className="w-full px-4 py-3 text-sm text-white placeholder:text-white/25 focus:outline-none mb-3"
                style={{
                  background: 'rgba(0,0,0,0.3)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  borderRadius: '2px',
                }}
                onFocus={(e) => { e.currentTarget.style.borderColor = 'rgba(239,68,68,0.6)'; }}
                onBlur={(e) => { e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)'; }}
                autoFocus
              />
              {inviteResult && (
                <p className={`text-sm mb-3 ${inviteResult.success ? 'text-green-400' : 'text-red-400'}`}>
                  {inviteResult.message}
                </p>
              )}
              <div className="max-h-64 overflow-y-auto space-y-1 mb-3">
                {shareUsers
                  .map(u => (
                    <button
                      key={u.id}
                      onClick={() => { setInviteInput(u.username || u.name); setInviteResult(null); }}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 transition-colors ${inviteInput === (u.username || u.name) ? 'border' : 'hover:bg-white/5 active:bg-white/10 border border-transparent'}`}
                      style={inviteInput === (u.username || u.name) ? {
                        background: 'rgba(239,68,68,0.12)',
                        borderColor: 'rgba(239,68,68,0.4)',
                        borderRadius: '2px',
                      } : { borderRadius: '2px' }}
                    >
                      {u.photo ? (
                        <img src={u.photo} alt="" className="w-9 h-9 rounded-full object-cover shrink-0" />
                      ) : (
                        <div className="w-9 h-9 rounded-full bg-gradient-to-br from-wf-red to-orange-500 flex items-center justify-center shrink-0">
                          <span className="text-white text-sm font-bold">{(u.name || 'U')[0].toUpperCase()}</span>
                        </div>
                      )}
                      <div className="text-left min-w-0">
                        <p className="text-sm font-semibold text-white truncate">{u.name}</p>
                        {u.username && <p className="text-xs text-white/50">@{u.username}</p>}
                      </div>
                      {inviteInput === (u.username || u.name) && (
                        <svg className="w-5 h-5 shrink-0 ml-auto" style={{ color: '#ef4444' }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                        </svg>
                      )}
                    </button>
                  ))}
                {shareUsers.length === 0 && (
                  <p className="text-center text-white/50 text-sm py-4">No users found</p>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setInviteModal(null)}
                  className="flex-1 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all border"
                  style={{
                    background: 'transparent',
                    borderColor: 'rgba(255,255,255,0.15)',
                    color: 'rgba(255,255,255,0.5)',
                    borderRadius: '2px',
                    letterSpacing: '0.2em',
                  }}
                >
                  Cancel
                </button>
                <button
                  onClick={handleSendInvite}
                  disabled={inviteLoading || !inviteInput.trim()}
                  className="flex-1 py-3 text-[11px] font-bold uppercase active:scale-[0.97] transition-all disabled:opacity-50"
                  style={{
                    background: 'linear-gradient(135deg, #fff 0%, #e0e0e0 100%)',
                    color: '#000',
                    borderRadius: '2px',
                    letterSpacing: '0.2em',
                    boxShadow: '0 4px 14px rgba(255,255,255,0.1)',
                  }}
                >
                  {inviteLoading ? 'Sending...' : 'Send Invite'}
                </button>
              </div>
              {renderExternalShareButtons(inviteModal?.name)}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Pull-to-refresh handlers
  function handlePullStart(e) {
    if (window.scrollY === 0) {
      pullStartY.current = e.touches[0].clientY;
      pullDist.current = 0;
    } else {
      pullStartY.current = 0;
    }
  }
  function handlePullMove(e) {
    if (!pullStartY.current) return;
    const dist = e.touches[0].clientY - pullStartY.current;
    if (dist > 0) {
      pullDist.current = dist;
      setPullOffset(Math.min(dist * 0.5, 80));
    }
  }
  function handlePullEnd() {
    if (pullOffset > 50 && !refreshing) {
      setRefreshing(true);
      fetchData()
        .catch(() => {})
        .finally(() => { setRefreshing(false); setPullOffset(0); });
    } else {
      setPullOffset(0);
    }
    pullStartY.current = 0;
    pullDist.current = 0;
  }

  // Top-level view — two group cards
  return (
    <div
      onTouchStart={handlePullStart}
      onTouchMove={handlePullMove}
      onTouchEnd={handlePullEnd}
    >
      <h1 className="sr-only">RepLab Workouts</h1>
      <SharePRModal pr={prToShare} onClose={() => setPrToShare(null)} />
      {/* Featured Workouts zoom-in transition */}
      {featuredTransition && featuredCardRect && (() => {
        const r = featuredCardRect;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        // 2x size centered on card
        const growW = r.width * 2;
        const growH = r.height * 2;
        const growLeft = cx - growW / 2;
        const growTop = cy - growH / 2;

        let cardStyle;
        if (featuredTransition === 'card') {
          cardStyle = { top: r.top, left: r.left, width: r.width, height: r.height, borderRadius: '16px' };
        } else if (featuredTransition === 'grow') {
          cardStyle = { top: growTop, left: growLeft, width: growW, height: growH, borderRadius: '24px' };
        } else {
          cardStyle = { top: 0, left: 0, width: '100%', height: '100%', borderRadius: '0px' };
        }

        return (
          <div className="fixed inset-0 z-[9999]" style={{ pointerEvents: 'none' }}>
            {/* Black backdrop that fades in */}
            <div style={{
              position: 'absolute', inset: 0,
              background: '#000',
              opacity: featuredTransition === 'card' ? 0 : featuredTransition === 'grow' ? 0.5 : 1,
              transition: 'opacity 0.6s ease',
            }} />
            {/* Expanding card with video */}
            <div style={{
              position: 'absolute',
              ...cardStyle,
              transition: featuredTransition === 'card' ? 'none' : 'top 0.8s cubic-bezier(0.4, 0, 0.2, 1), left 0.8s cubic-bezier(0.4, 0, 0.2, 1), width 0.8s cubic-bezier(0.4, 0, 0.2, 1), height 0.8s cubic-bezier(0.4, 0, 0.2, 1), border-radius 0.8s ease',
              overflow: 'hidden',
            }}>
              {/* Video background — continues playing from the card */}
              <video
                className="absolute inset-0 w-full h-full object-cover"
                autoPlay loop muted playsInline
                src="https://replab-videos.onrender.com/Gym cinematic promotion video.mp4"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/40 to-black/20" />
              {/* Text overlay — fades out as it grows */}
              <div style={{
                position: 'absolute', bottom: '20px', left: '20px', zIndex: 1,
                opacity: (featuredTransition === 'card' || featuredTransition === 'grow') ? 1 : 0,
                transition: 'opacity 0.4s ease',
              }}>
                <h2 style={{ fontSize: '24px', fontWeight: 900, color: 'white' }}>Featured Workouts</h2>
                <p style={{ fontSize: '12px', color: 'rgba(255,255,255,0.6)', marginTop: '4px' }}>Guided sessions · Custom coaching</p>
              </div>
            </div>
            {/* Logo — appears after card fills screen */}
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <img
                src="/RepLabLogo2.jpg"
                alt="RepLab"
                style={{
                  width: '16rem', borderRadius: '24px',
                  opacity: featuredTransition === 'logo' ? 1 : 0,
                  transform: featuredTransition === 'logo' ? 'scale(1)' : 'scale(0.9)',
                  transition: 'opacity 0.5s ease, transform 0.5s ease',
                }}
              />
            </div>
          </div>
        );
      })()}
      {pullOffset > 0 && (
        <div className="flex justify-center py-2" style={{ height: pullOffset, transition: refreshing ? 'none' : 'height 0.2s' }}>
          <svg className={`w-5 h-5 text-wf-red ${refreshing ? 'animate-spin' : ''}`} style={{ opacity: Math.min(pullOffset / 50, 1), transform: `rotate(${pullOffset * 4}deg)` }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182" />
          </svg>
        </div>
      )}
      <StickyHeader title="WORKOUTS" titleStyle={{ fontSize: '26.4px' }}>
        <div className="flex items-center gap-2">
          <button
            onClick={() => { setShowSearch(!showSearch); setSearchQuery(''); }}
            className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center active:scale-90 transition-all shrink-0"
          >
            <svg className="w-5 h-5 text-wf-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
            </svg>
          </button>
          {/* With the share bell showing too, a 360px phone runs out of room:
              drop the "?" there (Help is still in Profile). */}
          <HelpButton from="workouts" className={pendingShares.length > 0 ? "max-[389px]:hidden" : ""} />
          <button
            data-tutorial="create-btn"
            onClick={() => { setShowCreateMenu(true); completeTutorialAction('create-menu-opened'); }}
            className="active:scale-[0.97] transition-all text-white text-[11px] font-bold uppercase px-3.5 py-2 whitespace-nowrap shrink-0"
            style={{
              letterSpacing: '0.15em',
              borderRadius: '2px',
              background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
              boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
            }}
          >
            + Create
          </button>
          {pendingShares.length > 0 && (
            <div className="relative">
              <button
                onClick={() => setShowNotifications(!showNotifications)}
                className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center active:scale-90 transition-all shrink-0"
              >
                <svg className="w-5 h-5 text-wf-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M14.857 17.082a23.848 23.848 0 005.454-1.31A8.967 8.967 0 0118 9.75v-.7V9A6 6 0 006 9v.75a8.967 8.967 0 01-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 01-5.714 0m5.714 0a3 3 0 11-5.714 0" />
                </svg>
              </button>
              <span className="absolute -top-1 -right-1 min-w-[20px] h-[20px] bg-blue-500 text-white text-[11px] font-bold rounded-full flex items-center justify-center px-1 pointer-events-none">
                {pendingShares.length}
              </span>
            </div>
          )}
        </div>
      </StickyHeader>

      {/* Notifications Dropdown */}
      {showNotifications && pendingShares.length > 0 && (
        <div className="fixed inset-0 z-50" onClick={() => setShowNotifications(false)}>
          <div className="absolute inset-0 bg-black/50" />
          <div
            className="absolute top-16 right-4 w-[calc(100%-2rem)] max-w-sm bg-wf-gray-900 border border-white/10 rounded-2xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
              <h3 className="text-sm font-bold text-white">Notifications</h3>
              <button onClick={() => setShowNotifications(false)} className="text-wf-gray-500 active:text-white transition-colors">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto">
              {pendingShares.map((share) => (
                <button
                  key={share.id}
                  onClick={() => { setShowNotifications(false); setSelectedGroup('workouts'); }}
                  className="w-full text-left px-4 py-3 flex items-center gap-3 hover:bg-white/5 active:bg-white/10 transition-colors border-b border-white/5 last:border-0"
                >
                  {share.senderPhoto ? (
                    <img src={share.senderPhoto} alt="" className="w-10 h-10 rounded-full object-cover shrink-0" />
                  ) : (
                    <div className="w-10 h-10 rounded-full bg-gradient-to-br from-blue-500 to-purple-500 flex items-center justify-center shrink-0">
                      <span className="text-white text-sm font-bold">{(share.senderName || 'U')[0].toUpperCase()}</span>
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-white">
                      {share.type === 'invite' && share.message
                        ? share.message
                        : <><span className="font-semibold text-blue-400">{share.senderName || 'A user'}{share.senderUsername ? ` (@${share.senderUsername})` : ''}</span> shared a workout with you</>
                      }
                    </p>
                    <p className="text-xs text-wf-gray-500 mt-0.5">{share.type === 'invite' ? share.templateName : share.programName}</p>
                  </div>
                  <div className="w-2 h-2 rounded-full bg-blue-500 shrink-0" />
                </button>
              ))}
            </div>
            <div className="px-4 py-3 border-t border-white/10">
              <button
                onClick={() => { setShowNotifications(false); navigate('/profile'); }}
                className="w-full text-center text-xs text-wf-gray-400 font-semibold active:text-white transition-colors"
              >
                View Profile
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Search Bar */}
      {showSearch && (
        <div className="px-4 mb-3">
          <div className="relative">
            <svg className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-wf-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
            </svg>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search programs and workouts..."
              ref={iosFocusRef}
              className="w-full glass-input rounded-xl pl-10 pr-10 py-3 text-white text-sm placeholder:text-wf-gray-500 focus:outline-none transition-all"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-wf-gray-500 active:text-white"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>

          {/* Search Results */}
          {searchQuery.trim() && (() => {
            const q = searchQuery.toLowerCase();
            const matchedPrograms = programs.filter((p) => p.name.toLowerCase().includes(q));
            const matchedTemplates = (templates || []).filter((t) => t.name.toLowerCase().includes(q));
            const hasResults = matchedPrograms.length > 0 || matchedTemplates.length > 0;

            return (
              <div className="mt-3 space-y-2">
                {!hasResults && (
                  <p className="text-wf-gray-500 text-sm text-center py-6">No results for "{searchQuery}"</p>
                )}
                {matchedPrograms.length > 0 && (
                  <>
                    <p className="text-[10px] uppercase tracking-widest text-wf-gray-500 font-semibold px-1">Programs</p>
                    {matchedPrograms.map((p) => (
                      <button
                        key={p.id}
                        onClick={() => { setShowSearch(false); setSearchQuery(''); setSelectedGroup(p.userId ? 'my' : 'browse'); setSelectedProgram(p.id); setSelectedWeek(null); }}
                        className="w-full text-left glass-card rounded-xl px-4 py-3 flex items-center justify-between active:scale-[0.98] transition-all"
                      >
                        <div>
                          <span className="text-sm font-semibold text-white">{p.name}</span>
                          {p.description && <p className="text-xs text-wf-gray-500 mt-0.5 truncate">{p.description}</p>}
                        </div>
                        <svg className="w-4 h-4 text-wf-gray-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                        </svg>
                      </button>
                    ))}
                  </>
                )}
                {matchedTemplates.length > 0 && (
                  <>
                    <p className="text-[10px] uppercase tracking-widest text-wf-gray-500 font-semibold px-1 mt-3">Workouts</p>
                    {matchedTemplates.map((t) => {
                      const program = programs.find((p) => p.id === t.programId);
                      return (
                        <button
                          key={t.id}
                          onClick={() => { setShowSearch(false); setSearchQuery(''); setSelectedGroup(program?.userId ? 'my' : 'browse'); setSelectedProgram(t.programId); setSelectedWeek(null); }}
                          className="w-full text-left glass-card rounded-xl px-4 py-3 flex items-center justify-between active:scale-[0.98] transition-all"
                        >
                          <div>
                            <span className="text-sm font-semibold text-white">{t.name}</span>
                            <p className="text-xs text-wf-gray-500 mt-0.5">{program?.name || 'Unknown program'}</p>
                          </div>
                          <svg className="w-4 h-4 text-wf-gray-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                          </svg>
                        </button>
                      );
                    })}
                  </>
                )}
              </div>
            );
          })()}
        </div>
      )}

      <div className="px-4">
        {loading ? (
          <>
            <div className="space-y-4 mt-4">
              {[...Array(3)].map((_, i) => (
                <div key={i} className="glass-card rounded-2xl p-5 animate-pulse">
                  <div className="flex items-center gap-4">
                    <div className="w-12 h-12 rounded-xl bg-white/10" />
                    <div className="flex-1 space-y-2">
                      <div className="h-5 w-2/3 rounded-lg bg-white/10" />
                      <div className="h-3 w-1/2 rounded-lg bg-white/5" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <LoadingSpinnerOverlay />
          </>
        ) : loadError ? (
          <div className="text-center py-16 fade-slide-up">
            <p className="text-red-400 mb-3">{loadError}</p>
            <button onClick={() => window.location.reload()} className="text-wf-cyan text-sm">Tap to retry</button>
          </div>
        ) : (
          /* New users (no programs yet, not enrolled in Featured) used to get
             an infinite spinner here — that left them with no way to browse
             the library, start a custom workout, or do anything. The full
             content tree below handles the empty case gracefully ("Up Next"
             shows "Nothing scheduled", Browse Library + My Workouts cards
             render with empty states inline). So we always render the full
             content for any successfully-loaded session. */
          <div className="space-y-4 pb-4">
            {/* Your Next Workout — Tactile B.3 (Claude Design handoff 2026-05-23).
                Soft elevated card on dark BG: eyebrow + accent dot signals state,
                title + program subtitle, embedded 3-up stats grid, CTA pair,
                last-session ticker. Shell flexes across start/resume/upcoming/
                completed/rest via the same precedence logic that drove the
                prior Nike-style card — only the visuals changed. */}
            <div className="fade-slide-up mx-2" style={{ animationDelay: '0ms' }}>
              {(() => {
                const info = nextWorkoutInfo;
                const loading = !info;
                const isCompleted = !!info?.completedToday;
                const isRest = info?.status === 'rest';
                const isResume = info?.status === 'resume';
                const RL_RED = '#ef4444';
                const RL_GREEN = '#22c55e';
                const accentColor = isCompleted ? RL_GREEN : RL_RED;
                const eyebrow = isCompleted ? 'Completed Today'
                  : isResume ? 'In Progress'
                  : isRest ? 'Rest Day'
                  : 'Up Next';
                const haloColor = isCompleted ? 'rgba(34,197,94,0.10)' : 'rgba(239,68,68,0.10)';
                const showStats = (streak > 0 || totalWorkouts > 0 || workoutsThisMonth > 0);
                return (
                  <div className="relative overflow-hidden" style={{
                    background: 'linear-gradient(180deg, #1a1816 0%, #100f0d 100%)',
                    border: '1px solid rgba(255,255,255,0.06)',
                    boxShadow: '0 1px 0 rgba(255,255,255,0.06) inset, 0 16px 40px rgba(0,0,0,0.5)',
                    borderRadius: '18px',
                  }}>
                    {/* Faint accent halo — sits behind everything */}
                    <div className="absolute -top-10 -right-10 w-[180px] h-[180px] pointer-events-none" style={{
                      background: `radial-gradient(circle, ${haloColor} 0%, transparent 70%)`,
                      filter: 'blur(20px)',
                    }} />

                    <div className="relative px-5 pt-5 pb-5">
                      {/* Eyebrow row: accent dot + state + optional duration meta */}
                      <div className="flex items-center justify-between mb-4 relative">
                        <span className="inline-flex items-center gap-2 text-[9.5px] font-medium uppercase" style={{
                          fontFamily: 'JetBrains Mono, ui-monospace, monospace',
                          letterSpacing: '0.28em',
                          color: accentColor,
                        }}>
                          <span style={{
                            width: 6, height: 6, borderRadius: '50%', background: accentColor,
                            boxShadow: `0 0 0 3px ${accentColor}22`,
                          }} />
                          {eyebrow}
                        </span>
                        {/* Once today's workout is done, a small "COMPLETED"
                            pill (border + text carry the red sweep via
                            .replab-badge-shimmer) sits top-right, opposite the
                            eyebrow, so the title below gets the full width. */}
                        {isCompleted && (
                          <span className="replab-badge-shimmer shrink-0 -my-[5px]">
                            <span>
                              <span className="replab-title-shimmer uppercase" style={{
                                fontFamily: 'JetBrains Mono, ui-monospace, monospace',
                                fontSize: 10, fontWeight: 600, letterSpacing: '0.24em', lineHeight: 1.2,
                              }}>
                                Completed
                              </span>
                            </span>
                          </span>
                        )}
                        {info?.dayLabel && !isCompleted && (
                          <span className="uppercase" style={{
                            fontFamily: 'JetBrains Mono, ui-monospace, monospace',
                            fontSize: 9, letterSpacing: '0.2em', color: 'rgba(255,255,255,0.35)',
                          }}>
                            {info.dayLabel}
                          </span>
                        )}
                      </div>

                      {/* Title + subtitle. Fixed min-h keeps the card from jolting
                          while nextWorkoutInfo + currentProgram resolve. */}
                      <div className="min-h-[60px]">
                        <h1 className="text-white" style={{
                          fontFamily: 'Inter, system-ui, sans-serif',
                          fontWeight: 800, fontSize: 28, lineHeight: 1.0,
                          letterSpacing: '-0.022em', margin: 0,
                        }}>
                          {/* Once today's workout is done, the title shows it
                              instead of whatever comes next (tomorrow's
                              workout / rest / nothing). The "COMPLETED" pill
                              lives in the eyebrow row above. */}
                          {isCompleted ? (
                            info.completedToday.templateName
                          ) : (
                            info?.templateName || (isRest ? 'Rest Day' : info?.status === 'none' ? 'Nothing scheduled' : 'Loading...')
                          )}
                        </h1>
                        {currentProgram && (!isRest || isCompleted) && (
                          <p className="mt-2" style={{
                            fontFamily: 'Inter, system-ui, sans-serif',
                            fontSize: 12.5, color: 'rgba(255,255,255,0.5)',
                          }}>
                            {currentProgram.name} <span style={{ color: 'rgba(255,255,255,0.25)' }}>·</span> Week {currentProgram.week}
                          </p>
                        )}
                        {isRest && !isCompleted && (
                          <p className="mt-2" style={{
                            fontFamily: 'Inter, system-ui, sans-serif',
                            fontSize: 12.5, color: 'rgba(255,255,255,0.5)',
                          }}>
                            Recovery, mobility, hydration.
                          </p>
                        )}
                      </div>

                      {/* Embedded stats — 3-up grid with hairline dividers.
                          Absorbs the prior standalone Odometer row. */}
                      {showStats && (
                        <div className="mt-4 pt-4 grid grid-cols-3" style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                          {[
                            { n: streak,            l: 'Streak' },
                            { n: totalWorkouts,     l: 'Total' },
                            { n: workoutsThisMonth, l: 'This Month' },
                          ].map((s, i, arr) => (
                            <div key={i} className="text-center" style={{
                              borderRight: i < arr.length - 1 ? '1px solid rgba(255,255,255,0.06)' : 'none',
                            }}>
                              <div className="text-white" style={{
                                fontFamily: 'Inter, system-ui, sans-serif',
                                fontWeight: 700, fontSize: 22, lineHeight: 1, letterSpacing: '-0.02em',
                              }}>{s.n}</div>
                              <div className="mt-1.5" style={{
                                fontFamily: 'Inter, system-ui, sans-serif',
                                fontSize: 10, color: 'rgba(255,255,255,0.5)',
                              }}>{s.l}</div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* CTAs — left primary action shifts with status so the
                          card actually fulfils its "open app, go to next workout"
                          promise. Order of precedence:
                            completedToday → Workout Completed (opens the completed session)
                            status start/resume/upcoming → Start/Resume/Preview that workout
                            status rest/none → Log as You Go (Start Empty Workout)
                          Disabled while `nextWorkoutInfo` is still loading so a
                          mid-revalidation tap can't fire against stale state. */}
                      {(() => {
                        let primary;
                        if (info?.completedToday) {
                          const { templateId, date } = info.completedToday;
                          primary = {
                            label: 'Workout Completed',
                            // Opens the session itself (the familiar set/rep
                            // screen), not the summary. View Summary is still
                            // a button inside the session.
                            onClick: () => navigate(`/session/${templateId}/${date}`),
                            bg: 'linear-gradient(135deg, #22c55e 0%, #16a34a 100%)',
                            color: '#fff',
                            shadow: '0 6px 18px rgba(34,197,94,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
                          };
                        } else if (info?.templateId && info.status === 'start') {
                          primary = {
                            label: 'Start Workout',
                            onClick: () => navigateToWorkout(info.templateId, info.date),
                          };
                        } else if (info?.templateId && info.status === 'resume') {
                          primary = {
                            label: 'Resume →',
                            onClick: () => navigateToWorkout(info.templateId, info.date),
                            // .btn-liquid is the app's red→white animated flowing
                            // gradient (defined in index.css). Used here to draw
                            // the eye toward the in-progress workout — the user
                            // has an open session, the card should feel "live".
                            liquid: true,
                          };
                        } else if (info?.templateId && info.status === 'upcoming') {
                          primary = {
                            label: 'Preview',
                            onClick: () => navigateToWorkout(info.templateId, info.date),
                          };
                        } else {
                          // Nothing scheduled (or a rest day) and nothing done
                          // today: primary CTA starts an empty workout they log
                          // as they go (Start Empty Workout name prompt). The
                          // right-side Browse button covers picking a program.
                          primary = {
                            label: 'Log as You Go',
                            onClick: openLogAsYouGo,
                          };
                        }
                        // Defaults match the pre-redesign primary CTA: white
                        // gradient pill with black text + soft glow. Workout
                        // Completed overrides to a green gradient (set in the
                        // info-branch above); Resume uses .btn-liquid via the
                        // primary.liquid flag and ignores these.
                        const primaryBg = primary.bg || 'linear-gradient(135deg, #fff 0%, #e0e0e0 100%)';
                        const primaryColor = primary.color || '#000';
                        const primaryShadow = primary.shadow || '0 6px 20px rgba(255,255,255,0.1)';
                        // Right-side button: when today's already done AND a real
                        // next workout is displayed, surface "Preview Next" so the
                        // post-completion CTA pair is "Review what I just did" +
                        // "See what's next" instead of the orphan-feeling Browse.
                        const showPreviewNext = info?.completedToday && info?.templateId;
                        const secondary = showPreviewNext
                          ? {
                              label: 'Preview Next',
                              onClick: () => navigateToWorkout(info.templateId, info.date),
                            }
                          : {
                              // Opens the Featured Workouts library once that
                              // flag is unlocked; the Browse library until then.
                              label: 'Browse Library',
                              onClick: () => { setSelectedGroup(featuredUnlocked ? 'featured' : 'browse'); completeTutorialAction?.('browse-library-tap'); },
                            };
                        // Buttons match the pre-redesign Your Next Workout CTA
                        // pair: full-rounded pills, 11px uppercase, 0.15em
                        // letter-spacing. White-on-black is the default; Resume
                        // gets .btn-liquid; Completed gets the green gradient.
                        return (
                          <div className="flex gap-3 mt-5">
                            <button
                              onClick={primary.onClick}
                              disabled={loading}
                              className={`flex-1 min-h-[48px] py-3.5 rounded-full text-[11px] font-bold uppercase active:scale-[0.97] transition-transform disabled:opacity-50 disabled:pointer-events-none${primary.liquid ? ' btn-liquid' : ''}`}
                              style={primary.liquid
                                ? { letterSpacing: '0.15em' }
                                : { background: primaryBg, color: primaryColor, letterSpacing: '0.15em', boxShadow: primaryShadow }}
                            >
                              {primary.label}
                            </button>
                            <button
                              onClick={secondary.onClick}
                              disabled={loading}
                              className="flex-1 min-h-[48px] py-3.5 rounded-full border border-white/15 text-white/50 text-[11px] font-medium uppercase active:bg-white/5 transition-colors disabled:opacity-50 disabled:pointer-events-none"
                              style={{ letterSpacing: '0.15em' }}
                            >
                              {secondary.label}
                            </button>
                          </div>
                        );
                      })()}

                      {/* Last-session ticker — quiet "what just happened" pinned
                          to the bottom of the card. Hidden on completed/rest to
                          keep those states tidy. */}
                      {!isCompleted && !isRest && lastWorkout && (
                        <div className="mt-4 pt-3 flex items-center gap-2.5" style={{
                          borderTop: '1px solid rgba(255,255,255,0.06)',
                        }}>
                          <span className="uppercase" style={{
                            fontFamily: 'JetBrains Mono, ui-monospace, monospace',
                            fontSize: 8.5, letterSpacing: '0.28em', color: 'rgba(255,255,255,0.35)',
                          }}>
                            Last
                          </span>
                          <span className="flex-1 min-w-0 truncate" style={{
                            fontFamily: 'Inter, system-ui, sans-serif',
                            fontSize: 11.5, color: 'rgba(255,255,255,0.65)',
                          }}>
                            {lastWorkout.name}
                          </span>
                          <span className="uppercase" style={{
                            fontFamily: 'JetBrains Mono, ui-monospace, monospace',
                            fontSize: 9, letterSpacing: '0.18em', color: 'rgba(255,255,255,0.35)',
                          }}>
                            {lastWorkout.ago}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* (Legacy Your Next Workout card — hidden for reference) */}
            <div className="fade-slide-up hidden" style={{
              animationDelay: '0ms',
              borderRadius: '24px',
              overflow: 'hidden',
              position: 'relative',
              minHeight: '220px',
              background: '#0a0a0a',
              ...CARD_BORDER_STYLE,
            }}>
              {/* Border shimmer sweep */}
              <div style={{ position: 'absolute', inset: 0, borderRadius: '24px', overflow: 'hidden', pointerEvents: 'none', zIndex: 2 }}>
                <div style={{
                  position: 'absolute', top: '-50%', left: '-50%', width: '40%', height: '200%',
                  background: 'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.06) 50%, transparent 100%)',
                  animation: 'borderShimmer 4s ease-in-out infinite',
                  animationDelay: '1.5s',
                }} />
              </div>
              {/* Mesh gradient blobs */}
              <div style={{ position: 'absolute', top: '-20%', left: '-10%', width: '60%', height: '70%', borderRadius: '50%', background: 'radial-gradient(circle, rgba(239,68,68,0.35) 0%, transparent 70%)', filter: 'blur(30px)' }} />
              <div style={{ position: 'absolute', bottom: '-20%', right: '-10%', width: '60%', height: '70%', borderRadius: '50%', background: 'radial-gradient(circle, rgba(59,130,246,0.3) 0%, transparent 70%)', filter: 'blur(30px)' }} />
              <div style={{ position: 'absolute', top: '30%', right: '20%', width: '40%', height: '50%', borderRadius: '50%', background: 'radial-gradient(circle, rgba(168,85,247,0.25) 0%, transparent 70%)', filter: 'blur(25px)' }} />
              <div style={{ position: 'relative', zIndex: 1, padding: '22px 24px 28px', display: 'flex', gap: '16px' }}>
                {/* Left side — workout info + button */}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 'clamp(16px, 4.5vw, 26px)', fontWeight: 700, color: 'white', lineHeight: 1.1, marginBottom: '8px', whiteSpace: 'nowrap', letterSpacing: '2px', textTransform: 'uppercase', textShadow: '0 0 8px rgba(255,255,255,0.05)' }}>
                    {nextWorkoutInfo?.status === 'resume' ? 'Resume Workout' : 'Your Next Workout'}
                  </div>
                  {nextWorkoutInfo?.status === 'rest' ? (
                    <div style={{ fontSize: '13px', color: 'rgba(255,255,255,0.5)', marginBottom: '20px' }}>
                      {nextWorkoutInfo.dayLabel} is a rest day
                    </div>
                  ) : nextWorkoutInfo?.status === 'none' ? (
                    <div style={{ fontSize: '13px', color: 'rgba(255,255,255,0.5)', marginBottom: '12px' }}>
                      No workouts scheduled
                    </div>
                  ) : nextWorkoutInfo?.templateName ? (
                    <div style={{ fontSize: '13px', color: 'rgba(255,255,255,0.5)', marginBottom: '20px' }}>
                      {nextWorkoutInfo.dayLabel} — {nextWorkoutInfo.templateName}
                    </div>
                  ) : (
                    <div style={{ fontSize: '13px', color: 'rgba(255,255,255,0.5)', marginBottom: '20px' }}>Loading...</div>
                  )}
                  {(nextWorkoutInfo?.templateId || nextWorkoutInfo?.status === 'none' || nextWorkoutInfo?.status === 'rest') && (
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        if (nextWorkoutInfo.templateId) {
                          navigateToWorkout(nextWorkoutInfo.templateId, nextWorkoutInfo.date);
                        } else {
                          setSelectedGroup('browse');
                        }
                      }}
                      style={{
                        background: 'linear-gradient(135deg, rgba(255,255,255,0.2) 0%, rgba(255,255,255,0.08) 50%, rgba(255,255,255,0.15) 100%)',
                        backdropFilter: 'blur(10px)',
                        border: '1px solid rgba(255,255,255,0.3)', borderRadius: '12px',
                        padding: '12px 24px', color: 'white', fontSize: '10px', fontWeight: 600,
                        cursor: 'pointer', letterSpacing: '3px', textTransform: 'uppercase',
                        boxShadow: 'inset 0 1px 1px rgba(255,255,255,0.3), inset 0 -1px 1px rgba(0,0,0,0.2), 0 4px 12px rgba(0,0,0,0.3)',
                      }}
                    >
                      {nextWorkoutInfo.templateId
                        ? (nextWorkoutInfo.status === 'resume' ? 'Resume →' : nextWorkoutInfo.status === 'upcoming' ? 'Preview →' : 'Start Now →')
                        : 'Add a Workout →'}
                    </button>
                    </div>
                  )}
                  {currentProgram && (
                    <div style={{ marginTop: '12px', fontSize: '11px', color: 'rgba(255,255,255,0.4)' }}>
                      Current Program: <span style={{ color: 'rgba(239,68,68,0.7)', fontWeight: 600 }}>{currentProgram.name}</span> — Week {currentProgram.week}
                    </div>
                  )}
                  <div style={{ width: '100%', height: '1px', background: 'rgba(255,255,255,0.06)', marginTop: '16px' }} />
                  {bodyPartPRs.length === 0 && (
                    <div style={{ marginTop: '12px', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                      <div style={{
                        display: 'inline-block',
                        animation: 'prTicker 20s linear infinite',
                        fontSize: '11px', fontWeight: 500,
                      }}>
                        {[
                          'Complete your first workout to start tracking PRs',
                          'Add a program to get started',
                          'Schedule workouts in the calendar',
                          'Tap a workout to start a session',
                        ].map((hint, i) => (
                          <span key={i}>
                            <span style={{ color: 'rgba(255,255,255,0.4)' }}>{hint}</span>
                            <span style={{ color: 'rgba(255,255,255,0.1)', margin: '0 12px' }}>|</span>
                          </span>
                        ))}
                        {[
                          'Complete your first workout to start tracking PRs',
                          'Add a program to get started',
                          'Schedule workouts in the calendar',
                          'Tap a workout to start a session',
                        ].map((hint, i) => (
                          <span key={`dup-${i}`}>
                            <span style={{ color: 'rgba(255,255,255,0.4)' }}>{hint}</span>
                            <span style={{ color: 'rgba(255,255,255,0.1)', margin: '0 12px' }}>|</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {bodyPartPRs.length > 0 && (() => {
                    const prContent = bodyPartPRs.map((pr, i) => (
                      <span key={pr.muscle_group}>
                        <span style={{ color: 'rgba(239,68,68,0.6)', letterSpacing: '2px', textTransform: 'uppercase', fontSize: '8px', fontWeight: 600 }}>{pr.muscle_group} PR</span>
                        <span style={{ color: 'rgba(255,255,255,0.2)', margin: '0 6px' }}>-</span>
                        <span style={{ color: 'rgba(255,255,255,0.6)' }}>{pr.exercise_name}</span>
                        <span style={{ color: 'rgba(255,255,255,0.2)', margin: '0 6px' }}>-</span>
                        <span style={{ color: 'rgba(255,255,255,0.3)' }}>{Number(pr.best_weight) > 0 ? `${Number(pr.best_weight)} LBS` : 'BW'} × {pr.best_reps} REPS</span>
                        <span style={{ color: 'rgba(255,255,255,0.1)', margin: '0 12px' }}>|</span>
                      </span>
                    ));
                    return (
                      <div style={{ marginTop: '12px', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                        <div style={{
                          display: 'inline-block',
                          animation: `prTicker ${Math.max(18.4, bodyPartPRs.length * 6.44)}s linear infinite`,
                          fontSize: '11px', fontWeight: 500,
                        }}>
                          {prContent}{prContent}
                        </div>
                      </div>
                    );
                  })()}
                  {lastWorkout && (
                    <div style={{ marginTop: '6px', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                      <div style={{
                        display: 'inline-block',
                        animation: 'prTicker 16s linear infinite',
                        fontSize: '11px', fontWeight: 500,
                      }}>
                        <span style={{ color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', fontSize: '8px', fontWeight: 600, marginRight: '8px' }}>Last Session</span>
                        <span style={{ color: 'rgba(255,255,255,0.6)' }}>{lastWorkout.name}</span>
                        <span style={{ color: 'rgba(255,255,255,0.2)', margin: '0 6px' }}>·</span>
                        <span style={{ color: 'rgba(255,255,255,0.3)', marginRight: '40px' }}>{lastWorkout.ago}</span>
                        <span style={{ color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', fontSize: '8px', fontWeight: 600, marginRight: '8px' }}>Last Session</span>
                        <span style={{ color: 'rgba(255,255,255,0.6)' }}>{lastWorkout.name}</span>
                        <span style={{ color: 'rgba(255,255,255,0.2)', margin: '0 6px' }}>·</span>
                        <span style={{ color: 'rgba(255,255,255,0.3)' }}>{lastWorkout.ago}</span>
                      </div>
                    </div>
                  )}
                </div>
                {/* Right side — mini stats */}
                {(streak > 0 || totalWorkouts > 0 || workoutsThisMonth > 0) && (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', borderLeft: '1px solid rgba(255,255,255,0.06)', paddingLeft: '16px' }}>
                    {streak > 0 && (
                      <StatNumber to={streak} duration={800} delay={200} pulse color="rgba(249,115,22,0.6)" label="Streak" />
                    )}
                    {streak > 0 && totalWorkouts > 0 && (
                      <div style={{ width: '100%', height: '1px', background: 'rgba(255,255,255,0.06)' }} />
                    )}
                    {totalWorkouts > 0 && (
                      <StatNumber to={totalWorkouts} duration={1000} delay={500} color="rgba(239,68,68,0.6)" label="Workouts" topLabel="Total" />
                    )}
                    {totalWorkouts > 0 && workoutsThisMonth > 0 && (
                      <div style={{ width: '100%', height: '1px', background: 'rgba(255,255,255,0.06)' }} />
                    )}
                    {workoutsThisMonth > 0 && (
                      <StatNumber to={workoutsThisMonth} duration={1200} delay={800} color="rgba(34,197,94,0.6)" label="This Mo" topLabel="Workouts" />
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Featured Workouts card — gated as "Coming Soon" pre-launch.
                Shown only to preview accounts (see utils/featureFlags.js).
                Apple's App Review demo account isn't one, so
                the reviewer sees a clean "COMING SOON"-tagged card with no
                interaction — keeps the review story consistent. */}
            {/* Pre-launch this card is locked, so the autoplaying CDN
                background video used to play with no way to dismiss it —
                read like a debug build to reviewers and wasted bandwidth
                on every Workouts visit. Replaced with the same dark
                gradient + "COMING SOON" treatment as Challenges and
                Trainers so the three gated tiles read as a consistent
                pre-launch set. The unlock path (featuredUnlocked === true)
                is preserved; when launched, the autoplay video can come
                back behind this gradient if desired. */}
            {/* Hidden everywhere for now (2026-09-24), including dev builds
                where feature flags auto-unlock. Flip SHOW_FEATURED_CARD to
                restore the flag-gated behavior. */}
            {SHOW_FEATURED_CARD && featuredUnlocked && (
            <div
              ref={featuredCardRef}
              onClick={() => {
                const rect = featuredCardRef.current?.getBoundingClientRect();
                if (rect) setFeaturedCardRect(rect);
                setFeaturedTransition('card');
                // Phase 1: grow to 2x size
                requestAnimationFrame(() => setTimeout(() => setFeaturedTransition('grow'), 50));
                // Phase 2: expand to full screen
                setTimeout(() => setFeaturedTransition('full'), 900);
                // Phase 3: show logo
                setTimeout(() => setFeaturedTransition('logo'), 1600);
                // Phase 4: fade out
                setTimeout(() => setFeaturedTransition('fade'), 3100);
                // Done
                setTimeout(() => { setFeaturedTransition(null); setFeaturedCardRect(null); setSelectedGroup('featured'); }, 3600);
              }}
              className="transition-transform fade-slide-up cursor-pointer active:scale-[0.98]"
              style={{
                position: 'relative',
                overflow: 'hidden',
                borderRadius: '2px',
                background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
                animationDelay: '0ms',
              }}
            >
              {/* Cinematic background video — only renders when FF_FEATURED is
                  unlocked. Sits at z-index 0 with a darkening overlay on top
                  so the COMING SOON / FEATURED WORKOUTS headlines stay legible
                  against any frame of the loop. muted + playsInline are
                  required for iOS autoplay to start without a user gesture.
                  preload="metadata" keeps locked-user bandwidth at zero
                  (this branch can't be reached when locked anyway, but it
                  also means slow networks load just the first frame quickly). */}
              {featuredUnlocked && (
                <>
                  <video
                    autoPlay
                    muted
                    loop
                    playsInline
                    preload="metadata"
                    src="https://replab-videos.onrender.com/Gym%20cinematic%20promotion%20video.mp4"
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      inset: 0,
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      zIndex: 0,
                      pointerEvents: 'none',
                    }}
                  />
                  <div style={{
                    position: 'absolute',
                    inset: 0,
                    background: 'linear-gradient(160deg, rgba(0,0,0,0.55) 0%, rgba(0,0,0,0.78) 100%)',
                    zIndex: 0,
                    pointerEvents: 'none',
                  }} />
                </>
              )}
              {/* Red accent bar — matches Featured's red brand tone */}
              <div style={{ height: '3px', background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.5), transparent)', position: 'relative', zIndex: 1 }} />
              {/* Ambient red spotlight (mirrors Challenges/Trainers spotlight) */}
              <div style={{
                position: 'absolute',
                top: '-30%', right: '-20%',
                width: '70%', height: '160%',
                background: 'radial-gradient(circle, rgba(239,68,68,0.10) 0%, transparent 60%)',
                filter: 'blur(40px)',
                pointerEvents: 'none',
                zIndex: 1,
              }} />
              <div style={{ position: 'relative', padding: '24px', zIndex: 1 }}>
                <h3
                  className="text-[28px] font-black text-white leading-[0.9] tracking-tight"
                  style={{ fontFamily: 'system-ui', textShadow: '0 2px 20px rgba(0,0,0,0.5)' }}
                >
                  FEATURED WORKOUTS
                </h3>
                <p className="text-[11px] text-white/40 font-light mt-3 max-w-[280px] leading-relaxed">
                  RepLab signature programs &mdash; guided sessions with video demos.
                </p>
                {featuredUnlocked && (
                  <div className="flex items-center gap-1.5 mt-4">
                    <span className="text-[10px] text-white/40 uppercase font-medium" style={{ letterSpacing: '0.2em' }}>Explore</span>
                    <svg className="w-3 h-3 text-white/40" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                    </svg>
                  </div>
                )}
              </div>
            </div>
            )}

            {/* Browse Workout Library card — Tactile rounded treatment to
                match the new Up Next card. Quieter eyebrow, no hard red bar,
                soft accent halo. Behavior + handlers unchanged. */}
            <div
              data-tutorial="browse-library"
              onClick={() => { setSelectedGroup('browse'); completeTutorialAction('browse-library-tap'); }}
              className="w-full text-left active:scale-[0.98] transition-transform fade-slide-up cursor-pointer mx-2"
              style={{
                animationDelay: '0ms',
                background: 'linear-gradient(180deg, #1a1816 0%, #100f0d 100%)',
                border: '1px solid rgba(255,255,255,0.06)',
                borderRadius: '18px',
                position: 'relative',
                overflow: 'hidden',
                boxShadow: '0 1px 0 rgba(255,255,255,0.06) inset, 0 12px 28px rgba(0,0,0,0.4)',
              }}
            >
              {/* Ambient red halo */}
              <div className="absolute -top-10 -right-10 w-[180px] h-[180px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.10) 0%, transparent 70%)', filter: 'blur(20px)' }} />

              {/* Eyebrow row */}
              <div className="relative px-5 pt-5 pb-3">
                <p className="uppercase" style={{
                  fontFamily: 'JetBrains Mono, ui-monospace, monospace',
                  fontSize: 9.5, letterSpacing: '0.28em', color: 'rgba(255,255,255,0.45)',
                }}>
                  Browse Library
                </p>
              </div>

              <div className="relative px-5 pb-5 flex items-end justify-between gap-5">
                <div>
                  <div className="text-white" style={{
                    fontFamily: 'Inter, system-ui, sans-serif',
                    fontWeight: 800, fontSize: 40, lineHeight: 0.9, letterSpacing: '-0.025em',
                  }}>
                    {browsePrograms.length}
                  </div>
                  <div className="mt-1.5 uppercase" style={{
                    fontFamily: 'Inter, system-ui, sans-serif',
                    fontSize: 10.5, color: 'rgba(255,255,255,0.5)', letterSpacing: '0.2em',
                  }}>
                    Programs
                  </div>
                </div>
                {/* Vertical stack on the right side, top-to-bottom, driven
                    by the programType values that actually exist in
                    browsePrograms (browseAvailableTypes). Display strings
                    are mapped here; 'other' is skipped. TYPE_ORDER fixes
                    the visual sequence so the stack is stable across DB
                    additions/removals. */}
                {(() => {
                  const TYPE_DISPLAY = {
                    hypertrophy: 'Hypertrophy',
                    strength: 'Strength',
                    hybrid: 'Hybrid',
                    conditioning: 'Conditioning',
                    strength_conditioning: 'Shred',
                    hypertrophy_strength: 'Hyp & Str',
                    glute_focused: 'Glute-Focused',
                  };
                  const TYPE_ORDER = [
                    'hypertrophy', 'strength', 'hybrid', 'conditioning',
                    'strength_conditioning', 'hypertrophy_strength',
                    'glute_focused',
                  ];
                  const visible = TYPE_ORDER.filter((t) => browseAvailableTypes.has(t));
                  if (visible.length === 0) return null;
                  return (
                    <div className="flex flex-col gap-1 items-end">
                      {visible.map((type) => {
                        const label = TYPE_DISPLAY[type] || type;
                        return (
                          <span
                            key={type}
                            className="text-[10px] font-bold uppercase"
                            style={{
                              color: 'rgba(239,68,68,0.75)',
                              letterSpacing: '0.25em',
                              textAlign: 'right',
                            }}
                          >
                            {label}
                          </span>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
            </div>

            {/* ----- Original My Workouts card (Organic Blob style) — kept so you can swap back ----- */}
            {/*
            <div
              data-tutorial="my-workouts"
              onClick={() => setSelectedGroup('my')}
              className="w-full text-left active:scale-[0.98] transition-transform fade-slide-up cursor-pointer"
              style={{
                animationDelay: '0ms',
                background: 'linear-gradient(135deg, #0a0a0a 0%, #1a0808 50%, #0a0606 100%)',
                borderRadius: '24px',
                padding: '28px 24px',
                position: 'relative',
                overflow: 'hidden',
                ...CARD_BORDER_STYLE,
              }}
            >
              <div style={{ position: 'absolute', top: '50%', left: '70%', width: '160px', height: '160px',
                transform: `translate(-50%, -50%) scale(${0.8 + Math.sin((streakPhase + 25) * 0.063) * 0.2})`,
                borderRadius: `${45 + Math.sin((streakPhase + 25) * 0.04) * 15}% ${55 - Math.sin((streakPhase + 25) * 0.04) * 15}% ${50 + Math.cos((streakPhase + 25) * 0.05) * 10}% ${50 - Math.cos((streakPhase + 25) * 0.05) * 10}%`,
                background: 'radial-gradient(circle, rgba(239,68,68,0.4) 0%, rgba(239,68,68,0.2) 50%, transparent 70%)',
                filter: 'blur(20px)', transition: 'all 0.08s linear' }} />
              <div style={{ position: 'relative', zIndex: 1 }}>
                <div style={{ fontSize: '15px', fontWeight: 700, color: 'white', letterSpacing: '2px', textTransform: 'uppercase', paddingBottom: '16px', borderBottom: '1px solid rgba(255,255,255,0.06)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  My Workouts
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginTop: '16px' }}>
                  <div>
                    <div style={{ fontSize: '40px', fontWeight: 200, color: 'white', letterSpacing: '-2px', lineHeight: 1, fontFamily: 'system-ui' }}>{myPrograms.length}</div>
                    <div style={{ fontSize: '10px', color: 'rgba(255,255,255,0.3)', marginTop: '4px', letterSpacing: '3px', textTransform: 'uppercase', fontWeight: 600 }}>{myPrograms.length === 1 ? 'Program' : 'Programs'}</div>
                  </div>
                  <div style={{ flex: 1, marginLeft: '16px', textAlign: 'right' }}>
                    <span style={{ fontSize: '10px', fontWeight: 600, color: 'rgba(239,68,68,0.6)', letterSpacing: '3px', textTransform: 'uppercase' }}>Your Custom Workouts</span>
                  </div>
                </div>
              </div>
            </div>
            */}

            {/* My Workouts card — Tactile rounded treatment (matches Browse) */}
            <div
              data-tutorial="my-workouts"
              onClick={() => setSelectedGroup('my')}
              className="w-full text-left active:scale-[0.98] transition-transform fade-slide-up cursor-pointer mx-2"
              style={{
                animationDelay: '0ms',
                background: 'linear-gradient(180deg, #1a1816 0%, #100f0d 100%)',
                border: '1px solid rgba(255,255,255,0.06)',
                borderRadius: '18px',
                position: 'relative',
                overflow: 'hidden',
                boxShadow: '0 1px 0 rgba(255,255,255,0.06) inset, 0 12px 28px rgba(0,0,0,0.4)',
              }}
            >
              {/* Ambient red halo */}
              <div className="absolute -top-10 -right-10 w-[180px] h-[180px] pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(239,68,68,0.10) 0%, transparent 70%)', filter: 'blur(20px)' }} />

              {/* Eyebrow row */}
              <div className="relative px-5 pt-5 pb-3 flex items-center gap-2">
                <p className="uppercase" style={{
                  fontFamily: 'JetBrains Mono, ui-monospace, monospace',
                  fontSize: 9.5, letterSpacing: '0.28em', color: 'rgba(255,255,255,0.45)',
                }}>
                  My Workouts
                </p>
                {pendingShares.length > 0 && (
                  <span className="text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full" style={{ background: '#ef4444' }}>{pendingShares.length}</span>
                )}
              </div>

              <div className="relative px-5 pb-5 flex items-end justify-between gap-5">
                <div>
                  <div className="text-white" style={{
                    fontFamily: 'Inter, system-ui, sans-serif',
                    fontWeight: 800, fontSize: 40, lineHeight: 0.9, letterSpacing: '-0.025em',
                  }}>
                    {myPrograms.length}
                  </div>
                  <div className="mt-1.5 uppercase" style={{
                    fontFamily: 'Inter, system-ui, sans-serif',
                    fontSize: 10.5, color: 'rgba(255,255,255,0.5)', letterSpacing: '0.2em',
                  }}>
                    {myPrograms.length === 1 ? 'Program' : 'Programs'}
                  </div>
                </div>
                <div className="flex-1 flex flex-col items-end gap-3">
                  {myPrograms.length === 0 && (
                    <div className="text-[11px] text-white/45" style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
                      Create your first workout
                    </div>
                  )}
                  <button
                    onClick={(e) => { e.stopPropagation(); setShowCreateMenu(true); }}
                    className="active:scale-[0.97] transition-all text-white text-[11px] font-bold uppercase px-3.5 py-2 whitespace-nowrap shrink-0"
                    style={{
                      letterSpacing: '0.15em',
                      borderRadius: '2px',
                      background: 'linear-gradient(135deg, rgba(239,68,68,0.9) 0%, rgba(220,38,38,0.9) 100%)',
                      boxShadow: '0 4px 14px rgba(239,68,68,0.35), inset 0 1px 0 rgba(255,255,255,0.15)',
                    }}
                  >
                    + Create Workout
                  </button>
                </div>
              </div>
            </div>

            {/* Personal Records — sticky-header list (cards test #38 pattern) */}
            {allPRsByMuscle.length > 0 && (() => {
              // Group rows: muscle → exercise → [{ weight, reps, volume, ... }]
              // Sort lifts within each exercise by the active metric (desc).
              const byVolume = prSortMode === 'volume';
              const sortKey = (lift) => (byVolume ? lift.volume : lift.weight);
              const grouped = {};
              for (const row of allPRsByMuscle) {
                const muscle = row.muscle_group || 'Other';
                const exercise = row.exercise_name;
                const weight = Number(row.best_weight);
                const reps = Number(row.best_reps) || 0;
                if (!grouped[muscle]) grouped[muscle] = {};
                if (!grouped[muscle][exercise]) grouped[muscle][exercise] = [];
                grouped[muscle][exercise].push({
                  weight,
                  reps,
                  volume: weight * reps,
                  achievedAt: row.achieved_at,
                });
              }
              // Re-sort each exercise's lifts by the active metric.
              for (const muscle of Object.keys(grouped)) {
                for (const ex of Object.keys(grouped[muscle])) {
                  grouped[muscle][ex].sort((a, b) => sortKey(b) - sortKey(a));
                }
              }
              const preferredOrder = ['Chest', 'Back', 'Shoulders', 'Quads', 'Hamstrings', 'Glutes', 'Biceps', 'Triceps', 'Core', 'Calves', 'Forearms'];
              const muscles = Object.keys(grouped).sort((a, b) => {
                const ai = preferredOrder.findIndex((m) => m.toLowerCase() === a.toLowerCase());
                const bi = preferredOrder.findIndex((m) => m.toLowerCase() === b.toLowerCase());
                if (ai === -1 && bi === -1) return a.localeCompare(b);
                if (ai === -1) return 1;
                if (bi === -1) return -1;
                return ai - bi;
              });
              const toggleBtnBase = {
                flex: 1, padding: '6px 0', borderRadius: '100px',
                fontSize: '10px', fontWeight: 700, letterSpacing: '0.2em',
                textTransform: 'uppercase', cursor: 'pointer',
                border: 'none', transition: 'all 0.18s ease',
              };
              return (
                <div className="fade-slide-up" style={{
                  borderRadius: '20px', overflow: 'hidden',
                  background: '#111', border: '1px solid rgba(255,255,255,0.06)',
                  maxHeight: '400px', overflowY: 'auto',
                }}>
                  <div style={{
                    // top: -1px overshoots the scroll port by 1px so content
                    // that's about to slide under the sticky doesn't peek
                    // through a sub-pixel gap above it. Padding bumped by 1px
                    // so the visible inner spacing stays the same.
                    padding: '17px 20px 10px',
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    gap: '12px',
                    position: 'sticky', top: '-1px', zIndex: 2, background: '#111',
                    borderBottom: '1px solid rgba(255,255,255,0.04)',
                  }}>
                    <p style={{
                      fontSize: '9px', color: 'rgba(255,255,255,0.3)',
                      letterSpacing: '3px', textTransform: 'uppercase', fontWeight: 600,
                      margin: 0,
                    }}>
                      Personal Records by:
                    </p>
                    {/* Weight / Volume toggle */}
                    <div style={{
                      display: 'flex',
                      background: 'rgba(255,255,255,0.04)',
                      border: '1px solid rgba(255,255,255,0.06)',
                      borderRadius: '100px',
                      padding: '2px',
                      gap: '2px',
                      minWidth: '150px',
                    }}>
                      <button
                        onClick={() => setPrSortMode('weight')}
                        style={{
                          ...toggleBtnBase,
                          background: !byVolume ? 'rgba(239,68,68,0.9)' : 'transparent',
                          color: !byVolume ? 'white' : 'rgba(255,255,255,0.45)',
                          boxShadow: !byVolume ? '0 2px 8px rgba(239,68,68,0.3)' : 'none',
                        }}
                      >
                        Weight
                      </button>
                      <button
                        onClick={() => setPrSortMode('volume')}
                        style={{
                          ...toggleBtnBase,
                          background: byVolume ? 'rgba(239,68,68,0.9)' : 'transparent',
                          color: byVolume ? 'white' : 'rgba(255,255,255,0.45)',
                          boxShadow: byVolume ? '0 2px 8px rgba(239,68,68,0.3)' : 'none',
                        }}
                      >
                        Volume
                      </button>
                    </div>
                  </div>
                  {muscles.map((muscle) => {
                    const exercises = Object.keys(grouped[muscle]).sort((a, b) => {
                      // Rank exercises within a muscle by top lift of the active metric.
                      const aTop = grouped[muscle][a][0] ? sortKey(grouped[muscle][a][0]) : 0;
                      const bTop = grouped[muscle][b][0] ? sortKey(grouped[muscle][b][0]) : 0;
                      return bTop - aTop;
                    });
                    return (
                      <div key={muscle}>
                        <div style={{
                          position: 'sticky', top: '54px', zIndex: 1,
                          background: '#1a1a1a',
                          padding: '8px 20px',
                          fontSize: '11px', fontWeight: 700,
                          color: 'rgba(239,68,68,0.7)',
                          letterSpacing: '1px', textTransform: 'uppercase',
                          borderBottom: '1px solid rgba(255,255,255,0.04)',
                        }}>
                          {muscle}
                        </div>
                        {exercises.map((exercise) => {
                          const key = `${muscle}::${exercise}`;
                          const isOpen = expandedPR === key;
                          const lifts = grouped[muscle][exercise];
                          const topLift = lifts[0];
                          return (
                            <div key={exercise}>
                              <div
                                onClick={() => setExpandedPR(isOpen ? null : key)}
                                style={{
                                  padding: '14px 20px',
                                  borderBottom: '1px solid rgba(255,255,255,0.04)',
                                  display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                                  cursor: 'pointer',
                                }}
                                className="active:bg-white/5 transition-colors"
                              >
                                <div>
                                  <div style={{ fontSize: '14px', color: 'white', fontWeight: 500 }}>{exercise}</div>
                                  <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.4)', marginTop: '2px', fontVariantNumeric: 'tabular-nums' }}>
                                    Top: {topLift.weight > 0 ? `${topLift.weight} lbs` : 'BW'} × {topLift.reps}
                                    {byVolume && (
                                      <span style={{ color: 'rgba(239,68,68,0.7)', marginLeft: '8px', fontWeight: 700 }}>
                                        = {topLift.volume.toLocaleString()} vol
                                      </span>
                                    )}
                                    {lifts.length > 1 && <span style={{ color: 'rgba(255,255,255,0.25)', marginLeft: '8px' }}>· {lifts.length} PRs</span>}
                                  </div>
                                </div>
                                <svg style={{
                                  width: '16px', height: '16px',
                                  color: 'rgba(255,255,255,0.3)',
                                  transform: isOpen ? 'rotate(90deg)' : 'none',
                                  transition: 'transform 0.18s ease',
                                }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                                  <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                                </svg>
                              </div>
                              {isOpen && (
                                <div style={{ background: 'rgba(0,0,0,0.25)', padding: '4px 0' }}>
                                  {lifts.map((lift, i) => (
                                    <div key={i} style={{
                                      padding: '10px 20px 10px 36px',
                                      display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                                      borderBottom: i < lifts.length - 1 ? '1px solid rgba(255,255,255,0.03)' : 'none',
                                    }}>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                        <span style={{
                                          fontSize: '10px', fontWeight: 800,
                                          color: i === 0 ? 'rgba(239,68,68,0.8)' : 'rgba(255,255,255,0.2)',
                                          letterSpacing: '1px',
                                          width: '20px', textAlign: 'center',
                                        }}>
                                          {String(i + 1).padStart(2, '0')}
                                        </span>
                                        <span style={{ fontSize: '13px', color: 'rgba(255,255,255,0.85)', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                                          {lift.weight > 0 ? `${lift.weight} lbs` : 'BW'} × {lift.reps}
                                          {byVolume && (
                                            <span style={{ color: 'rgba(239,68,68,0.7)', marginLeft: '8px', fontWeight: 700 }}>
                                              = {lift.volume.toLocaleString()}
                                            </span>
                                          )}
                                        </span>
                                      </div>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                        {lift.achievedAt && (
                                          <span style={{ fontSize: '10px', color: 'rgba(255,255,255,0.3)', letterSpacing: '1px', textTransform: 'uppercase' }}>
                                            {new Date(lift.achievedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit' })}
                                          </span>
                                        )}
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setPrToShare({
                                              muscle,
                                              exercise,
                                              weight: lift.weight,
                                              reps: lift.reps,
                                              achievedAt: lift.achievedAt,
                                            });
                                          }}
                                          title="Share PR"
                                          aria-label="Share PR"
                                          style={{
                                            width: '28px', height: '28px',
                                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                                            borderRadius: '6px',
                                            background: 'rgba(239,68,68,0.12)',
                                            border: '1px solid rgba(239,68,68,0.3)',
                                            color: '#ef4444',
                                            cursor: 'pointer',
                                          }}
                                        >
                                          <svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M7.217 10.907a2.25 2.25 0 100 2.186m0-2.186c.18.324.283.696.283 1.093s-.103.77-.283 1.093m0-2.186l9.566-5.314m-9.566 7.5l9.566 5.314m0 0a2.25 2.25 0 103.935 2.186 2.25 2.25 0 00-3.935-2.186zm0-12.814a2.25 2.25 0 103.933-2.185 2.25 2.25 0 00-3.933 2.185z" />
                                          </svg>
                                        </button>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              );
            })()}

            {/* Personal Records ticker moved to Profile page (between Member Info and Alpha banner). */}

            {/* ----- Original Tutorial card (glass style) — kept so you can swap back ----- */}
            {/*
            <div
              onClick={() => startTutorial(null)}
              className="w-full text-left glass-card rounded-2xl overflow-hidden fade-slide-up cursor-pointer active:scale-[0.98] transition-transform"
              style={{ animationDelay: '240ms' }}
            >
              <div className="h-1.5 bg-gradient-to-r from-wf-cyan to-wf-blue" />
              <div className="p-5">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-wf-cyan/10 flex items-center justify-center shrink-0">
                    <svg className="w-5 h-5 text-wf-cyan" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M15.042 21.672L13.684 16.6m0 0l-2.51 2.225.569-9.47 5.227 7.917-3.286-.672zM12 2.25V4.5m5.834.166l-1.591 1.591M20.25 10.5H18M7.757 14.743l-1.59 1.59M6 10.5H3.75m4.007-4.243l-1.59-1.59" />
                    </svg>
                  </div>
                  <div className="flex-1">
                    <h3 className="text-base font-bold text-white">Tutorial</h3>
                    <p className="text-xs text-wf-gray-400 mt-1">Step-by-step walkthrough to pick your first program, schedule workouts, and track your progress.</p>
                  </div>
                  <svg className="w-4 h-4 text-wf-gray-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                  </svg>
                </div>
              </div>
            </div>
            */}

            {/* Week at a Glance — horizontal carousel mirroring the
                Calendar weekly view (one card per day Sun→Sat). Visual
                is a 1:1 port of the Nike test homepage "THIS WEEK"
                carousel. Cards are non-interactive for now while the
                styling is being dialed in. */}
            <WeekAtAGlanceCarousel templates={templates} />

            {/* Tutorial card — Nike style */}
            <div
              onClick={() => startTutorial(null)}
              className="cursor-pointer active:scale-[0.98] transition-transform fade-slide-up"
              style={{
                position: 'relative',
                overflow: 'hidden',
                borderRadius: '2px',
                background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
                animationDelay: '240ms',
              }}
            >
              {/* Cyan accent bar */}
              <div style={{ height: '3px', background: 'linear-gradient(90deg, #06b6d4, rgba(6,182,212,0.5), transparent)' }} />

              {/* Cyan glow spotlight */}
              <div style={{
                position: 'absolute',
                top: '-30%', right: '-20%',
                width: '70%', height: '160%',
                background: 'radial-gradient(circle, rgba(6,182,212,0.10) 0%, transparent 60%)',
                filter: 'blur(40px)',
                pointerEvents: 'none',
              }} />

              <div style={{ position: 'relative', padding: '24px' }}>
                <p className="text-[10px] uppercase font-light mb-2" style={{ color: 'rgba(6,182,212,0.7)', letterSpacing: '0.3em' }}>
                  Get Started
                </p>
                <h3
                  className="text-[28px] font-black text-white leading-[0.9] tracking-tight"
                  style={{ fontFamily: 'system-ui', textShadow: '0 2px 20px rgba(0,0,0,0.5)' }}
                >
                  TUTORIAL
                </h3>
                <p className="text-[11px] text-white/40 font-light mt-3 max-w-[300px] leading-relaxed">
                  Step-by-step walkthrough to pick your first program, schedule workouts, and track your progress.
                </p>
                <div className="flex items-center gap-1.5 mt-4">
                  <span className="text-[10px] text-white/40 uppercase font-medium" style={{ letterSpacing: '0.2em' }}>Begin</span>
                  <svg className="w-3 h-3 text-white/40" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                  </svg>
                </div>
              </div>
            </div>

            {/* ----- Original Challenges card (glass style) — kept so you can swap back ----- */}
            {/*
            <div
              onClick={() => setSelectedGroup('challenges')}
              className="w-full text-left glass-card rounded-2xl overflow-hidden fade-slide-up cursor-pointer active:scale-[0.98] transition-transform"
              style={{ animationDelay: '0ms' }}
            >
              <div className="h-1.5 bg-wf-orange" />
              <div className="p-5">
                <div className="flex items-center gap-2">
                  <h2 className="text-xl font-black text-white tracking-tight">Challenges</h2>
                  <span className="px-2 py-0.5 rounded-full bg-orange-500/15 border border-orange-500/30 text-[10px] font-bold text-orange-400 uppercase tracking-wider">
                    Coming Soon
                  </span>
                </div>
                <p className="text-wf-gray-400 text-sm mt-1">Compete, push your limits, and earn rewards</p>
              </div>
            </div>
            */}

            {/* Challenges card — only rendered when FF_CHALLENGES is unlocked.
                Hidden from the homepage entirely for v1 launch (no Coming Soon
                placeholder — the card simply doesn't appear). Preview accounts
                only — see utils/featureFlags.js. */}
            {challengesUnlocked && (
            <div
              onClick={() => setSelectedGroup('challenges')}
              className="transition-transform fade-slide-up cursor-pointer active:scale-[0.98]"
              style={{
                position: 'relative',
                overflow: 'hidden',
                borderRadius: '2px',
                background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
                animationDelay: '0ms',
              }}
            >
              {/* Orange accent bar */}
              <div style={{ height: '3px', background: 'linear-gradient(90deg, #f97316, rgba(249,115,22,0.5), transparent)' }} />

              {/* Warm glow spotlight */}
              <div style={{
                position: 'absolute',
                top: '-30%', right: '-20%',
                width: '70%', height: '160%',
                background: 'radial-gradient(circle, rgba(249,115,22,0.10) 0%, transparent 60%)',
                filter: 'blur(40px)',
                pointerEvents: 'none',
              }} />

              <div style={{ position: 'relative', padding: '24px' }}>
                <p className="text-[10px] uppercase font-light mb-2" style={{ color: 'rgba(249,115,22,0.7)', letterSpacing: '0.3em' }}>
                  Coming Soon
                </p>
                <h3
                  className="text-[28px] font-black text-white leading-[0.9] tracking-tight"
                  style={{ fontFamily: 'system-ui', textShadow: '0 2px 20px rgba(0,0,0,0.5)' }}
                >
                  CHALLENGES
                </h3>
                <p className="text-[11px] text-white/55 font-light italic mt-3 max-w-[280px] leading-relaxed">
                  &ldquo;As iron sharpens iron, so one person sharpens another.&rdquo;
                </p>
                <p className="text-[9px] text-white/35 uppercase font-medium mt-2" style={{ letterSpacing: '0.3em' }}>
                  Proverbs 27:17
                </p>
                <div className="flex items-center gap-1.5 mt-4">
                  <span className="text-[10px] text-white/40 uppercase font-medium" style={{ letterSpacing: '0.2em' }}>Explore</span>
                  <svg className="w-3 h-3 text-white/40" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                  </svg>
                </div>
              </div>
            </div>
            )}

            {/* Trainers card — only rendered when FF_TRAINERS is unlocked.
                Hidden from the homepage entirely for v1 launch (no Coming
                Soon placeholder — the card simply doesn't appear). For preview
                accounts (utils/featureFlags.js) the full
                Nike-style card returns and becomes clickable into the
                Featured Trainers list. */}
            {trainersUnlocked && (
            <div
              onClick={() => setSelectedGroup('partners')}
              className="transition-transform fade-slide-up cursor-pointer active:scale-[0.98]"
              style={{
                position: 'relative',
                overflow: 'hidden',
                borderRadius: '2px',
                background: 'linear-gradient(160deg, #1e1e1e 0%, #141414 100%)',
                boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
                animationDelay: '0ms',
              }}
            >
              {/* Purple accent bar — matches the trainer profile accent */}
              <div style={{ height: '3px', background: 'linear-gradient(90deg, #a855f7, rgba(168,85,247,0.5), transparent)' }} />

              {/* Purple glow spotlight */}
              <div style={{
                position: 'absolute',
                top: '-30%', right: '-20%',
                width: '70%', height: '160%',
                background: 'radial-gradient(circle, rgba(168,85,247,0.10) 0%, transparent 60%)',
                filter: 'blur(40px)',
                pointerEvents: 'none',
              }} />

              <div style={{ position: 'relative', padding: '24px' }}>
                <h3
                  className="text-[28px] font-black text-white leading-[0.9] tracking-tight"
                  style={{ fontFamily: 'system-ui', textShadow: '0 2px 20px rgba(0,0,0,0.5)' }}
                >
                  TRAINER CENTRAL
                </h3>
                <p className="text-[11px] text-white/40 font-light mt-3 max-w-[280px] leading-relaxed">
                  Follow guided programs from certified coaches.
                </p>
                <div className="flex items-center gap-1.5 mt-4">
                  <span className="text-[10px] text-white/40 uppercase font-medium" style={{ letterSpacing: '0.2em' }}>Explore</span>
                  <svg className="w-3 h-3 text-white/40" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                  </svg>
                </div>
              </div>
            </div>
            )}

            {/* Stats & Streak card moved to Profile page. */}
            {/* Stacked Paper PR Cards moved to the Brainstorm page. */}

            {/* Heaviest Lifts — mesh gradient card (drifting aurora blobs).
                Always renders so brand-new users see the muscle structure +
                a "set your first PR" prompt. */}
            {(
              <div
                className="fade-slide-up"
                style={{
                  position: 'relative',
                  overflow: 'hidden',
                  borderRadius: '2px',
                  background: '#0a0a0a',
                  boxShadow: '0 12px 40px rgba(0,0,0,0.5), 0 4px 12px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.05)',
                }}
              >
                {/* Red accent bar (kept for category continuity with the rest of the page) */}
                <div style={{ height: '3px', background: 'linear-gradient(90deg, #ef4444, rgba(239,68,68,0.5), transparent)', position: 'relative', zIndex: 2 }} />

                {/* Drifting mesh gradient blobs */}
                <div style={{
                  position: 'absolute', top: '-10%', left: '-10%',
                  width: '320px', height: '320px', borderRadius: '50%',
                  background: '#ef4444', filter: 'blur(60px)', opacity: 0.55,
                  animation: 'wf-meshDrift1 14s ease-in-out infinite',
                  pointerEvents: 'none',
                }} />
                <div style={{
                  position: 'absolute', top: '40%', right: '-20%',
                  width: '380px', height: '380px', borderRadius: '50%',
                  background: '#3b82f6', filter: 'blur(60px)', opacity: 0.45,
                  animation: 'wf-meshDrift2 16s ease-in-out infinite',
                  pointerEvents: 'none',
                }} />
                <div style={{
                  position: 'absolute', bottom: '-15%', left: '30%',
                  width: '320px', height: '320px', borderRadius: '50%',
                  background: '#a855f7', filter: 'blur(60px)', opacity: 0.40,
                  animation: 'wf-meshDrift3 18s ease-in-out infinite',
                  pointerEvents: 'none',
                }} />

                {/* Dark scrim overlay so the body-parts list stays readable
                    against the bright drifting blobs. */}
                <div style={{
                  position: 'absolute', inset: 0,
                  background: 'linear-gradient(180deg, rgba(0,0,0,0.20) 0%, rgba(0,0,0,0.45) 100%)',
                  pointerEvents: 'none',
                }} />

                <div style={{ position: 'relative', zIndex: 1, padding: '52px 24px 24px 24px' }}>
                  {/* Top-right "View Progress" pill — opens the live Progress
                      page (same-weight progressive overload viz). The
                      surrounding content gets paddingTop:52 so the eyebrow
                      "Personal Records" + headline "HEAVIEST LIFTS" always
                      sit below the button regardless of card width — no
                      risk of horizontal overlap. Button's own top offset
                      is 11px (≈30% less than the 16px the rest of the
                      card uses) per the design ask, with that extra room
                      becoming visible space between the button and the
                      headline. */}
                  <button
                    onClick={(e) => { e.stopPropagation(); navigate('/progress'); }}
                    className="absolute right-4 text-[10px] font-bold uppercase tracking-[0.2em] px-3 py-1.5 active:scale-[0.97] transition-transform"
                    style={{
                      top: 11,
                      background: 'rgba(0,0,0,0.5)',
                      color: '#fff',
                      borderRadius: '2px',
                      boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.25)',
                      backdropFilter: 'blur(6px)',
                      WebkitBackdropFilter: 'blur(6px)',
                    }}
                  >
                    Progress →
                  </button>
                  <p className="text-[10px] uppercase font-light mb-2" style={{ color: 'rgba(255,255,255,0.7)', letterSpacing: '0.3em', textShadow: '0 2px 8px rgba(0,0,0,0.5)' }}>
                    Personal Records
                  </p>
                  <h3
                    className="text-[28px] font-black text-white leading-[0.9] tracking-tight mb-6"
                    style={{ fontFamily: 'system-ui', textShadow: '0 2px 20px rgba(0,0,0,0.6)' }}
                  >
                    HEAVIEST LIFTS
                  </h3>
                  {bodyPartPRs.length === 0 && (
                    <p
                      className="mb-4"
                      style={{ color: 'rgba(255,255,255,0.65)', fontSize: '13px', fontWeight: 300, lineHeight: 1.5, textShadow: '0 1px 4px rgba(0,0,0,0.6)' }}
                    >
                      You haven't set any PRs yet. Start your first workout to set some PRs!!
                    </p>
                  )}
                  {['Chest', 'Back', 'Shoulders', 'Quads', 'Biceps', 'Triceps'].map((muscle, i, arr) => {
                    const pr = bodyPartPRs.find((p) => p.muscle_group?.toLowerCase() === muscle.toLowerCase());
                    return (
                      <div key={muscle} style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', marginBottom: i < arr.length - 1 ? '10px' : '0' }}>
                        <span style={{ flex: '0 0 33.333%', fontSize: '11px', color: 'rgba(255,255,255,0.55)', letterSpacing: '1px', textTransform: 'uppercase', paddingTop: '1px', textShadow: '0 1px 4px rgba(0,0,0,0.6)' }}>{muscle}</span>
                        {pr ? (
                          <span style={{ flex: 1, textAlign: 'right', fontSize: '13px', fontWeight: 700, color: 'white', textShadow: '0 0 10px rgba(239,68,68,0.5), 0 1px 4px rgba(0,0,0,0.7)', wordBreak: 'break-word' }}>
                            {pr.exercise_name} — {Number(pr.best_weight) > 0 ? `${Number(pr.best_weight)} lbs` : 'BW'} × {pr.best_reps} reps
                          </span>
                        ) : (
                          <span style={{ flex: 1, textAlign: 'right', fontSize: '13px', fontWeight: 700, color: 'rgba(255,255,255,0.4)', textShadow: '0 1px 4px rgba(0,0,0,0.6)' }}>
                            No PR set
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

          </div>
        )}
      </div>

      {renderBeginModals()}
      {renderCreateMenu()}

      {/* Tutorial pointer — spotlight cutout with glowing pulse ring */}
      {tutorialPointer === 'create' && pointerRect && (() => {
        const pad = 8;
        return (
        <div className="fixed inset-0 z-[90]" onClick={() => setTutorialPointer(null)}>
          {/* Dark overlay with spotlight cutout */}
          <svg className="absolute inset-0 w-full h-full" style={{ pointerEvents: 'none' }} aria-hidden="true">
            <defs>
              <mask id="create-pointer-mask">
                <rect x="0" y="0" width="100%" height="100%" fill="white" />
                <rect
                  x={pointerRect.left - pad}
                  y={pointerRect.top - pad}
                  width={pointerRect.width + pad * 2}
                  height={pointerRect.height + pad * 2}
                  rx="16"
                  fill="black"
                />
              </mask>
            </defs>
            <rect x="0" y="0" width="100%" height="100%" fill="rgba(0,0,0,0.85)" mask="url(#create-pointer-mask)" />
          </svg>
          {/* Glowing pulse ring */}
          <div
            className="absolute rounded-2xl border-2 border-wf-cyan/60 shadow-[0_0_20px_rgba(0,200,255,0.3),0_0_40px_rgba(0,200,255,0.1)] animate-pulse"
            style={{
              top: pointerRect.top - pad,
              left: pointerRect.left - pad,
              width: pointerRect.width + pad * 2,
              height: pointerRect.height + pad * 2,
              pointerEvents: 'none',
            }}
          />
          {/* Second ring for depth */}
          <div
            className="absolute rounded-2xl border border-wf-cyan/20"
            style={{
              top: pointerRect.top - 12,
              left: pointerRect.left - 12,
              width: pointerRect.width + 24,
              height: pointerRect.height + 24,
              pointerEvents: 'none',
              animation: 'ping 2s cubic-bezier(0, 0, 0.2, 1) infinite',
            }}
          />
          {/* Tooltip */}
          <div
            className="absolute w-[calc(100%-32px)] max-w-sm bg-wf-gray-900 border border-white/10 rounded-2xl p-4 shadow-2xl"
            style={{
              top: pointerRect.bottom + 24,
              left: '50%',
              transform: 'translateX(-50%)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-bold text-white mb-1">Create a Workout</h3>
            <p className="text-sm text-wf-gray-400 leading-relaxed">
              Tap the <span className="text-white font-semibold">+ Create</span> button to build your own workout, create a new program, or add a workout to an existing program.
            </p>
            <div className="flex items-center justify-center gap-3 mt-3">
              <button
                onClick={() => { setTutorialPointer(null); setShowCreateMenu(true); }}
                className="btn-create py-2 px-5 active:scale-[0.97] transition-transform"
              >
                Got it
              </button>
              <button
                onClick={() => setTutorialPointer(null)}
                className="text-sm font-semibold text-white/70 bg-white/10 hover:bg-white/15 active:bg-white/20 transition-colors py-2 px-5 rounded-xl border border-white/10"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
        );
      })()}
    </div>
  );
}

function MaxPushupsChallenge() {
  const { user } = useAuth();
  const showToast = useToast();
  const [entries, setEntries] = useState([]);
  const [inputValue, setInputValue] = useState('');
  const [loading, setLoading] = useState(true);
  const [posting, setPosting] = useState(false);
  const [myCurrentValue, setMyCurrentValue] = useState(null);
  const [showOverwriteConfirm, setShowOverwriteConfirm] = useState(false);
  const [pendingValue, setPendingValue] = useState(null);
  const [countdown, setCountdown] = useState({ days: 0, hours: 0, minutes: 0, seconds: 0, ended: false });
  const overwriteConfirmTrapRef = useFocusTrap(showOverwriteConfirm);

  // Countdown to Mar 28, 2026 midnight ET
  useEffect(() => {
    function update() {
      const end = new Date('2026-03-28T05:00:00Z'); // midnight ET = 5am UTC
      const now = new Date();
      const diff = end - now;
      if (diff <= 0) {
        setCountdown({ days: 0, hours: 0, minutes: 0, seconds: 0, ended: true });
        return;
      }
      setCountdown({
        days: Math.floor(diff / 86400000),
        hours: Math.floor((diff % 86400000) / 3600000),
        minutes: Math.floor((diff % 3600000) / 60000),
        seconds: Math.floor((diff % 60000) / 1000),
        ended: false,
      });
    }
    update();
    const interval = setInterval(update, 1000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    Promise.all([
      api('/challenges/max-pushups/leaderboard'),
      api('/challenges/max-pushups/my-entry'),
    ])
      .then(([leaderboard, myEntry]) => {
        setEntries(leaderboard);
        if (myEntry?.value) setMyCurrentValue(myEntry.value);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  async function submitEntry(value) {
    setPosting(true);
    try {
      const updated = await api('/challenges/max-pushups', {
        method: 'POST',
        body: JSON.stringify({ value }),
      });
      setEntries(updated);
      setMyCurrentValue(value);
      setInputValue('');
      setShowOverwriteConfirm(false);
      setPendingValue(null);
    } catch (err) {
      showToast(err.message || 'Failed to log push-ups', 'error');
    } finally {
      setPosting(false);
    }
  }

  function handlePost() {
    const num = parseInt(inputValue);
    if (!num || num < 1) return;
    // If user already has an entry and new value is lower, confirm overwrite
    if (myCurrentValue && num < myCurrentValue) {
      setPendingValue(num);
      setShowOverwriteConfirm(true);
      return;
    }
    submitEntry(num);
  }

  function getInitials(entry) {
    if (entry.firstName && entry.lastName) return `${entry.firstName[0]}${entry.lastName[0]}`.toUpperCase();
    if (entry.firstName) return entry.firstName[0].toUpperCase();
    return '?';
  }

  function getDisplayName(entry) {
    if (entry.firstName && entry.lastName) return `${entry.firstName} ${entry.lastName[0]}.`;
    if (entry.firstName) return entry.firstName;
    if (entry.username && !entry.username.startsWith('user')) return `@${entry.username}`;
    return 'Anonymous';
  }

  const rankColors = ['text-yellow-400', 'text-gray-300', 'text-orange-400'];
  const rankBgs = ['bg-yellow-500/20', 'bg-gray-400/20', 'bg-orange-500/20'];

  return (
    <div className="px-4 pb-24">
      {/* Header */}
      <div className="text-center mb-4">
        <h2 className="text-2xl font-black text-white">Max Pushups</h2>
        <p className="text-wf-gray-400 text-sm mt-1">How many can you do in one set? Post your best.</p>
      </div>

      {/* Countdown Timer */}
      <div className="glass-card rounded-xl p-4 mb-5 border border-orange-500/20">
        {countdown.ended ? (
          <div className="text-center">
            <p className="text-orange-400 text-sm font-bold uppercase tracking-wider">Challenge Ended</p>
          </div>
        ) : (
          <>
            <p className="text-[10px] text-wf-gray-500 uppercase tracking-widest font-medium text-center mb-3">Challenge ends in</p>
            <div className="flex items-center justify-center gap-3">
              {[
                { value: countdown.days, label: 'Days' },
                { value: countdown.hours, label: 'Hrs' },
                { value: countdown.minutes, label: 'Min' },
                { value: countdown.seconds, label: 'Sec' },
              ].map((unit) => (
                <div key={unit.label} className="flex flex-col items-center">
                  <div className="w-14 h-14 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center">
                    <span className="text-xl font-black text-white tabular-nums">{String(unit.value).padStart(2, '0')}</span>
                  </div>
                  <span className="text-[9px] text-wf-gray-500 uppercase tracking-wider mt-1">{unit.label}</span>
                </div>
              ))}
            </div>
            <p className="text-[10px] text-wf-gray-500 text-center mt-3">Mar 28, 2026 at midnight ET</p>
          </>
        )}
      </div>

      {/* Input */}
      <div className="glass-card rounded-xl p-4 mb-5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigate('/profile')}
            aria-label="Open your profile"
            className="w-9 h-9 rounded-full bg-gradient-to-br from-orange-500 to-yellow-500 flex items-center justify-center text-white text-xs font-bold shrink-0 active:scale-90 transition-transform"
          >
            {user?.firstName?.[0]?.toUpperCase() || '?'}
          </button>
          <div className="flex-1 relative">
            <input
              type="number"
              inputMode="numeric"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handlePost()}
              placeholder="Enter your max pushups..."
              className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-white text-sm placeholder:text-wf-gray-500 focus:outline-none focus:border-orange-500/50"
            />
          </div>
          <button
            onClick={handlePost}
            disabled={posting || !inputValue}
            className="h-11 px-4 rounded-xl bg-gradient-to-r from-orange-500 to-yellow-500 text-black text-sm font-bold active:scale-95 transition-all disabled:opacity-40"
          >
            {posting ? '...' : 'Post'}
          </button>
        </div>
      </div>

      {/* Leaderboard */}
      <div>
        <p className="text-[10px] text-wf-gray-500 uppercase tracking-widest font-medium mb-3">Leaderboard</p>

        {loading ? (
          <div className="space-y-2">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="glass-skeleton rounded-xl h-16" />
            ))}
          </div>
        ) : entries.length === 0 ? (
          <div className="text-center py-12">
            <p className="text-wf-gray-500 text-sm">No entries yet. Be the first!</p>
          </div>
        ) : (
          <div className="space-y-2">
            {entries.map((entry, idx) => (
              <div
                key={entry.id}
                className={`glass-card rounded-xl px-4 py-3 flex items-center gap-3 ${idx === 0 ? 'border border-yellow-500/20' : ''}`}
              >
                {/* Rank */}
                <div className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-black shrink-0 ${idx < 3 ? rankBgs[idx] : 'bg-white/5'}`}>
                  <span className={idx < 3 ? rankColors[idx] : 'text-wf-gray-500'}>{idx + 1}</span>
                </div>

                {/* Avatar — clickable for the current user's own row so
                    tapping it jumps straight to /profile (e.g. to upload a
                    photo). Other users' avatars are non-interactive since
                    there's no public profile page yet. */}
                {entry.userId === user?.id ? (
                  <button
                    type="button"
                    onClick={() => navigate('/profile')}
                    aria-label="Open your profile"
                    className={`w-9 h-9 rounded-full overflow-hidden flex items-center justify-center text-xs font-bold shrink-0 active:scale-90 transition-transform ${
                      entry.photoUrl ? '' : 'bg-gradient-to-br from-orange-500 to-yellow-500 text-white'
                    }`}
                  >
                    {entry.photoUrl ? (
                      <img src={entry.photoUrl} alt="" className="w-full h-full object-cover" />
                    ) : getInitials(entry)}
                  </button>
                ) : (
                  <div className={`w-9 h-9 rounded-full overflow-hidden flex items-center justify-center text-xs font-bold shrink-0 ${
                    entry.photoUrl ? '' : 'bg-white/10 text-wf-gray-300'
                  }`}>
                    {entry.photoUrl ? (
                      <img src={entry.photoUrl} alt="" className="w-full h-full object-cover" />
                    ) : getInitials(entry)}
                  </div>
                )}

                {/* Name */}
                <div className="flex-1 min-w-0">
                  <p className={`text-sm font-semibold truncate ${entry.userId === user?.id ? 'text-orange-400' : 'text-white'}`}>
                    {getDisplayName(entry)}
                    {entry.userId === user?.id && <span className="text-[10px] text-wf-gray-500 ml-1.5">you</span>}
                  </p>
                  <p className="text-[10px] text-wf-gray-500">
                    {new Date(entry.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                  </p>
                </div>

                {/* Count */}
                <div className="text-right shrink-0">
                  <span className={`text-xl font-black tabular-nums ${idx === 0 ? 'text-yellow-400' : 'text-white'}`}>
                    {entry.value}
                  </span>
                  <p className="text-[10px] text-wf-gray-500">reps</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Overwrite confirmation modal */}
      {showOverwriteConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center px-5"
          onClick={() => { setShowOverwriteConfirm(false); setPendingValue(null); }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="workouts-overwrite-score-title"
        >
          <div className="absolute inset-0 bg-black/70" />
          <div
            ref={overwriteConfirmTrapRef}
            className="relative w-full max-w-xs bg-wf-gray-900 border border-white/10 rounded-2xl p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="workouts-overwrite-score-title" className="text-base font-bold text-white text-center mb-2">Lower Score</h3>
            <p className="text-wf-gray-400 text-sm text-center mb-5">
              Your current record is <span className="text-white font-bold">{myCurrentValue}</span> reps. You're about to replace it with <span className="text-orange-400 font-bold">{pendingValue}</span> reps. Are you sure?
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => { setShowOverwriteConfirm(false); setPendingValue(null); }}
                className="flex-1 glass-card text-white font-semibold py-3 rounded-xl text-sm active:scale-[0.98] transition-all"
              >
                Keep Current
              </button>
              <button
                onClick={() => submitEntry(pendingValue)}
                disabled={posting}
                className="flex-1 bg-gradient-to-r from-orange-500 to-yellow-500 text-black font-bold py-3 rounded-xl text-sm active:scale-[0.98] transition-all disabled:opacity-50"
              >
                {posting ? '...' : 'Overwrite'}
              </button>
            </div>
          </div>
        </div>
      )}

      {undoToast && (
        <UndoToast
          message={undoToast.message}
          onUndo={() => { undoToast.undoFn(); setUndoToast(null); }}
          onExpire={() => { undoToast.commitFn?.(); setUndoToast(null); }}
        />
      )}
    </div>
  );
}
