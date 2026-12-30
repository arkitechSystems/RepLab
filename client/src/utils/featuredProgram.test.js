import { describe, it, expect } from 'vitest';
import { featuredDayKey, featuredSessionState, buildDay, buildFeaturedProgram, goalCellsFor, nextProgramDay, restoreFromBody, carryWeight, filledRows, volumeTrend, restPauseTarget, programCompletedBefore, KEY_TERMS, THIRTY_REP_MAX_NOTE } from './featuredProgram';

const bench = {
  name: 'Barbell Bench Press', technique: 'rest_pause', setType: 'rest_pause',
  sets: [
    { setNumber: 4, plannedReps: 8, setType: 'straight', setLabel: '1' },
    { setNumber: 5, plannedReps: 0, setType: 'rest_pause', setLabel: '2A', targetText: 'Fail' },
    { setNumber: 6, plannedReps: 0, setType: 'rest_pause', setLabel: '2B' },
  ],
};
const abd = { name: 'Seated Abduction Machine', supersetLabel: 'A1', sets: [{ setNumber: 1, plannedReps: 12 }] };
const add = { name: 'Seated Adduction Machine', supersetLabel: 'A2', sets: [{ setNumber: 1, plannedReps: 12 }] };
const finisher = { name: 'Leg Extension', technique: 'finisher', sets: [
  { setNumber: 1, plannedReps: 0, targetText: 'AMRAP' },
  { setNumber: 2, plannedReps: 0, targetText: 'Match Set 1', setTimerSeconds: 120 },
] };

