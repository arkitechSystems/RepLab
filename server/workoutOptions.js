// Workout / program options for the server-rendered builders (the /trainer
// "Create Program" page for a client). KEEP IN SYNC (docs/trainer-workout-
// template.md): these lists must equal the app's and the spreadsheet
// template's —
// (server/scripts/build-workout-template.mjs imports these lists)
// - set types: client/src/components/ExerciseCard.jsx SET_TYPES;
// - program types: programs.program_type, labels as in
//   client/src/pages/Workouts.jsx TYPE_DISPLAY ('other' = no type);
// - techniques: client/src/utils/featuredProgram.js SECTION_TITLE, minus
//   'superset' (that's the superset letter). tests/trainerClients.test.js checks it.

export const SET_TYPE_OPTIONS = [
  { value: 'straight', label: 'Regular' },
  { value: 'warm_up', label: 'Warm Up' },
  { value: 'touch_up', label: 'Touch Up' },
  { value: 'drop', label: 'Drop Set' },
  { value: 'rest_pause', label: 'Rest Pause' },
  { value: 'superset', label: 'Super Set' },
  { value: 'alternating', label: 'Alternating Set' },
  { value: 'pre_exhaust', label: 'Pre-Exhaust' },
];

export const PROGRAM_TYPE_OPTIONS = [
  { value: 'hypertrophy', label: 'Hypertrophy' },
  { value: 'strength', label: 'Strength' },
  { value: 'hybrid', label: 'Hybrid' },
  { value: 'conditioning', label: 'Conditioning' },
  { value: 'strength_conditioning', label: 'Shred' },
  { value: 'hypertrophy_strength', label: 'Hypertrophy & Strength' },
  { value: 'glute_focused', label: 'Glute-Focused' },
  { value: 'other', label: 'Other' },
];

// template_exercises.technique: the divider shown above the exercise's first set.
export const TECHNIQUE_OPTIONS = [
  { value: 'warm_up_touch_up', label: 'Warm Up' },
  { value: 'rest_pause', label: 'Rest Pause' },
  { value: 'working_sets', label: 'Working Sets' },
  { value: 'ten_by_ten', label: '10 Sets of 10' },
  { value: 'pause_reps', label: 'Pause Reps' },
  { value: 'eccentric_5s', label: '5-Second Eccentric' },
  { value: 'finisher', label: 'Finisher' },
  { value: 'calves', label: 'Calves' },
  { value: 'abs', label: 'Abs' },
  { value: 'cardio', label: 'Cardio' },
];

// Limits for the optional set fields (sheet, web page and API).
export const MAX_GOAL_TEXT = 12;      // target_text: 'AMRAP', 'Fail', '30–45s'
export const MAX_SET_LABEL = 4;       // set_label: '2A'
export const MAX_REST_SECONDS = 600;  // rest_seconds
export const MAX_TIMER_SECONDS = 3600; // set_timer_seconds

const TECHNIQUE_VALUES = new Set(TECHNIQUE_OPTIONS.map((t) => t.value));
const SET_TYPE_VALUES = new Set(SET_TYPE_OPTIONS.map((t) => t.value));
const PROGRAM_TYPE_VALUES = new Set(PROGRAM_TYPE_OPTIONS.map((t) => t.value));

// Unknown / missing → 'straight' (Regular), like the app.
export function setTypeKey(value) {
  return SET_TYPE_VALUES.has(value) ? value : 'straight';
}

// Unknown / missing → null (no technique).
export function techniqueKey(value) {
  return TECHNIQUE_VALUES.has(value) ? value : null;
}

// Unknown / missing → 'other'.
export function programTypeKey(value) {
  return PROGRAM_TYPE_VALUES.has(value) ? value : 'other';
}
