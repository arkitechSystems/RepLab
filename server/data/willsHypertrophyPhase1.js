// Will's Hypertrophy Program — Phase 1 (8 weeks), written once.
// Source: "Wills Hypertrophy Program Phase 1.pdf" (repo root), checked line by line
// 2026-12-27. Every day has the same template: 12 / 6 / 2 warm-up and touch-up,
// 3 x 8 with sets 2-3 rest-pause, 10x10, pause reps, 5-second eccentric, finisher,
// then abs or cardio. The one exception is Calf Raises instead of the eccentric
// exercise on Hamstrings / Calves.
// The PDF was updated to match this file on 2026-12-28 (exercise names, rest-pause
// 2A/2B, abduction / adduction superset, calf raises as straight sets). Change both together.
// The app's Download PDF button serves server/downloads/whp1.pdf, a copy of that PDF.
//
// Used by scripts/rebuild-wills-hypertrophy.js (and initDb's seed). Every week
// is the same workout; Weeks 2–8 take their goals from the best result so far.
//
// One exercise = one card in the guided Featured session. Each set becomes one
// template_exercises row:
//   r        planned (goal) reps — 0 when the goal is text or worked out live
//   type     set type (warm_up, touch_up, straight, rest_pause)
//   label    shown instead of the set number ('2A' / '2B' for rest-pause rows)
//   target   goal shown instead of a number ('AMRAP', '30–45s', 'Match Set 1')
//   rest     rest after the set, in seconds (10x10 = 60)
//   timer    countdown shown with the set (finisher set 2 = 120)
// A warm-up card and the working card that follows share the exercise name, so
// the working sets continue the set numbers (4, 5, 6 …) and show labels 1, 2, 3.
//
// `name` must match the exercise library (videos, PRs, history match by name).
// `how` is the "How This One Works" text (stored in exercise_description).

export const PROGRAM_NAME = "Will's Hypertrophy Program (Phase One)";
// Its name before 2026-12-28: databases that haven't been rebuilt since still use it.
export const PREVIOUS_PROGRAM_NAME = "Will's Hypertrophy Program";
export const PROGRAM_DESCRIPTION =
  '8-week hypertrophy program (Phase 1). Six training days and one rest day a week: Chest, Biceps / Traps / Rear Delts, Quads, Triceps / Shoulders, Back, Hamstrings / Calves.';
export const PHASE = 'Phase 1';
export const TOTAL_WEEKS = 8;
export const BUILT_WEEKS = 8;

const warmUp = () => [
  { r: 12, type: 'warm_up' },
  { r: 6, type: 'warm_up' },
  { r: 2, type: 'touch_up', label: 'TU' },
];
// 3 x 8 after a same-named warm-up card: set 1 straight, sets 2 and 3 rest-pause.
const restPause = () => [
  { r: 8, type: 'straight', label: '1' },
  { r: 8, type: 'rest_pause', label: '2A' },
  { r: 0, type: 'rest_pause', label: '2B' },
  { r: 8, type: 'rest_pause', label: '3A' },
  { r: 0, type: 'rest_pause', label: '3B' },
];
const RP_SUMMARY = '3 × 8 · sets 2–3 rest-pause';
const tenByTen = () => Array.from({ length: 10 }, () => ({ r: 10, type: 'straight', rest: 60 }));
const sets = (n, r, extra = {}) => Array.from({ length: n }, () => ({ r, type: 'straight', ...extra }));
const finisher = () => [
  { r: 0, type: 'straight', target: 'AMRAP' },
  { r: 0, type: 'straight', target: 'Match Set 1', timer: 120 },
];

// Touch-up and 5-second eccentric are the PDF's Key Terms, word for word.
const TOUCH_UP =
  'Set 3 is the touch-up: do 1–2 reps with a weight heavier than your working weight (roughly 85–90% of your 1-rep max), stopping well short of failure. The heavy load primes your nervous system (an effect called post-activation potentiation), so your working weight feels lighter.';

