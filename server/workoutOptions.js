// Workout / program options for the server-rendered builders (the /trainer
// "Create Program" page for a client). KEEP IN SYNC (docs/trainer-workout-
// template.md): these lists must equal the app's and the spreadsheet
// template's —
// - set types: client/src/components/ExerciseCard.jsx SET_TYPES, and
//   server/scripts/build-workout-template.mjs SET_TYPES;
// - program types: programs.program_type, labels as in
//   client/src/pages/Workouts.jsx TYPE_DISPLAY and build-workout-template.mjs
//   PROGRAM_TYPES ('other' = no type).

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

const SET_TYPE_VALUES = new Set(SET_TYPE_OPTIONS.map((t) => t.value));
const PROGRAM_TYPE_VALUES = new Set(PROGRAM_TYPE_OPTIONS.map((t) => t.value));

// Unknown / missing → 'straight' (Regular), like the app.
export function setTypeKey(value) {
  return SET_TYPE_VALUES.has(value) ? value : 'straight';
}

// Unknown / missing → 'other'.
export function programTypeKey(value) {
  return PROGRAM_TYPE_VALUES.has(value) ? value : 'other';
}
