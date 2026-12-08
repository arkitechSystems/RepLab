// Stopwatch math, kept pure so it can be tested without a component.
// Time comes from timestamps (`now` in ms, e.g. Date.now()), never from
// counting ticks, so it stays right when the app is backgrounded or the
// screen locks.
//
// State: { running, startedAt, banked, laps }
//   startedAt — timestamp of the latest Start (null while stopped)
//   banked    — ms accumulated before the latest Start
//   laps      — completed lap durations in ms, oldest first

export const initialStopwatch = { running: false, startedAt: null, banked: 0, laps: [] };

export function elapsedMs(state, now) {
  return state.banked + (state.running ? Math.max(0, now - state.startedAt) : 0);
}

export function startStopwatch(state, now) {
  if (state.running) return state;
  return { ...state, running: true, startedAt: now };
}

export function stopStopwatch(state, now) {
  if (!state.running) return state;
  return { ...state, running: false, startedAt: null, banked: elapsedMs(state, now) };
}

export function lapStopwatch(state, now) {
  if (!state.running) return state;
  const done = state.laps.reduce((a, b) => a + b, 0);
  return { ...state, laps: [...state.laps, elapsedMs(state, now) - done] };
}

export function resetStopwatch() {
  return initialStopwatch;
}

// Rows for the lap list, newest first. The live (current) lap is on top
// whenever any time has run. Fastest/slowest are marked only once there
// are 2+ completed laps, like the iOS Clock app.
export function lapRows(state, now) {
  const { laps } = state;
  const total = elapsedMs(state, now);
  const done = laps.reduce((a, b) => a + b, 0);
  let fastest = -1;
  let slowest = -1;
  if (laps.length >= 2) {
    fastest = 0;
    slowest = 0;
    laps.forEach((ms, i) => {
      if (ms < laps[fastest]) fastest = i;
      if (ms > laps[slowest]) slowest = i;
    });
  }
  const rows = laps.map((ms, i) => ({
    number: i + 1,
    ms,
    current: false,
    fastest: i === fastest,
    slowest: i === slowest,
  }));
  if (total > 0) {
    rows.push({ number: laps.length + 1, ms: total - done, current: true, fastest: false, slowest: false });
  }
  return rows.reverse();
}

// mm:ss.cc, or h:mm:ss.cc once an hour has passed.
export function formatStopwatch(ms) {
  const cs = Math.floor(ms / 10);
  const centis = cs % 100;
  const totalSec = Math.floor(cs / 100);
  const sec = totalSec % 60;
  const min = Math.floor(totalSec / 60) % 60;
  const hrs = Math.floor(totalSec / 3600);
  const pad = (n) => String(n).padStart(2, '0');
  const tail = `${pad(sec)}.${pad(centis)}`;
  return hrs > 0 ? `${hrs}:${pad(min)}:${tail}` : `${pad(min)}:${tail}`;
}
