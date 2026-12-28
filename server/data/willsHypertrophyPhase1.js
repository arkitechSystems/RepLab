// Will's Hypertrophy Program — Phase 1 (8 weeks), written once.
// Source: "Wills Hypertrophy Program.pdf" (repo root), with Will's two
// corrections (2026-12-21): the Biceps-day 10x10 is all DB Incline Curls, and
// Seated Abduction / Seated Adduction are 2 x 12 on both Quads and Hams day.
// Abs differ from the PDF (Will, 2026-12-27): Woodchoppers on Quads, Dragon Flags
// on Back, no Cable Crunches.
// Every day's warm-up is 12 / 6 / 2 (Will, 2026-12-27; the PDF has 15/8/2 for
// Quads, 8/4/2 for Dips and 6/3/1 for Nordic Curls).
//
// Used by scripts/rebuild-wills-hypertrophy.js (and initDb's seed). Every week
// is the same workout; Weeks 2–8 take their goals from the best result so far.
// Only Week 1 is built for now (Will reviews the look first).
//
// One exercise = one card in the guided Featured session. Each set becomes one
// template_exercises row:
//   r        planned (goal) reps — 0 when the goal is text or worked out live
//   type     set type (warm_up, touch_up, straight, rest_pause)
//   label    shown instead of the set number ('2A' / '2B' for rest-pause rows)
//   target   goal shown instead of a number ('AMRAP', 'Max', 'Match Set 1')
//   rest     rest after the set, in seconds (10x10 = 60, pull-ups = 30)
//   timer    countdown shown with the set (finisher set 2 = 120)
// A warm-up card and the working card that follows share the exercise name, so
// the working sets continue the set numbers (4, 5, 6 …) and show labels 1, 2, 3.
//
// `name` must match the exercise library (videos, PRs, history match by name).
// `how` is the "How This One Works" text (stored in exercise_description).

export const PROGRAM_NAME = "Will's Hypertrophy Program";
export const PROGRAM_DESCRIPTION =
  '8-week hypertrophy program (Phase 1). Six training days and one rest day a week: Chest, Biceps / Traps / Rear Delts, Quads, Triceps / Shoulders, Back, Hamstrings.';
export const PHASE = 'Phase 1';
export const TOTAL_WEEKS = 8;
export const BUILT_WEEKS = 1;

const warmUp = () => [
  { r: 12, type: 'warm_up' },
  { r: 6, type: 'warm_up' },
  { r: 2, type: 'touch_up', label: 'TU' },
];
// Working sets after a same-named warm-up card: labels 1..n.
const working = (reps, extra = {}) => reps.map((r, i) => ({ r, type: 'straight', label: String(i + 1), ...extra }));
const tenByTen = () => Array.from({ length: 10 }, () => ({ r: 10, type: 'straight', rest: 60 }));
const sets = (n, r, extra = {}) => Array.from({ length: n }, () => ({ r, type: 'straight', ...extra }));
const finisher = () => [
  { r: 0, type: 'straight', target: 'AMRAP' },
  { r: 0, type: 'straight', target: 'Match Set 1', timer: 120 },
];

// Touch-up, Pause reps and 5-second eccentric are the PDF's Key Terms, word for word.
const TOUCH_UP =
  'Set 3 is the touch-up: do 1–2 reps with a weight heavier than your working weight (roughly 85–90% of your 1-rep max), stopping well short of failure. The heavy load primes your nervous system (an effect called post-activation potentiation), so your working weight feels lighter.';

const HOW = {
  warmUp:
    `Two warm-up sets, then a touch-up. Warm up however your body needs first. Set 1 is light for 12 reps and set 2 is a bit heavier for 6. ${TOUCH_UP}`,
  tenByTen:
    'Ten sets of ten with exactly 60 seconds of rest. Your goal weight is 60% of your one-rep max. The rest timer starts as soon as you check off a set. Drop the weight slightly if your reps start to fall off. You can still edit the weight or reps on a set after checking it.',
  // `where` = that exercise's hardest point (top or bottom).
  pause: (where) => `Hold for 1–2 seconds at the hardest point of every rep. No bouncing. ${where}`,
  eccentric:
    'Lower the weight slowly for a full 5-second count on every rep.',
  finisher: (extra = '') =>
    `Finisher. Set 1: do as many reps as you can (AMRAP).${extra} Set 2: start the 2-minute clock and aim for double your Set 1 reps, taking short breaks as needed. For example, 10 reps in Set 1 means aiming for 20 in Set 2.`,
  thirty: ' Use a weight you could lift for about 30 reps when fresh.',
};

const RP_HOW =
  'Set 1 is a straight set. Sets 2 and 3 are rest-pause sets. For a rest-pause set, perform the first set to failure, and then rest for 10 seconds before performing a second set to failure to push out a few extra reps here.';