const HOW = {
  warmUp:
    `Two warm-up sets, then a touch-up. Warm up however your body needs first. Set 1 is light for 12 reps and set 2 is a bit heavier for 6. ${TOUCH_UP}`,
  tenByTen:
    'Ten sets of ten with exactly 60 seconds of rest. Your goal weight is 60% of your one-rep max. The rest timer starts as soon as you check off a set. Drop the weight slightly if your reps start to fall off. You can still edit the weight or reps on a set after checking it.',
  // `where` = the spot the PDF's notes call out (top, bottom, middle or outside).
  pause: (where) => `Hold for 1 full second on every rep. No bouncing. ${where}`,
  eccentric:
    'Lower the weight slowly for a full 5-second count on every rep.',
  finisher: (extra = '') =>
    `Finisher. Set 1: do as many reps as you can (AMRAP).${extra} Set 2: start the 2-minute clock and aim for double your Set 1 reps, taking short breaks as needed. For example, 10 reps in Set 1 means aiming for 20 in Set 2.`,
  thirty: ' Use a weight you could lift for about 30 reps when fresh.',
};

const RP_HOW =
  'Set 1 is a straight set. Sets 2 and 3 are rest-pause sets. For a rest-pause set, perform the first set to failure, and then rest for 10–15 seconds before performing a second set to failure to push out a few extra reps here.';

