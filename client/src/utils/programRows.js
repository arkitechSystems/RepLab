// A trainer's (or a guided program's) row fields on the regular workout screen.
// Templates can carry a technique per exercise and rest / timer / goal text per
// set (docs/trainer-workout-template.md). This turns them into the divider rows
// ExerciseCard already draws; exercises without the fields are returned as-is.
import { SECTION_TITLE } from './featuredProgram';

// 60 → '60 seconds', 120 → '2 minutes', 90 → '1:30'
export function restText(seconds) {
  if (seconds < 120 && seconds !== 90) return `${seconds} seconds`;
  if (seconds % 60 === 0) return `${seconds / 60} minutes`;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// Same input object → same output object, so the memoized card doesn't re-render.
const cache = new WeakMap();

export function withProgramRows(ex) {
  if (!ex || ex.isSectionHeader || !Array.isArray(ex.sets)) return ex;
  const title = SECTION_TITLE[ex.technique] || null;
  if (!title && !ex.sets.some((s) => s?.restSeconds > 0 || s?.setTimerSeconds > 0)) return ex;
  if (cache.has(ex)) return cache.get(ex);
  const sets = ex.sets.map((s, i) => {
    const limit = s.setTimerSeconds > 0 ? `Time limit ${restText(s.setTimerSeconds)}` : null;
    const header = i === 0 && title ? title : limit;
    const rest = i > 0 ? ex.sets[i - 1].restSeconds : 0;
    return {
      ...s,
      ...(header ? { groupHeader: header } : {}),
      ...(header && header !== limit && limit ? { groupHeaderTag: limit } : {}),
      ...(rest > 0 ? { restLineBefore: `Rest ${restText(rest)}` } : {}),
    };
  });
  const out = { ...ex, sets };
  cache.set(ex, out);
  return out;
}

// The fields a saved workout must keep: WorkoutSession rebuilds each exercise and
// set by hand on every save, so anything not listed here is lost on reload.
export function keepProgramFields(ex) {
  return {
    ...(ex.programNotes ? { programNotes: ex.programNotes } : {}),
    ...(ex.technique ? { technique: ex.technique } : {}),
  };
}
export function keepProgramSetFields(s) {
  return {
    ...(s.setLabel ? { setLabel: s.setLabel } : {}),
    ...(s.targetText ? { targetText: s.targetText } : {}),
    ...(s.restSeconds != null ? { restSeconds: s.restSeconds } : {}),
    ...(s.setTimerSeconds != null ? { setTimerSeconds: s.setTimerSeconds } : {}),
  };
}