export const DAYS = [
  {
    key: 'chest',
    name: 'Chest',
    description: 'Bench warm-up and touch-up, bench with rest-pause sets, 10×10 incline press, pause-rep cable flyes, slow-eccentric pec deck, and a push-up finisher.',
    exercises: [
      { name: 'Barbell Bench Press', step: 'Warm-up', technique: 'warm_up_touch_up', how: HOW.warmUp, sets: warmUp() },
      {
        name: 'Barbell Bench Press', step: 'Rest-pause', technique: 'rest_pause', summary: '3 × 8 · sets 2–3 rest-pause', how: RP_HOW,
        sets: [
          { r: 8, type: 'straight', label: '1' },
          { r: 8, type: 'rest_pause', label: '2A' },
          { r: 0, type: 'rest_pause', label: '2B' },
          { r: 8, type: 'rest_pause', label: '3A' },
          { r: 0, type: 'rest_pause', label: '3B' },
        ],
      },
      { name: 'Incline Dumbbell Press', step: '10×10', technique: 'ten_by_ten', how: HOW.tenByTen, sets: tenByTen() },
      { name: 'Kneeling Single Arm Cable Flye', step: 'Pause', technique: 'pause_reps', how: HOW.pause('Pause at the top, with your hand in front of your upper chest. Kneel facing away from a low cable and sweep up.'), sets: sets(3, 12) },
      { name: 'Pec Deck Chest Flyes', step: '5s Ecc', technique: 'eccentric_5s', how: HOW.eccentric, sets: sets(3, 8) },
      { name: 'Pushups', step: 'Finisher', technique: 'finisher', how: HOW.finisher(' Bodyweight only.'), sets: finisher() },
      { name: 'Hanging Leg Raise', step: 'Abs', technique: 'abs', how: 'Lower abs. Hang from a bar and raise your legs with control — no swinging.', notes: 'Beginners: Lying Leg Raises.', sets: sets(3, 10) },
    ],
  },
  {
    key: 'bis-traps-rd',
    name: 'Biceps / Traps / Rear Delts',
    description: 'EZ bar curl warm-up and working sets, 10×10 incline curls, pause-rep shrugs, slow-eccentric rear delt flyes, a preacher curl finisher and 15 minutes on the rower.',
    exercises: [
      { name: 'EZ Bar Curl', step: 'Warm-up', technique: 'warm_up_touch_up', how: HOW.warmUp, sets: warmUp() },
      { name: 'EZ Bar Curl', step: '3×8', technique: 'working_sets', summary: '3 × 8', how: 'Three working sets of 8. Use the weight you primed with the touch-up and keep every rep strict — no swinging.', sets: working([8, 8, 8]) },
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
    description: 'Leg press warm-up and touch-up, leg press with rest-pause sets, 10×10 hack squats, pause-rep abductor / adductor superset, slow-eccentric Spanish squats, a leg extension finisher and woodchoppers.',
    exercises: [
      { name: 'Leg Press', step: 'Warm-up', technique: 'warm_up_touch_up', how: HOW.warmUp, sets: warmUp() },
      {
        name: 'Leg Press', step: 'Rest-pause', technique: 'rest_pause', summary: '10 / 8 / 10 · sets 2–3 rest-pause',
        how: `${RP_HOW} Use a full range of motion, and keep your lower back flat against the pad.`,
        sets: [
          { r: 10, type: 'straight', label: '1' },
          { r: 8, type: 'rest_pause', label: '2A' },
          { r: 0, type: 'rest_pause', label: '2B' },
          { r: 10, type: 'rest_pause', label: '3A' },
          { r: 0, type: 'rest_pause', label: '3B' },
        ],
      },
      { name: 'Hack Squat', step: '10×10', technique: 'ten_by_ten', how: HOW.tenByTen, sets: tenByTen() },
      { name: 'Seated Abduction Machine', step: 'Pause', technique: 'pause_reps', superset: 'A1', how: HOW.pause('Pause with your legs all the way apart. Superset: do a set of abduction, then a set of adduction, and repeat.'), sets: sets(2, 12) },
      { name: 'Seated Adduction Machine', step: 'Pause', technique: 'pause_reps', superset: 'A2', how: HOW.pause('Pause with your legs all the way together.'), sets: sets(2, 12) },
      { name: 'Spanish Squat', step: '5s Ecc', technique: 'eccentric_5s', how: HOW.eccentric, sets: sets(3, 8) },
      { name: 'Leg Extension', step: 'Finisher', technique: 'finisher', how: HOW.finisher(HOW.thirty), sets: finisher() },
      { name: 'Cable Woodchopper', step: 'Abs', technique: 'abs', how: 'Obliques: 12 reps each side. Rotate through your torso, not your arms.', notes: 'Beginners: Russian Twists.', sets: sets(3, 12) },
    ],
  },
  {
    key: 'tris-shoulders',
    name: 'Triceps / Shoulders',
    description: 'Dip warm-up and working sets, 10×10 DB skullcrushers, pause-rep DB shoulder press, slow-eccentric lateral raises, a cable pushdown finisher and 15 minutes on the StairMaster.',
    exercises: [
      {
        name: 'Chest Dips', step: 'Warm-up', technique: 'warm_up_touch_up',
        how: `Two warm-up sets, then a touch-up. Set 1: 12 bodyweight dips with a pause at the bottom. Set 2: add weight for 6. ${TOUCH_UP}`,
        sets: warmUp(),
      },
      { name: 'Chest Dips', step: 'Working', technique: 'working_sets', summary: '3 working sets · 8 / 12 / 12', how: 'Three working sets: 8 reps, then 12, then 12. Between sets, do weighted leg lifts or V-ups for your abs.', notes: 'Abs between sets: weighted leg lifts or V-ups.', sets: working([8, 12, 12]) },
      { name: 'Dumbbell Skullcrusher', step: '10×10', technique: 'ten_by_ten', how: HOW.tenByTen, sets: tenByTen() },
      { name: 'Dumbbell Shoulder Press', step: 'Pause', technique: 'pause_reps', how: HOW.pause('Pause at the bottom, with the dumbbells at shoulder height.'), sets: sets(3, 10) },
      { name: 'Dumbbell Lateral Raise', step: '5s Ecc', technique: 'eccentric_5s', how: HOW.eccentric, sets: sets(3, 8) },
      { name: 'Cable Tricep Pushdown', step: 'Finisher', technique: 'finisher', how: HOW.finisher(), sets: finisher() },
      { name: 'Stair Climber', step: 'Cardio', technique: 'cardio', how: 'StairMaster: 15 minutes at a steady, moderate pace. Don\'t lean on the rails.', sets: [{ r: 15, type: 'straight' }] },
    ],
  },
  {
    key: 'back',
    name: 'Back',
    description: 'Underhand pull-up warm-up and max sets, 10×10 seated cable rows, pause-rep straight-arm pulldowns, slow-eccentric chest-supported rows, a lat pulldown finisher and dragon flags.',
    exercises: [
      { name: 'Chin-Ups', step: 'Warm-up', technique: 'warm_up_touch_up', how: HOW.warmUp, sets: warmUp() },
      { name: 'Chin-Ups', step: 'Max', technique: 'working_sets', summary: '3 × max · 30 sec rest', how: 'Three sets of as many underhand pull-ups as you can, with only 30 seconds of rest — the timer starts when you check off a set. Add weight once you can do more than about 12.', sets: working([0, 0, 0], { target: 'Max', rest: 30 }) },
      { name: 'Seated Cable Row', step: '10×10', technique: 'ten_by_ten', how: HOW.tenByTen, sets: tenByTen() },
      { name: 'Cable Straight-Arm Pulldown', step: 'Pause', technique: 'pause_reps', how: HOW.pause('Pause at the bottom, with the bar at your thighs.'), sets: sets(3, 12) },
      { name: 'Chest-Supported Row', step: '5s Ecc', technique: 'eccentric_5s', how: HOW.eccentric, sets: sets(3, 8) },
      { name: 'Lat Pulldown', step: 'Finisher', technique: 'finisher', how: HOW.finisher(), sets: finisher() },
      { name: 'Dragon Flag', step: 'Abs', technique: 'abs', how: 'Lie on a bench and hold on behind your head. Lift your body in one straight line from your shoulders, then lower it slowly without bending at the hips.', notes: 'Beginners: Floor Crunches.', sets: sets(3, 5) },
    ],
  },
  {
    key: 'hams',
    name: 'Hamstrings',
    description: 'Nordic curl warm-up and working sets, 10×10 Romanian deadlifts, abductor / adductor superset, calf raises, a lying leg curl finisher and 15 easy minutes on the assault bike.',
    exercises: [
      { name: 'GHD Nordic Curl', step: 'Warm-up', technique: 'warm_up_touch_up', how: `Two bodyweight warm-up sets (12 reps, then 6), then a touch-up. Control the way down as slowly as you can. ${TOUCH_UP}`, sets: warmUp() },
      { name: 'GHD Nordic Curl', step: 'Working', technique: 'working_sets', summary: '3 × 10', how: 'Three working sets of 10. Lower yourself as slowly as you can and use your hands to catch yourself at the bottom if you need to.', sets: working([10, 10, 10]) },
      { name: 'Barbell Romanian Deadlift', step: '10×10', technique: 'ten_by_ten', how: HOW.tenByTen, sets: tenByTen() },
      { name: 'Seated Abduction Machine', step: 'Abd / Add', technique: 'superset', superset: 'A1', how: 'Superset: do a set of abduction, then a set of adduction, and repeat. 2 × 12 each way.', sets: sets(2, 12) },
      { name: 'Seated Adduction Machine', step: 'Abd / Add', technique: 'superset', superset: 'A2', how: '2 × 12, alternating with abduction.', sets: sets(2, 12) },
      { name: 'Standing Calf Raise', step: 'Calves', technique: 'calves', how: 'Three sets of 8. Pause for a second at the bottom stretch and squeeze hard at the top.', sets: sets(3, 8) },
      { name: 'Leg Curl', step: 'Finisher', technique: 'finisher', how: HOW.finisher(HOW.thirty), sets: finisher() },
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