describe('featured program helpers', () => {
  it('maps group ids to day keys', () => {
    expect(featuredDayKey('wills_hypertrophy_bis_traps_rd')).toBe('bis-traps-rd');
    expect(featuredDayKey('other')).toBeNull();
  });

  it('turns rest-pause rows into A rows (header) and B rows (no check, locked weight)', () => {
    const day = buildDay({ id: 9, name: 'Chest (Week 1)', exercises: [bench] });
    const [s1, a, b] = day.exercises[0].sets;
    expect(day.name).toBe('Chest');
    expect(s1).toMatchObject({
      groupHeader: 'Straight set', groupHeaderKind: 'straight', groupHeaderSet: 1,
      groupHeaderTag: '1 set · 8 reps', groupHeaderBody: 'Pick a weight you feel is your 8-rep max and go until failure.',
    });
    expect(a).toMatchObject({
      groupHeader: 'Rest-pause', groupHeaderKind: 'rest_pause', groupHeaderSet: 2,
      groupHeaderTag: 'Failure · 10–15s · failure', groupHeaderBody: 'Go to failure, rest 10–15 seconds, then go to failure again for a few extra reps.',
    });
    expect(b.groupHeader).toBeUndefined();
    expect(b).toMatchObject({ subRow: true, weightLocked: true, restLineBefore: 'Rest 10–15 seconds' });
  });

  it('labels the warm-up and touch-up sets and explains the touch-up in the notes', () => {
    const wu = { name: 'Barbell Bench Press', technique: 'warm_up_touch_up', sets: ['warm_up', 'warm_up', 'touch_up'].map((setType, i) => ({ setNumber: i + 1, plannedReps: 6, setType })) };
    const [ex] = buildDay({ id: 9, name: 'Chest (Week 1)', exercises: [wu] }).exercises;
    expect(ex.sets.map((s) => s.groupHeader)).toEqual(['Warm Up Set', 'Warm Up Set', 'Touch-Up Set (85–90% of 1RM)']);
    expect(ex.programNotes).toBe(KEY_TERMS.warm_up_touch_up);
  });

  it('puts the PDF key term in the note of each technique card', () => {
    const make = (technique, extra = {}) => buildDay({ id: 9, name: 'x', exercises: [{ name: 'Lift', technique, sets: [], ...extra }] }).exercises[0].programNotes;
    for (const [technique, term] of Object.entries(KEY_TERMS)) expect(make(technique)).toBe(term);
    expect(make('finisher', { exerciseDescription: 'Use a weight you could lift for about 30 reps when fresh.' })).toBe(`${KEY_TERMS.finisher} ${THIRTY_REP_MAX_NOTE}`);
    expect(make('abs', { programNotes: 'Beginners: Floor Crunches.' })).toBe('Beginners: Floor Crunches.');
    expect(make('cardio')).toBe('');
    // A rest-pause exercise keeps its own tip.
    expect(make('rest_pause', { exerciseDescription: 'Go again to push out a few extra reps here. Use an underhand grip.' })).toBe(`${KEY_TERMS.rest_pause} Use an underhand grip.`);
    expect(make('rest_pause', { exerciseDescription: 'Go again to push out a few extra reps here.' })).toBe(KEY_TERMS.rest_pause);
  });

  it('puts a Pause Reps divider row above every pause-reps set', () => {
    const flye = { name: 'Cable Flye', technique: 'pause_reps', sets: [1, 2, 3].map((n) => ({ setNumber: n, plannedReps: 12 })) };
    const day = buildDay({ id: 9, name: 'Chest (Week 1)', exercises: [flye] });
    expect(day.exercises[0].sets.map((s) => s.groupHeader)).toEqual(['Pause Reps', 'Pause Reps', 'Pause Reps']);
  });

  it('puts a 5-Second Eccentric divider row above every eccentric set', () => {
    const deck = { name: 'Pec Deck', technique: 'eccentric_5s', sets: [1, 2, 3].map((n) => ({ setNumber: n, plannedReps: 8 })) };
    const day = buildDay({ id: 9, name: 'Chest (Week 1)', exercises: [deck] });
    expect(day.exercises[0].sets.map((s) => s.groupHeader)).toEqual(Array(3).fill('5-Second Eccentric'));
  });

  it('puts a superset pair on one screen', () => {
    const day = buildDay({ id: 9, name: 'Quads (Week 1)', exercises: [bench, abd, add, finisher] });
    expect(day.steps.map((s) => s.map((e) => e.name))).toEqual([
      ['Barbell Bench Press'], ['Seated Abduction Machine', 'Seated Adduction Machine'], ['Leg Extension'],
    ]);
  });

  it('goal cells: 8 on the A row (even if stored as Fail), reps still owed on the B row, finisher doubles Set 1', () => {
    const ex = buildDay({ id: 1, name: 'x', exercises: [bench] }).exercises[0];
    expect(restPauseTarget(ex)).toBe(8);
    expect(goalCellsFor(ex, [{}, { reps: 6 }, {}], 8)).toEqual({ 0: { reps: 8 }, 1: { reps: 8 }, 2: { reps: 2, weight: 'same' } });
    expect(goalCellsFor(ex, [{}, { reps: '' }, {}], 8)[2].reps).toBe('—');
    const fin = buildDay({ id: 1, name: 'x', exercises: [finisher] }).exercises[0];
    expect(goalCellsFor(fin, [{ reps: 23 }, {}])).toEqual({ 0: { reps: 'AMRAP' }, 1: { reps: 46 } });
    expect(goalCellsFor(fin, [{ reps: '' }, {}])[1].reps).toBe('2×');
    expect(fin.sets.map((s) => s.groupHeader)).toEqual(['As many reps as possible', 'Aim for double the reps of the first set']);
  });

  it('rest-pause sets can each have their own reps (leg press 10 / 8 / 10)', () => {
    const rows = [['1', 10], ['2A', 8], ['2B', 0], ['3A', 10], ['3B', 0]].map(([setLabel, plannedReps], i) => ({ setNumber: i + 4, plannedReps, setLabel, setType: i ? 'rest_pause' : 'straight' }));
    const ex = buildDay({ id: 1, name: 'x', exercises: [{ name: 'Leg Press', technique: 'rest_pause', sets: rows }] }).exercises[0];
    const goals = goalCellsFor(ex, [{}, { reps: 6 }, {}, { reps: 7 }, {}], restPauseTarget(ex));
    expect(Object.values(goals).map((g) => g.reps)).toEqual([10, 8, 2, 10, 3]);
  });

  it('goal cells: the best earlier result for each set', () => {
    const ex = buildDay({ id: 1, name: 'x', exercises: [bench] }).exercises[0];
    const bests = { 'Barbell Bench Press': { 4: { weight: 185, reps: 9 }, 5: { weight: 185, reps: 7 }, 6: { weight: 175, reps: 4 } } };
    expect(goalCellsFor(ex, [], 8, bests)).toEqual({
      0: { weight: 185, reps: 9 }, 1: { weight: 185, reps: 7 }, 2: { weight: 175, reps: 4 }, // the B row's own best, not its A row's
    });
    // A set with no earlier result keeps the planned goal.
    expect(goalCellsFor(ex, [], 8, { 'Barbell Bench Press': { 4: { weight: 185, reps: 9 } } })[1]).toEqual({ reps: 8 });
    const fin = buildDay({ id: 1, name: 'x', exercises: [finisher] }).exercises[0];
    const finBests = { 'Leg Extension': { 1: { weight: 90, reps: 25 }, 2: { weight: 90, reps: 40 } } };
    // Finisher Set 2 follows Set 1: its goal until something is typed, then what was typed.
    expect(goalCellsFor(fin, [{}, {}], 8, finBests)).toEqual({ 0: { weight: 90, reps: 25 }, 1: { weight: 90, reps: 50 } });
    expect(goalCellsFor(fin, [{ weight: 95, reps: 26 }, {}], 8, finBests)).toEqual({ 0: { weight: 90, reps: 25 }, 1: { weight: 95, reps: 52 } });
    // Bodyweight: reps only.
    expect(goalCellsFor(fin, [], 8, { 'Leg Extension': { 1: { weight: 0, reps: 30 } } })[0]).toEqual({ reps: 30 });
  });

  it('Start Program opens the day after the last completed one', () => {
    const day = (templateId, name) => ({ templateId, name, exercises: [bench] });
    const weeks = { 1: { chest: day(1, 'Chest'), quads: day(3, 'Quads') }, 2: { chest: day(8, 'Chest') } };
    const at = (completed) => nextProgramDay(weeks, completed);
    expect(at([])).toMatchObject({ week: 1, day: 'chest', dayNumber: 1, label: 'Start Program' });
    expect(at([{ id: 1, templateId: 99, date: '2026-01-01' }])).toMatchObject({ label: 'Start Program' }); // some other workout
    expect(at([{ id: 1, templateId: 1, date: '2026-01-05' }])).toMatchObject({ week: 1, day: 'quads', dayNumber: 3, label: 'Resume Program' });
    expect(at([{ id: 2, templateId: 3, date: '2026-01-07' }, { id: 1, templateId: 1, date: '2026-01-05' }])).toMatchObject({ week: 2, day: 'chest', label: 'Resume Program' });
    expect(at([{ id: 3, templateId: 8, date: '2026-01-12' }])).toMatchObject({ week: 1, day: 'chest', label: 'Restart Program' });
    expect(nextProgramDay({}, [])).toBeNull();
    // A workout added to the calendar on its own doesn't move the program along.
    expect(at([{ id: 1, templateId: 8, date: '2026-01-12', singleWorkout: true }])).toMatchObject({ label: 'Start Program' });
  });

  it('completed before = every workout of every week, as part of the program', () => {
    const program = { id: 3, isFeatured: true, programDetails: { totalWeeks: 8 } };
    const templates = Array.from({ length: 56 }, (_, i) => ({ id: i + 1, programId: 3, sortOrder: i, isRest: i % 7 === 6, groupId: i % 7 === 6 ? null : 'wills_hypertrophy_chest' }));
    const all = templates.filter((t) => !t.isRest).map((t) => ({ templateId: t.id, date: '2026-01-05' }));
    expect(all).toHaveLength(48);
    expect(programCompletedBefore(program, templates, all)).toBe(true);
    expect(programCompletedBefore(program, templates, all.slice(1))).toBe(false);
    expect(programCompletedBefore(program, templates, [{ ...all[0], singleWorkout: true }, ...all.slice(1)])).toBe(false);
    expect(programCompletedBefore(program, templates.slice(0, 7), all)).toBe(false); // only Week 1 is built
    expect(programCompletedBefore({ ...program, isFeatured: false }, templates, all)).toBe(false);
    expect(programCompletedBefore(undefined, [], [])).toBe(false);
  });

  it('builds weeks from the featured program templates and counts complete weeks', () => {
    const programs = [{ id: 3, name: "Will's Hypertrophy Program (Phase One)", isFeatured: true, userId: null, programDetails: { totalWeeks: 8 } }];
    const keys = ['chest', 'bis_traps_rd', 'quads', 'tris_shoulders', 'back', 'hams'];
    const templates = keys.map((k, i) => ({ id: i + 1, programId: 3, sortOrder: i, groupId: `wills_hypertrophy_${k}`, name: `${k} (Week 1)`, exercises: [bench] }));
    templates.push({ id: 99, programId: 3, sortOrder: 6, isRest: true, name: 'Rest (Week 1)', exercises: [] });
    const built = buildFeaturedProgram(programs, templates);
    expect(built.program).toMatchObject({ totalWeeks: 8, builtWeeks: 1 });
    expect(Object.keys(built.weeks[1])).toEqual(['chest', 'bis-traps-rd', 'quads', 'tris-shoulders', 'back', 'hams']);
  });
});

