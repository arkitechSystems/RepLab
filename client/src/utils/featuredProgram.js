// Will's Hypertrophy Program (Featured) helpers shared by the Featured
// session, Workouts and Calendar. The program itself lives in the database
// (server/data/willsHypertrophyPhase1.js → templates); these turn its
// templates into the guided session's weeks, days, steps and set rows.

export const FEATURED_PROGRAM_NAME = "Will's Hypertrophy Program";
export const FEATURED_DAY_KEYS = ['chest', 'bis-traps-rd', 'quads', 'tris-shoulders', 'back', 'hams'];

// Template group_id → the Featured session's day key.
// 'wills_hypertrophy_bis_traps_rd' → 'bis-traps-rd'. null for anything else.
export function featuredDayKey(groupId) {
  if (typeof groupId !== 'string' || !groupId.startsWith('wills_hypertrophy_')) return null;
  return groupId.slice('wills_hypertrophy_'.length).replace(/_/g, '-');
}

// Template group_id for a day key (inverse of featuredDayKey).
export const featuredGroupId = (dayKey) => `wills_hypertrophy_${dayKey.replace(/-/g, '_')}`;

// Day-strip label for each exercise technique.
export const STEP_LABEL = {
  warm_up_touch_up: 'Warm-up',
  rest_pause: 'Rest-pause',
  working_sets: 'Working',
  ten_by_ten: '10×10',
  pause_reps: 'Pause',
  eccentric_5s: '5s Ecc',
  finisher: 'Finisher',
  superset: 'Abd / Add',
  calves: 'Calves',
  abs: 'Abs',
  cardio: 'Cardio',
};

// Short mono line under the Up-next card title.
export function exerciseSummary(ex) {
  if (ex.summary) return ex.summary;
  const n = ex.sets.length;
  const reps = ex.sets[0]?.plannedReps;
  switch (ex.technique) {
    case 'ten_by_ten': return '10 × 10 · 60s rest';
    case 'warm_up_touch_up': return `${n} sets · 2 warm-up + touch-up`;
    case 'pause_reps': return `${n} × ${reps} · pause reps`;
    case 'eccentric_5s': return `${n} × ${reps} · 5-second eccentric`;
    case 'finisher': return 'AMRAP, then 2 min to match it';
    case 'cardio': return `${reps} min`;
    default: return reps ? `${n} × ${reps}` : `${n} sets`;
  }
}

// One template exercise → a guided exercise. Rest-pause rows labelled
// 'nA' / 'nB' become an A row (with the REST-PAUSE line above it) and a B row
// (no check tile, weight copied from A, "Rest 10 seconds" line above it).
export function toGuidedExercise(ex, idx) {
  const rp = ex.technique === 'rest_pause';
  const sets = (ex.sets || []).map((s) => {
    const label = s.setLabel || '';
    const isA = rp && /A$/.test(label);
    const isB = rp && /B$/.test(label);
    return {
      ...s,
      suggestedWeight: '', // empty box (—) until the user types a weight
      ...(isA ? { groupHeader: 'Rest-pause' } : {}),
      ...(isB ? { subRow: true, weightLocked: true, restLineBefore: 'Rest 10 seconds' } : {}),
    };
  });
  return {
    key: `ex${idx}`,
    name: ex.name,
    technique: ex.technique || null,
    how: ex.exerciseDescription || '',
    programNotes: ex.programNotes || '',
    setType: ex.setType || 'straight',
    supersetLabel: ex.supersetLabel || null,
    summary: ex.repRange || '',
    videoUrl: ex.videoUrl || '',
    sets,
  };
}

const dayNameOf = (name) => String(name || '').replace(/\s*\(Week \d+\)\s*$/, '');

// A template → a guided day. Exercises in the same superset (A1 / A2) share
// one step (one screen).
export function buildDay(tmpl) {
  const exercises = (tmpl.exercises || []).filter((e) => !e.isSectionHeader).map(toGuidedExercise);
  const steps = [];
  for (const ex of exercises) {
    const last = steps[steps.length - 1];
    const sameSuperset = ex.supersetLabel && last?.[0].supersetLabel && ex.supersetLabel[0] === last[0].supersetLabel[0];
    if (sameSuperset) last.push(ex);
    else steps.push([ex]);
  }
  const name = dayNameOf(tmpl.name);
  return { templateId: tmpl.id, templateName: tmpl.name, name, subtitle: name, description: tmpl.description || '', exercises, steps };
}

// programs + templates (GET /programs, /templates) → { program, weeks }.
// weeks[week][dayKey] = guided day. null when the program isn't there.
export function buildFeaturedProgram(programs, templates) {
  const prog = (programs || []).find((p) => p.isFeatured && p.userId == null && p.name === FEATURED_PROGRAM_NAME)
    || (programs || []).find((p) => p.isFeatured && p.userId == null);
  if (!prog) return null;
  const details = prog.programDetails || {};
  const weeks = {};
  const tmpls = (templates || []).filter((t) => t.programId === prog.id).sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
  for (const t of tmpls) {
    if (t.isRest) continue;
    const dayKey = featuredDayKey(t.groupId);
    if (!dayKey) continue;
    const week = Math.floor((t.sortOrder || 0) / 7) + 1;
    (weeks[week] ||= {})[dayKey] = buildDay(t);
  }
  const builtWeeks = Object.keys(weeks).map(Number).filter((w) => FEATURED_DAY_KEYS.every((d) => weeks[w][d])).length;
  return {
    program: {
      id: prog.id,
      name: prog.name,
      description: prog.description || '',
      phase: details.phase || 'Phase 1',
      totalWeeks: details.totalWeeks || 8,
      builtWeeks,
      daysPerWeek: FEATURED_DAY_KEYS,
    },
    weeks,
  };
}

// Goal cells for one exercise's sets, from what's been typed so far:
// { [setIdx]: { weight?, reps? } } for ExerciseCard's goalOverrides.
//   rest-pause A row 'Fail'; B row = reps still needed to reach the target;
//   finisher set 2 = Set 1's reps; target text ('AMRAP', 'Max') as-is.
export function goalCellsFor(ex, entries = [], target = 8) {
  const out = {};
  ex.sets.forEach((s, i) => {
    const cell = {};
    if (s.subRow) {
      const aReps = Number(entries[i - 1]?.reps);
      cell.reps = entries[i - 1]?.reps === '' || entries[i - 1]?.reps == null || !Number.isFinite(aReps) ? '—' : Math.max(0, target - aReps);
      cell.weight = 'same';
    } else if (s.targetText === 'Match Set 1') {
      const r = Number(entries[0]?.reps);
      cell.reps = Number.isFinite(r) && r > 0 ? r : 'Set 1';
    } else if (s.targetText) {
      cell.reps = s.targetText;
    } else if (s.plannedReps) {
      cell.reps = s.plannedReps;
    }
    out[i] = cell;
  });
  return out;
}

// Rest-pause target reps for the set (the straight set's planned reps).
export function restPauseTarget(ex) {
  return ex.sets.find((s) => !s.subRow && s.plannedReps)?.plannedReps || 8;
}

// Local YYYY-MM-DD.
export function todayLocal(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
