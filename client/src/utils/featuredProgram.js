// Will's Hypertrophy Program (Featured) helpers shared by the Featured
// session, Workouts and Calendar. The program itself lives in the database
// (server/data/willsHypertrophyPhase1.js → templates); these turn its
// templates into the guided session's weeks, days, steps and set rows.

export const FEATURED_PROGRAM_NAME = "Will's Hypertrophy Program (Phase One)";
export const FEATURED_DAY_KEYS = ['chest', 'bis-traps-rd', 'quads', 'tris-shoulders', 'back', 'hams'];

// Template group_id → the Featured session's day key.
// 'wills_hypertrophy_bis_traps_rd' → 'bis-traps-rd'. null for anything else.
export function featuredDayKey(groupId) {
  if (typeof groupId !== 'string' || !groupId.startsWith('wills_hypertrophy_')) return null;
  return groupId.slice('wills_hypertrophy_'.length).replace(/_/g, '-');
}

// Template group_id for a day key (inverse of featuredDayKey).
export const featuredGroupId = (dayKey) => `wills_hypertrophy_${dayKey.replace(/-/g, '_')}`;

// Navigation state that opens a scheduled workout in the guided session, or null
// when the workout isn't a training day of the Featured program.
export function featuredSessionState(templateId, date, templates, programs) {
  const tmpl = (templates || []).find((t) => t.id === templateId);
  const day = featuredDayKey(tmpl?.groupId);
  if (!day || tmpl.isRest || !(programs || []).some((p) => p.id === tmpl.programId && p.isFeatured)) return null;
  return { week: Math.floor((tmpl.sortOrder || 0) / 7) + 1, day, templateId, date };
}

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

// Section header shown above each exercise in the guided session.
export const SECTION_TITLE = {
  warm_up_touch_up: 'Warm Up',
  rest_pause: 'Rest Pause',
  working_sets: 'Working Sets',
  ten_by_ten: '10 Sets of 10',
  pause_reps: 'Pause Reps',
  eccentric_5s: '5-Second Eccentric',
  finisher: 'Finisher',
  superset: 'Superset',
  calves: 'Calves',
  abs: 'Abs',
  cardio: 'Cardio',
};

// What to do on these, in one line, the same on every day (Will, 2026-12-29). Shown
// under the exercise's name, on the Up-next card and in "How This One Works"; the
// full explanation is the card's program note (KEY_TERMS).
export const TECHNIQUE_SUMMARY = {
  warm_up_touch_up: '2 warm-up sets + 1 touch-up set',
  rest_pause: '3 × 8 · One straight set + two rest-pause sets',
  ten_by_ten: '10 × 10 · 60-second rest',
};

// Short mono line under the Up-next card title.
export function exerciseSummary(ex) {
  if (TECHNIQUE_SUMMARY[ex.technique]) return TECHNIQUE_SUMMARY[ex.technique];
  if (ex.summary) return ex.summary;
  const n = ex.sets.length;
  const reps = ex.sets[0]?.plannedReps;
  switch (ex.technique) {
    case 'pause_reps': return `${n} × ${reps} · pause reps`;
    case 'eccentric_5s': return `${n} × ${reps} · 5-second eccentric`;
    case 'finisher': return 'AMRAP, then 2 min to double it';
    case 'cardio': return `${reps} min`;
    default: return reps ? `${n} × ${reps}` : `${n} sets`;
  }
}

// Finisher divider rows, by set.
const FINISHER_DIVIDERS = ['As many reps as possible', 'Aim for double the reps of the first set'];

// Warm-up card: divider row by set type.
const WARM_UP_DIVIDERS = { warm_up: 'Warm Up Set', touch_up: 'Touch-Up Set (85–90% of 1RM)' };

// "Key Terms" from the program PDF (page 3), word for word except rest-pause
// (Will, 2026-12-28: failure, 10–15 seconds, failure again), the finisher
// (Will, 2026-12-25: Set 2 is double Set 1, not a match) and 10x10 (Will,
// 2026-12-27: goal weight 60% of 1RM): the program note at
// the bottom of each technique's card.
export const KEY_TERMS = {
  warm_up_touch_up: 'After your warm-up sets, do 1–2 reps with a weight heavier than your working weight (roughly 85–90% of your 1-rep max), stopping well short of failure. The heavy load primes your nervous system (an effect called post-activation potentiation), so your working weight feels lighter.',
  rest_pause: 'Go to failure, rest 10–15 seconds, then go to failure again for a few extra reps.',
  ten_by_ten: 'Ten sets of ten with 60 seconds of rest. Your goal weight is 60% of your one-rep max; drop slightly if reps fall off.',
  pause_reps: 'Hold for 1 full second on every rep at the spot the notes call out (top, bottom, middle or outside). No bouncing.',
  eccentric_5s: 'Lower the weight slowly for a full 5-second count on every rep.',
  finisher: 'Set 1: as many reps as possible (AMRAP). Set 2: you have 2 minutes to do double that number.',
};
export const THIRTY_REP_MAX_NOTE = '30-rep max: Choose a weight you could lift for about 30 reps when fresh.';