describe('featuredSessionState', () => {
  const programs = [{ id: 3, isFeatured: true }, { id: 4, isFeatured: false }];
  const templates = [
    { id: 10, programId: 3, sortOrder: 8, groupId: 'wills_hypertrophy_bis_traps_rd' },
    { id: 11, programId: 3, sortOrder: 6, groupId: null, isRest: true },
    { id: 12, programId: 4, sortOrder: 0, groupId: 'wills_hypertrophy_chest' }, // a copy in someone's own program
  ];
  it('opens a scheduled featured day in the guided session, on its own date', () => {
    expect(featuredSessionState(10, '2026-12-30', templates, programs)).toEqual({ week: 2, day: 'bis-traps-rd', templateId: 10, date: '2026-12-30' });
  });
  it('leaves rest days, other programs and unknown workouts to the regular session', () => {
    for (const id of [11, 12, 99]) expect(featuredSessionState(id, '2026-12-30', templates, programs)).toBeNull();
  });
});

describe('restoring and editing logged sets', () => {
  const wu = { name: 'EZ Bar Curl', technique: 'warm_up_touch_up', sets: [1, 2].map((n) => ({ setNumber: n, plannedReps: 12, setType: 'warm_up' })) };
  const rp = { name: 'EZ Bar Curl', technique: 'rest_pause', sets: ['1', '2A', '2B', '3A', '3B'].map((setLabel, i) => ({ setNumber: i + 3, plannedReps: 8, setLabel, setType: i ? 'rest_pause' : 'straight' })) };
  const workout = buildDay({ id: 1, name: 'x', exercises: [wu, rp] });
  const row = (exerciseName, setNumber, weight, reps) => ({ exerciseName, setNumber, weight, reps, isCompleted: true });

  it('puts sets saved before the program changed on the matching rows, and keeps removed exercises', () => {
    // Saved when the curls were three straight sets and Chest Dips came first.
    const body = {
      entries: [row('Chest Dips', 1, 25, 8), row('EZ Bar Curl', 1, 45, 12), row('EZ Bar Curl', 3, 80, 8), row('EZ Bar Curl', 4, 85, 7), row('EZ Bar Curl', 5, 90, 6)],
      notes: { ex0: 'dips note', ex2: 'curl note' },
      workoutData: { exercises: [
        { name: 'Chest Dips', technique: 'working_sets', sets: [{ setNumber: 1 }] },
        { name: 'EZ Bar Curl', technique: 'warm_up_touch_up', sets: [{ setNumber: 1 }, { setNumber: 2 }] },
        { name: 'EZ Bar Curl', technique: 'rest_pause', sets: [{ setNumber: 3, setLabel: '1' }, { setNumber: 4, setLabel: '2' }, { setNumber: 5, setLabel: '3' }] },
      ] },
    };
    const r = restoreFromBody(workout, body);
    expect(r.entries.ex0[0]).toEqual({ weight: 45, reps: 12 });
    expect(r.entries.ex1.map((e) => e.weight)).toEqual([80, 85, '', 90, '']);
    expect([...r.done]).toEqual(['ex0-0', 'ex1-0', 'ex1-1', 'ex1-2', 'ex1-3', 'ex1-4']); // B rows go with their A row
    expect(r.notes).toEqual({ 'Chest Dips': 'dips note', ex1: 'curl note' });
    expect(r.leftover.entries).toEqual([body.entries[0]]);
    expect(r.leftover.exercises.map((e) => e.name)).toEqual(['Chest Dips']);
    expect(restoreFromBody(workout, {}).done.size).toBe(0);
    expect(restoreFromBody(workout, {}).entries.ex0[0]).toEqual({ weight: null, reps: null }); // still to fill in
  });

  it('carries a weight to later unchecked sets and its own B row only', () => {
    const rows = [100, 100, 80, 80].map((weight) => ({ weight }));
    const plain = rows.map(() => ({}));
    expect(carryWeight(rows, plain, 0, 105, (i) => i < 3).map((r) => r.weight)).toEqual([100, 100, 80, 105]);
    const sets = [{}, { subRow: true }, {}, { subRow: true }];
    expect(carryWeight(rows, sets, 0, 105, () => true).map((r) => r.weight)).toEqual([100, 105, 80, 80]);
    // A set with a different goal weight keeps its own, and so does its B row.
    const five = [{}, {}, {}, { subRow: true }, {}];
    const goals = [185, 185, 180, 999, undefined];
    const nulls = five.map(() => ({ weight: null }));
    expect(carryWeight(nulls, five, 0, 190, () => false, (i) => goals[i]).map((r) => r.weight)).toEqual([null, 190, null, null, 190]);
  });
});

