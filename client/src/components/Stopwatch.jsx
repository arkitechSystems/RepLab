import { useEffect, useState } from 'react';
import {
  TC, TC_ROW, eb, Grain, Edge, SecHead, TcPage, pillBtn, StatusDot,
} from './trainerUi';
import { lightTap } from '../utils/haptics';
import {
  initialStopwatch, elapsedMs, startStopwatch, stopStopwatch, lapStopwatch,
  resetStopwatch, lapRows, formatStopwatch,
} from '../utils/stopwatch';

// Lap row marker colors (trainer palette): fastest green, slowest red.
const LAP_TONE = {
  fastest: { dot: TC.green, text: '#4ade80' },
  slowest: { dot: TC.red, text: '#f87171' },
  current: { dot: 'rgba(255,255,255,0.55)', text: '#fff' },
  lap: { dot: 'transparent', text: '#fff' },
};

// Full-screen stopwatch opened from Utilities → Stopwatch, in the Trainer
// Central look (components/trainerUi.jsx): black page, sticky title, back
// link, dark cards, pill buttons. Behaves like the iOS Clock stopwatch
// (Lap/Reset on the left, Start/Stop on the right, laps newest first with
// fastest green and slowest red).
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
  const status = sw.running
    ? { color: TC.green, label: 'Running' }
    : total > 0 ? { color: TC.red, label: 'Paused' } : { color: TC.dim, label: 'Ready' };

  return (
    <div className="fixed inset-x-0 top-[40px] bottom-0 z-50 bg-black overflow-y-auto safe-bottom">
      <TcPage title="STOPWATCH" backLabel="Back" onBack={onClose} overlay>
        <SecHead label="Lap Timer" right="Laps & splits" />
        <p style={{ fontSize: 12, color: TC.mute, margin: '-4px 2px 12px', lineHeight: 1.45 }}>
          Tap Start to run the clock and Lap to record each split.
        </p>

        {/* Time display */}
        <div className="tc-rise" style={{ ...TC_ROW, padding: '18px 18px 22px' }}>
          <Grain r={18} />
          <Edge />
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={eb(TC.dim, 8.5)}>Total time</span>
            <StatusDot color={status.color} s={8}>{status.label}</StatusDot>
          </div>
          <div style={{ position: 'relative', textAlign: 'center', marginTop: 18 }}>
            <span
              data-testid="stopwatch-time"
              style={{
                fontFamily: TC.mono, fontWeight: 700, color: '#fff', letterSpacing: '-0.02em',
                fontVariantNumeric: 'tabular-nums', lineHeight: 1,
                fontSize: total >= 3600000 ? 'min(10.5vw, 46px)' : 'min(14vw, 60px)',
              }}
            >
              {formatStopwatch(total)}
            </span>
          </div>
        </div>

        {/* Controls: Lap/Reset outlined, Start white / Stop red-outlined */}
        <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
          <button
            type="button"
            onClick={handleLapReset}
            disabled={leftDisabled}
            className="tc-press"
            style={{ ...pillBtn(false), height: 52, opacity: leftDisabled ? 0.4 : 1, cursor: leftDisabled ? 'default' : 'pointer' }}
          >
            {sw.running ? 'Lap' : 'Reset'}
          </button>
          <button
            type="button"
            onClick={handleStartStop}
            className="tc-press"
            style={{ ...pillBtn(!sw.running, sw.running), height: 52 }}
          >
            {sw.running ? 'Stop' : 'Start'}
          </button>
        </div>

        {/* Laps */}
        {rows.length > 0 && (
          <>
            <SecHead label="Laps" right={`${rows.length}`} />
            <div className="tc-rise" style={{ ...TC_ROW, padding: '2px 16px' }}>
              <ul style={{ position: 'relative', margin: 0, padding: 0, listStyle: 'none' }}>
                {rows.map((row, i) => {
                  const kind = row.fastest ? 'fastest' : row.slowest ? 'slowest' : row.current ? 'current' : 'lap';
                  const tone = LAP_TONE[kind];
                  const marked = kind === 'fastest' || kind === 'slowest';
                  return (
                    <li
                      key={row.number}
                      data-testid="lap-row"
                      data-lap={kind}
                      style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '13px 0',
                        borderTop: i === 0 ? 'none' : `1px solid ${TC.line}`,
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <span
                          aria-hidden="true"
                          style={{ width: 6, height: 6, borderRadius: '50%', background: tone.dot, boxShadow: marked ? `0 0 6px ${tone.dot}` : 'none', flexShrink: 0 }}
                        />
                        <span style={eb(marked ? tone.text : kind === 'current' ? 'rgba(255,255,255,0.75)' : TC.mute, 9.5)}>
                          Lap {row.number}
                        </span>
                      </span>
                      <span style={{ fontFamily: TC.mono, fontSize: 16, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: tone.text }}>
                        {formatStopwatch(row.ms)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </>
        )}
      </TcPage>
    </div>
  );
}