// Key term, then a rest-pause exercise's own tip, then the 30-rep-max term on the finishers that call for it (leg
// extension, leg curl), then the exercise's own note.
function programNoteFor(ex) {
  const thirty = ex.technique === 'finisher' && /about 30 reps/.test(ex.exerciseDescription || '');
  // A rest-pause exercise's own tip ("Use an underhand grip.") follows the general
  // explanation in its description, which the app shows as a one-line summary.
  const tip = ex.technique === 'rest_pause' && /a few extra reps here\.\s+(.+)$/s.exec(ex.exerciseDescription || '')?.[1];
  return [KEY_TERMS[ex.technique], tip, thirty && THIRTY_REP_MAX_NOTE, ex.programNotes].filter(Boolean).join(' ');
}

// Band above a rest-pause exercise's sets (ExerciseCard's SetBand). `reps` = the
// straight set's planned reps.
function restPauseBand(isA, set, reps) {
  return isA
    ? {
      groupHeader: 'Rest-pause', groupHeaderKind: 'rest_pause', groupHeaderSet: set,
      groupHeaderTag: 'Failure · 10–15s · failure',
      groupHeaderBody: 'Go to failure, rest 10–15 seconds, then go to failure again for a few extra reps.',
    }
    : {
      groupHeader: 'Straight set', groupHeaderKind: 'straight', groupHeaderSet: set,
      groupHeaderTag: `1 set · ${reps} reps`,
      groupHeaderBody: `Pick a weight you feel is your ${reps}-rep max and go until failure.`,
    };
}

