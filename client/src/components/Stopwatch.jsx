import { useEffect, useState } from 'react';
import { NIKE_PANEL, NikeIntroPanel, TimerBackButton } from './timerUi';
import { lightTap } from '../utils/haptics';
import {
  initialStopwatch, elapsedMs, startStopwatch, stopStopwatch, lapStopwatch,
  resetStopwatch, lapRows, formatStopwatch,
} from '../utils/stopwatch';

// Full-screen stopwatch opened from Utilities → Stopwatch. Same shell as the
// HIIT Timer's setup screen (Back header, Nike intro panel, Nike panels) and
// the HIIT running view's round controls; behaves like the iOS Clock
// stopwatch (Lap/Reset on the left, Start/Stop on the right, laps newest
// first with fastest green and slowest red).
export default function Stopwatch({ onClose }) {
  const [sw, setSw] = useState(initialStopwatch);
  const [now, setNow] = useState(() => Date.now());

  // Re-render while running; the time itself always comes from timestamps.
  useEffect(() => {
    if (!sw.running) return undefined;
    const id = setInterval(() => setNow(Date.now()), 25);
    return () => clearInterval(id);
  }, [sw.running]);

  const total = elapsedMs(sw, now);
  const rows = lapRows(sw, now);

  function handleStartStop() {
    const t = Date.now();
    setNow(t);
    setSw((s) => (s.running ? stopStopwatch(s, t) : startStopwatch(s, t)));
  }

  function handleLapReset() {
    const t = Date.now();
    setNow(t);
    if (sw.running) {
      lightTap();
      setSw((s) => lapStopwatch(s, t));
    } else {
      setSw(resetStopwatch());
    }
  }

  const leftDisabled = !sw.running && total === 0;
  const roundLabel = 'text-[11px] uppercase font-bold';

  return (
    <div className="fixed inset-x-0 top-[40px] bottom-0 z-50 bg-black flex flex-col safe-bottom">
      {/* Header */}
      <div className="px-4 pt-3 pb-2 flex items-center justify-between">
        <TimerBackButton onClick={onClose} />
        <div className="w-10 h-10" />
      </div>

      <div className="flex-1 overflow-y-auto px-4 pt-1 pb-6">
        <NikeIntroPanel
          eyebrow="Lap Timer"
          title="STOPWATCH"
          description="Tap Start to run the clock and Lap to record each split."
        />

        {/* Time display */}
        <div className="py-6 flex flex-col items-center fade-slide-up" style={{ animationDelay: '60ms' }}>
          <span
            data-testid="stopwatch-time"
            className={`font-black tabular-nums ${sw.running ? 'text-green-400' : 'text-white'}`}
            style={{ fontSize: total >= 3600000 ? 'min(13vw, 60px)' : 'min(18vw, 80px)', lineHeight: 1 }}
          >
            {formatStopwatch(total)}
          </span>
        </div>

        {/* Controls — HIIT running-view round buttons */}
        <div className="flex items-center justify-between px-4 mb-6">
          <button
            onClick={handleLapReset}
            disabled={leftDisabled}
            className={`w-20 h-20 rounded-full glass-card flex items-center justify-center text-white active:scale-90 transition-transform ${leftDisabled ? 'opacity-40' : ''}`}
          >
            <span className={roundLabel} style={{ letterSpacing: '0.2em' }}>{sw.running ? 'Lap' : 'Reset'}</span>
          </button>
          <button
            onClick={handleStartStop}
            className={`w-20 h-20 rounded-full flex items-center justify-center text-white active:scale-90 transition-transform ${
              sw.running ? 'bg-red-500 shadow-[0_0_20px_rgba(239,68,68,0.4)]' : 'bg-green-500 shadow-[0_0_20px_rgba(34,197,94,0.4)]'
            }`}
          >
            <span className={roundLabel} style={{ letterSpacing: '0.2em' }}>{sw.running ? 'Stop' : 'Start'}</span>
          </button>
        </div>

        {/* Laps */}
        {rows.length > 0 && (
          <div className="px-5 py-1 fade-slide-up" style={NIKE_PANEL}>
            <ul>
              {rows.map((row) => {
                const tone = row.fastest ? 'text-green-400' : row.slowest ? 'text-red-500' : 'text-white';
                return (
                  <li
                    key={row.number}
                    data-testid="lap-row"
                    data-lap={row.fastest ? 'fastest' : row.slowest ? 'slowest' : row.current ? 'current' : 'lap'}
                    className={`flex items-center justify-between py-3 border-b border-white/5 last:border-b-0 ${tone}`}
                  >
                    <span className="text-[11px] uppercase font-bold" style={{ letterSpacing: '0.2em', opacity: row.fastest || row.slowest ? 1 : 0.6 }}>
                      Lap {row.number}
                    </span>
                    <span className="text-lg font-black tabular-nums">{formatStopwatch(row.ms)}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