describe('boxes filled in with their goals', () => {
  const guided = (ex) => buildDay({ id: 1, name: 'x', exercises: [ex] }).exercises[0];
  const fill = (ex, rows, bests = null) => filledRows(ex, rows, goalCellsFor(ex, rows, restPauseTarget(ex), bests)).map((r) => [r.weight, r.reps]);

  it('Week 1: the suggested reps, and no weight', () => {
    const ex = guided(bench);
    expect(fill(ex, [])).toEqual([['', 8], ['', 8], ['', '']]); // nothing to suggest for the B row yet
    expect(fill(ex, [{}, { weight: 180, reps: 6 }])).toEqual([['', 8], [180, 6], [180, 2]]);
    expect(fill(guided(finisher), [])).toEqual([['', ''], ['', '']]); // AMRAP isn't a number
  });

  it('Weeks 2–8: the best earlier weight and reps, unless typed over or cleared', () => {
    const ex = guided(bench);
    const bests = { 'Barbell Bench Press': { 4: { weight: 185, reps: 9 }, 5: { weight: 180, reps: 8 }, 6: { weight: 175, reps: 4 } } };
    expect(fill(ex, [], bests)).toEqual([[185, 9], [180, 8], [180, 4]]); // a B row is always at its A row's weight
    expect(fill(ex, [{ weight: 190, reps: '' }], bests)[0]).toEqual([190, '']);
  });

  it('cardio: the goal minutes', () => {
    const ex = guided({ name: 'Rowing Machine', technique: 'cardio', sets: [{ setNumber: 1, plannedReps: 15 }] });
    expect(filledRows(ex, [], goalCellsFor(ex, []))).toEqual([{ weight: '', reps: '', cardioMetric: 'time', cardioValue: 15 }]);
    expect(filledRows(ex, [{ cardioMetric: 'distance' }], goalCellsFor(ex, []))[0].cardioValue).toBeUndefined();
  });

  it('volume up, down or the same against the earlier result', () => {
    const best = { weight: 100, reps: 10 };
    expect(volumeTrend(105, 10, best)).toBe('up');
    expect(volumeTrend(100, 9, best)).toBe('down');
    expect(volumeTrend(125, 8, best)).toBeNull();
    expect(volumeTrend(0, 12, { weight: 0, reps: 10 })).toBe('up'); // bodyweight
    expect(volumeTrend(100, 9, undefined)).toBeNull();
  });
});
