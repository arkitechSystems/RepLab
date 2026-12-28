import { useEffect, useRef, useState } from 'react';
import { beepCountdown, beepPhaseChange } from '../utils/sounds';

const MONO = "'JetBrains Mono', ui-monospace, monospace";

// 10 × 10: a gray rest row between two sets, inside the sets card. Waiting (the
// set above isn't checked) → counting down from `seconds` once it is → "Rest done".
// Beeps at 3, 2, 1 and chimes at 0, the same sounds as the HIIT timer.
// `startedAt` is a time, 'skipped' (ended by checking the next set), or null;
// `aboveDone` = the set above is checked.
export default function SetRestRow({ seconds, startedAt, aboveDone }) {
  const running = typeof startedAt === 'number';
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return undefined;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [running, startedAt]);
  const remaining = running ? Math.max(0, Math.ceil(seconds - (now - startedAt) / 1000)) : seconds;
  // Checked earlier (restored from a save) or ended early counts as done.
  const done = startedAt === 'skipped' || (aboveDone && !running) || (running && remaining === 0);
  const active = running && !done;
  // Only when the clock moves while on screen, so coming back to a finished rest is silent.
  const lastRemaining = useRef(remaining);
  useEffect(() => {
    if (!running || lastRemaining.current === remaining) return;
    lastRemaining.current = remaining;
    if (remaining === 0) {
      beepPhaseChange();
      navigator.vibrate?.([60, 40, 60]);
    } else if (remaining <= 3) beepCountdown();
  }, [running, remaining]);
  const pct = active ? Math.min(100, ((now - startedAt) / 1000 / seconds) * 100) : done ? 100 : 0;
  const shown = done ? 0 : remaining;
  const color = done ? '#7ddc9f' : active ? '#fff' : 'rgba(255,255,255,0.75)';
  return (
    <div role="timer" aria-live={active ? 'polite' : undefined}
      style={{ position: 'relative', overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, padding: '6px 12px', minHeight: 36,
        background: active ? '#4a4a4e' : '#3a3a3d', boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.08)' }}>
      <div aria-hidden="true" style={{ position: 'absolute', left: 0, bottom: 0, height: 2, width: `${pct}%`, background: done ? '#3ea868' : '#ef4444', transition: 'width .25s linear' }} />
      <span style={{ fontFamily: MONO, fontSize: 10, fontWeight: 700, lineHeight: 1, letterSpacing: '0.2em', textTransform: 'uppercase', color }}>
        {done ? 'Rest done' : 'Rest'}
      </span>
      <span style={{ fontFamily: MONO, fontSize: active ? 18 : 14, fontWeight: 700, lineHeight: 1, color, fontVariantNumeric: 'tabular-nums' }}>
        {Math.floor(shown / 60)}:{String(shown % 60).padStart(2, '0')}
      </span>
    </div>
  );
}