// One template exercise → a guided exercise. Rest-pause rows labelled
// 'nA' / 'nB' become an A row and a B row
// (no check tile, weight copied from A, "Rest 10–15 seconds" line above it). The A
// row's goal is its own planned reps, else the straight set's (Will, 2026-12-27:
// 8 on the bench, not 'Fail').
// Each set of a warm-up, rest-pause, pause-reps, eccentric or finisher exercise gets a
// divider row (groupHeader) above it naming the kind of set.
export function toGuidedExercise(ex, idx) {
  const rp = ex.technique === 'rest_pause';
  const rpTarget = rp ? restPauseTarget(ex) : 0;
  const warmUp = ex.technique === 'warm_up_touch_up';
  const sets = (ex.sets || []).map((s, i) => {
    const label = s.setLabel || '';
    const isA = rp && /A$/.test(label);
    const isB = rp && /B$/.test(label);
    return {
      ...s,
      suggestedWeight: '', // empty box (—) until the user types a weight
      ...(warmUp && WARM_UP_DIVIDERS[s.setType] ? { groupHeader: WARM_UP_DIVIDERS[s.setType] } : {}),
      ...(ex.technique === 'pause_reps' ? { groupHeader: 'Pause Reps' } : {}),
      ...(ex.technique === 'eccentric_5s' ? { groupHeader: '5-Second Eccentric' } : {}),
      ...(ex.technique === 'finisher' && FINISHER_DIVIDERS[i] ? { groupHeader: FINISHER_DIVIDERS[i] } : {}),
      ...(rp && !isB ? restPauseBand(isA, parseInt(label, 10) || i + 1, s.plannedReps) : {}),
      ...(isA ? { plannedReps: s.plannedReps || rpTarget, targetText: null } : {}),
      ...(isB ? { subRow: true, weightLocked: true, restLineBefore: 'Rest 10–15 seconds' } : {}),
    };
  });
  return {
    key: `ex${idx}`,
    name: ex.name,
    technique: ex.technique || null,
    how: ex.exerciseDescription || '',
    programNotes: programNoteFor(ex),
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
//   rest-pause A row = the target reps; B row = reps still needed to reach it;
//   finisher set 2 = Set 1's weight and double its reps; target text ('AMRAP',
//   'Max') as-is.
// `bests` (GET /sessions/program-goals): { [exercise]: { [setNumber]: { weight,
// reps } } }, the user's own earlier result for each set. It replaces the planned
// goal; a rest-pause B row shows its own result, not its A row's. Finisher set 2
// always follows Set 1: what was typed for it, else Set 1's goal.
export function goalCellsFor(ex, entries = [], target = 8, bests = null) {
  const out = {};
  ex.sets.forEach((s, i) => {
    const cell = {};
    if (s.subRow) {
      const aReps = Number(entries[i - 1]?.reps);
      cell.reps = entries[i - 1]?.reps === '' || entries[i - 1]?.reps == null || !Number.isFinite(aReps) ? '—' : Math.max(0, (ex.sets[i - 1].plannedReps || target) - aReps);
      cell.weight = 'same';
    } else if (s.targetText === 'Match Set 1') {
      const first = bests?.[ex.name]?.[ex.sets[0].setNumber];
      cell.reps = finisherGoal(entries, first) ?? '2×';
      const weight = Number(entries[0]?.weight) || first?.weight;
      if (weight > 0) cell.weight = weight;
    } else if (s.targetText) {
      cell.reps = s.targetText;
    } else if (s.plannedReps) {
      cell.reps = s.plannedReps;
    }
    const best = s.added || s.targetText === 'Match Set 1' ? null : bests?.[ex.name]?.[s.setNumber];
    if (best) {
      cell.reps = best.reps;
      if (best.weight > 0) cell.weight = best.weight;
    }
    out[i] = cell;
  });
  return out;
}

// Finisher set 2 goal: double the reps typed for Set 1, else double Set 1's goal
// (`best`), or null when there's neither.
export function finisherGoal(entries = [], best = null) {
  const r = Number(entries[0]?.reps) || Number(best?.reps);
  return Number.isFinite(r) && r > 0 ? r * 2 : null;
}

// The rows as the card shows them. A box the user hasn't touched (null) is filled
// with its goal, when the goal is a number ('AMRAP', '30–45s' and '—' aren't);
// '' = the user cleared it. Nothing here is logged until its set is checked.
// `cells` = goalCellsFor(...). A rest-pause B row's weight is its A row's.
export function filledRows(ex, rows = [], cells = {}) {
  const goal = (v) => (Number(v) > 0 ? Number(v) : '');
  const out = [];
  ex.sets.forEach((s, i) => {
    const row = rows[i] || {};
    const filled = { ...row, weight: row.weight ?? '', reps: row.reps ?? '' };
    if (ex.technique === 'cardio') { // the goal is minutes
      if (row.cardioValue == null && (row.cardioMetric || 'time') === 'time' && goal(cells[i]?.reps)) {
        filled.cardioMetric = 'time';
        filled.cardioValue = goal(cells[i].reps);
      }
    } else {
      filled.weight = s.subRow ? out[i - 1]?.weight ?? '' : row.weight ?? goal(cells[i]?.weight);
      filled.reps = row.reps ?? goal(cells[i]?.reps);
    }
    out.push(filled);
  });
  return out;
}

// Did a set's volume go 'up' or 'down' against the user's earlier result for it
// (`best`)? null = the same, or nothing to compare. Reps decide when neither
// has a weight (bodyweight).
export function volumeTrend(weight, reps, best) {
  if (!best || !(Number(reps) > 0)) return null;
  const w = Math.max(0, Number(weight) || 0);
  const bw = Math.max(0, Number(best.weight) || 0);
  const diff = w || bw ? w * reps - bw * best.reps : reps - best.reps;
  return diff > 0 ? 'up' : diff < 0 ? 'down' : null;
}

// A saved session ({ entries, notes, workoutData }) → the guided screen's state:
// { entries, done, notes, leftover }. Sets match by exercise name and set label
// ('1', '2A' …) or set number, never by position, so sets saved before the
// program changed still land on the right rows ('2' ↔ '2A'). `leftover` = logged
// exercises that are no longer in the workout; they're kept on the next save.
export function restoreFromBody(workout, body) {
  const savedExercises = (Array.isArray(body?.workoutData?.exercises) ? body.workoutData.exercises : []).filter(Boolean);
  const savedEntries = Array.isArray(body?.entries) ? body.entries : [];
  const byNameSet = new Map(savedEntries.map((e) => [`${e.exerciseName}#${e.setNumber}`, e]));
  const labels = {};
  for (const ex of savedExercises) {
    for (const s of ex.sets || []) if (s?.setLabel) (labels[ex.name] ||= new Map()).set(s.setLabel, s.setNumber);
  }
  const savedNumber = (name, s) => {
    const saved = labels[name];
    if (!s.setLabel || !saved) return s.setNumber;
    return saved.get(s.setLabel) ?? (/A$/.test(s.setLabel) ? saved.get(s.setLabel.slice(0, -1)) : saved.get(`${s.setLabel}A`));
  };
  const entries = {};
  const done = new Set();
  for (const ex of workout.exercises) {
    entries[ex.key] = ex.sets.map((s, i) => {
      const e = byNameSet.get(`${ex.name}#${savedNumber(ex.name, s)}`);
      // A B row is checked with its A row.
      if (e ? e.isCompleted : (s.subRow && done.has(`${ex.key}-${i - 1}`))) done.add(`${ex.key}-${i}`);
      // Blank: '' on a checked set (logged that way), else null = still to fill.
      const blank = done.has(`${ex.key}-${i}`) ? '' : null;
      if (!e) return { weight: blank, reps: blank };
      return {
        weight: Number(e.weight) ? Number(e.weight) : blank,
        reps: Number(e.reps) ? Number(e.reps) : blank,
        ...(e.cardioMetric ? { cardioMetric: e.cardioMetric, cardioValue: e.cardioValue ?? '' } : {}),
      };
    });
  }
  // Notes are saved under 'ex<position>'; follow the exercise if it moved.
  const notes = {};
  for (const [key, text] of Object.entries(body?.notes && typeof body.notes === 'object' ? body.notes : {})) {
    const saved = /^ex\d+$/.test(key) ? savedExercises[Number(key.slice(2))] : null;
    const now = saved && (workout.exercises.find((ex) => ex.name === saved.name && ex.technique === (saved.technique || null))
      || workout.exercises.find((ex) => ex.name === saved.name));
    notes[now ? now.key : saved ? saved.name : key] = text;
  }
  const current = new Set(workout.exercises.map((ex) => ex.name));
  const kept = savedEntries.filter((e) => !current.has(e.exerciseName)
    && (e.isCompleted || Number(e.weight) || Number(e.reps) || Number(e.cardioValue)));
  const keptNames = new Set(kept.map((e) => e.exerciseName));
  return { entries, done, notes, leftover: { entries: kept, exercises: savedExercises.filter((ex) => keptNames.has(ex.name)) } };
}

// Typing a weight carries it to the later sets that aren't checked yet, and to
// the set's own rest-pause B row. `isDone(i)` = set i is checked. A later set
// whose own goal weight (`goalWeight(i)`) differs from this set's keeps it.
export function carryWeight(rows, sets, setIdx, weight, isDone, goalWeight = () => null) {
  let ownSubRows = true;
  let group = setIdx; // the set a B row belongs to
  return rows.map((row, i) => {
    if (i <= setIdx) return row;
    if (!sets[i]?.subRow) { ownSubRows = false; group = i; }
    if (ownSubRows) return { ...row, weight };
    const own = goalWeight(group);
    return isDone(i) || (own && own !== goalWeight(setIdx)) ? row : { ...row, weight };
  });
}

// Rest-pause target reps for the set (the straight set's planned reps).
export function restPauseTarget(ex) {
  return (ex.sets || []).find((s) => !s.subRow && s.plannedReps)?.plannedReps || 8;
}

// The workout the pinned "Start Program" button opens: the day after the most
// recently completed one (weeks that aren't built are skipped), Week 1 Day 1
// before anything is completed, and Week 1 Day 1 again after the last day.
// `completed` = GET /sessions/completed; workouts added to the calendar on their
// own (singleWorkout) aren't part of the program. null when no day is built.
export function nextProgramDay(weeks, completed) {
  const days = [];
  for (const week of Object.keys(weeks || {}).map(Number).sort((a, b) => a - b)) {
    for (const day of FEATURED_DAY_KEYS) {
      const workout = weeks[week][day];
      if (workout?.exercises.length) days.push({ week, day, name: workout.name, dayNumber: FEATURED_DAY_KEYS.indexOf(day) + 1, templateId: workout.templateId });
    }
  }
  if (!days.length) return null;
  const last = (completed || [])
    .filter((c) => !c.singleWorkout && days.some((d) => d.templateId === c.templateId))
    .reduce((a, c) => (!a || c.date > a.date || (c.date === a.date && c.id > a.id) ? c : a), null);
  if (!last) return { ...days[0], label: 'Start Program' };
  const i = days.findIndex((d) => d.templateId === last.templateId) + 1;
  return i < days.length ? { ...days[i], label: 'Resume Program' } : { ...days[0], label: 'Restart Program' };
}

// Has the user finished the whole program before: every workout of every week
// (48 for Phase 1), as part of the program? `program` = a GET /programs row,
// `templates` = GET /templates. Never true while some weeks aren't built.
export function programCompletedBefore(program, templates, completed) {
  if (!program?.isFeatured) return false;
  const ids = (templates || []).filter((t) => t.programId === program.id && !t.isRest && featuredDayKey(t.groupId)).map((t) => t.id);
  const totalWeeks = program.programDetails?.totalWeeks || 8;
  if (ids.length < totalWeeks * FEATURED_DAY_KEYS.length) return false;
  const done = new Set((completed || []).filter((c) => !c.singleWorkout).map((c) => c.templateId));
  return ids.every((id) => done.has(id));
}

// Local YYYY-MM-DD.
export function todayLocal(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