export const DAYS = [
  {
    key: 'chest',
    name: 'Chest',
    description: 'Bench warm-up and touch-up, bench with rest-pause sets, 10×10 incline press, pause-rep cable flyes, slow-eccentric pec deck, and a push-up finisher.',
    exercises: [
      { name: 'Barbell Bench Press', step: 'Warm-up', technique: 'warm_up_touch_up', how: HOW.warmUp, sets: warmUp() },
      {
        name: 'Barbell Bench Press', step: 'Rest-pause', technique: 'rest_pause', summary: RP_SUMMARY, how: RP_HOW,
        sets: restPause(),
      },
      { name: 'Incline Dumbbell Press', step: '10×10', technique: 'ten_by_ten', how: HOW.tenByTen, sets: tenByTen() },
      { name: 'Kneeling Single Arm Cable Flye', step: 'Pause', technique: 'pause_reps', how: HOW.pause('Pause at the top, with your hand in front of your upper chest. Kneel facing away from a low cable and sweep up.'), sets: sets(3, 12) },
      { name: 'Pec Deck Chest Flyes', step: '5s Ecc', technique: 'eccentric_5s', how: HOW.eccentric, sets: sets(3, 8) },
      { name: 'Pushups', step: 'Finisher', technique: 'finisher', how: HOW.finisher(' Bodyweight only.'), sets: finisher() },
      { name: 'Hanging Leg Raise', step: 'Abs', technique: 'abs', how: 'Lower abs. Hang from a bar and raise your legs with control — no swinging.', notes: 'Beginners: Hanging Knee Raises.', sets: sets(3, 10) },
    ],
  },
  {
    key: 'bis-traps-rd',
    name: 'Biceps / Traps / Rear Delts',
    description: 'EZ bar curl warm-up and touch-up, curls with rest-pause sets, 10×10 incline curls, pause-rep shrugs, slow-eccentric rear delt flyes, a preacher curl finisher and 15 minutes on the rower.',
    exercises: [
      { name: 'EZ Bar Curl', step: 'Warm-up', technique: 'warm_up_touch_up', how: HOW.warmUp, sets: warmUp() },
      { name: 'EZ Bar Curl', step: 'Rest-pause', technique: 'rest_pause', summary: RP_SUMMARY, how: `${RP_HOW} Keep every rep strict, with no swinging.`, sets: restPause() },
      { name: 'Incline Dumbbell Curl', step: '10×10', technique: 'ten_by_ten', how: HOW.tenByTen, sets: tenByTen() },
      { name: 'Barbell Shrug', step: 'Pause', technique: 'pause_reps', how: HOW.pause('Pause at the top, with your shoulders as high as they go.'), sets: sets(3, 12) },
      { name: 'Rear Delt Cable Fly', step: '5s Ecc', technique: 'eccentric_5s', how: HOW.eccentric, sets: sets(3, 8) },
      { name: 'Preacher Curl Machine', step: 'Finisher', technique: 'finisher', how: HOW.finisher(), sets: finisher() },
      { name: 'Rowing Machine', step: 'Cardio', technique: 'cardio', how: 'Rower: 15 minutes at a steady, moderate pace (about 22–26 strokes per minute).', sets: [{ r: 15, type: 'straight' }] },
    ],
  },
  {
    key: 'quads',
    name: 'Quads',
    description: 'Leg press warm-up and touch-up, leg press with rest-pause sets, 10×10 hack squats, pause-rep abductor / adductor superset, slow-eccentric Spanish squats, a leg extension finisher and heavy suitcase carries.',
    exercises: [
      { name: 'Leg Press', step: 'Warm-up', technique: 'warm_up_touch_up', how: HOW.warmUp, sets: warmUp() },
      {
        name: 'Leg Press', step: 'Rest-pause', technique: 'rest_pause', summary: RP_SUMMARY,
        how: `${RP_HOW} Use a full range of motion, and keep your lower back flat against the pad.`,
        sets: restPause(),
      },
      { name: 'Hack Squat', step: '10×10', technique: 'ten_by_ten', how: HOW.tenByTen, sets: tenByTen() },
      { name: 'Seated Abduction Machine', step: 'Pause', technique: 'pause_reps', superset: 'A1', how: HOW.pause('Pause at the outside, with your legs all the way apart. Superset: do a set of abduction, then a set of adduction, and repeat.'), sets: sets(2, 12) },
      { name: 'Seated Adduction Machine', step: 'Pause', technique: 'pause_reps', superset: 'A2', how: HOW.pause('Pause at the middle, with your legs all the way together.'), sets: sets(2, 12) },
      { name: 'Spanish Squat', step: '5s Ecc', technique: 'eccentric_5s', how: HOW.eccentric, sets: sets(3, 8) },
      { name: 'Leg Extension', step: 'Finisher', technique: 'finisher', how: HOW.finisher(HOW.thirty), sets: finisher() },
      { name: 'Suitcase Carry', step: 'Abs', technique: 'abs', summary: '3 × 30–45 sec each side', how: 'Heavy suitcase carry: hold one heavy weight at your side and walk for 30–45 seconds, then switch sides. Stand tall, don\'t lean. Enter your seconds in the reps box.', sets: sets(3, 0, { target: '30–45s' }) },
    ],
  },
  {
    key: 'tris-shoulders',
    name: 'Triceps / Shoulders',
    description: 'Upright dip warm-up and touch-up, dips with rest-pause sets, 10×10 DB skullcrushers, pause-rep DB shoulder press, slow-eccentric lateral raises, a cable pushdown finisher and 15 minutes on the StairMaster.',
    exercises: [
      {
        name: 'Upright Dips', step: 'Warm-up', technique: 'warm_up_touch_up',
        how: `Two warm-up sets, then a touch-up. Set 1: 12 bodyweight dips, upright, with a pause at the bottom. Set 2: add weight for 6. ${TOUCH_UP}`,
        sets: warmUp(),
      },
      { name: 'Upright Dips', step: 'Rest-pause', technique: 'rest_pause', summary: RP_SUMMARY, how: RP_HOW, sets: restPause() },
      { name: 'Dumbbell Skullcrusher', step: '10×10', technique: 'ten_by_ten', how: HOW.tenByTen, sets: tenByTen() },
      { name: 'Dumbbell Shoulder Press', step: 'Pause', technique: 'pause_reps', how: HOW.pause('Pause at the bottom, with the dumbbells at shoulder height.'), sets: sets(3, 12) },
      { name: 'Dumbbell Lateral Raise', step: '5s Ecc', technique: 'eccentric_5s', how: HOW.eccentric, sets: sets(3, 8) },
      { name: 'Cable Tricep Pushdown', step: 'Finisher', technique: 'finisher', how: HOW.finisher(), sets: finisher() },
      { name: 'Stair Master', step: 'Cardio', technique: 'cardio', how: 'StairMaster: 15 minutes at a steady, moderate pace. Don\'t lean on the rails.', sets: [{ r: 15, type: 'straight' }] },
    ],
  },
  {
    key: 'back',
    name: 'Back',
    description: 'Underhand pull-up warm-up and touch-up, pull-ups with rest-pause sets, 10×10 seated cable rows, pause-rep straight-arm pulldowns, slow-eccentric chest-supported DB rows, a lat pulldown finisher and dragon flags.',
    exercises: [
      { name: 'Chin-Ups', step: 'Warm-up', technique: 'warm_up_touch_up', how: HOW.warmUp, sets: warmUp() },
      { name: 'Chin-Ups', step: 'Rest-pause', technique: 'rest_pause', summary: RP_SUMMARY, how: `${RP_HOW} Use an underhand grip.`, sets: restPause() },
      { name: 'Seated Cable Row', step: '10×10', technique: 'ten_by_ten', how: HOW.tenByTen, sets: tenByTen() },
      { name: 'Cable Straight-Arm Pulldown', step: 'Pause', technique: 'pause_reps', how: HOW.pause('Pause at the top, with your arms stretched out in front of you.'), sets: sets(3, 12) },
      { name: 'Chest-Supported DB Row', step: '5s Ecc', technique: 'eccentric_5s', how: HOW.eccentric, sets: sets(3, 8) },
      { name: 'Cable Lat Pulldown', step: 'Finisher', technique: 'finisher', how: HOW.finisher(), sets: finisher() },
      { name: 'Dragon Flag', step: 'Abs', technique: 'abs', how: 'Lie on a bench and hold on behind your head. Lift your body in one straight line from your shoulders, then lower it slowly without bending at the hips.', notes: 'Beginners: Lying Leg Lifts.', sets: sets(3, 5) },
    ],
  },
  {
    key: 'hams',
    name: 'Hamstrings / Calves',
    description: 'Nordic curl warm-up and touch-up, Nordic curls with rest-pause sets, 10×10 Romanian deadlifts, pause-rep abductor / adductor superset, calf raises, a lying leg curl finisher and 15 easy minutes on the assault bike.',
    exercises: [
      { name: 'GHD Nordic Curl', step: 'Warm-up', technique: 'warm_up_touch_up', how: `Two bodyweight warm-up sets (12 reps, then 6), then a touch-up. Control the way down as slowly as you can. ${TOUCH_UP}`, sets: warmUp() },
      { name: 'GHD Nordic Curl', step: 'Rest-pause', technique: 'rest_pause', summary: RP_SUMMARY, how: `${RP_HOW} Lower yourself as slowly as you can, and use your hands to catch yourself at the bottom if you need to.`, sets: restPause() },
      { name: 'Barbell Romanian Deadlift', step: '10×10', technique: 'ten_by_ten', how: HOW.tenByTen, sets: tenByTen() },
      { name: 'Seated Abduction Machine', step: 'Pause', technique: 'pause_reps', superset: 'A1', how: HOW.pause('Pause at the outside, with your legs all the way apart. Superset: do a set of abduction, then a set of adduction, and repeat.'), sets: sets(2, 12) },
      { name: 'Seated Adduction Machine', step: 'Pause', technique: 'pause_reps', superset: 'A2', how: HOW.pause('Pause at the middle, with your legs all the way together.'), sets: sets(2, 12) },
      { name: 'Standing Calf Raise', step: 'Calves', technique: 'calves', how: 'Three straight sets of 8.', sets: sets(3, 8) },
      { name: 'Lying Leg Curl', step: 'Finisher', technique: 'finisher', how: HOW.finisher(HOW.thirty), sets: finisher() },
      { name: 'Assault/Air Bike', step: 'Cardio', technique: 'cardio', how: 'Assault Bike: 15 minutes at an easy, steady pace (you can still talk) to flush out leg soreness.', sets: [{ r: 15, type: 'straight' }] },
    ],
  },
];

export const PROGRAM_DETAILS = {
  phase: PHASE,
  totalWeeks: TOTAL_WEEKS,
  builtWeeks: BUILT_WEEKS,
  startWeekday: 1, // Day 1 = Monday
  guided: true,
};

// Template rows for one day: [{ name, setNumber, plannedReps, setType, sortOrder, ... }]
export function rowsForDay(day) {
  const rows = [];
  const nextSetNumber = new Map();
  day.exercises.forEach((ex, sortOrder) => {
    ex.sets.forEach((s) => {
      const n = (nextSetNumber.get(ex.name) || 0) + 1;
      nextSetNumber.set(ex.name, n);
      rows.push({
        name: ex.name,
        setNumber: n,
        plannedReps: s.r,
        setType: s.type,
        sortOrder,
        exerciseDescription: ex.how || '',
        programNotes: ex.notes || '',
        supersetLabel: ex.superset || null,
        technique: ex.technique || null,
        setLabel: s.label || null,
        targetText: s.target || null,
        restSeconds: s.rest ?? null,
        setTimerSeconds: s.timer ?? null,
        repRange: ex.summary || '',
      });
    });
  });
  return rows;
}
