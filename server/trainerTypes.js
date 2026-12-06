// Training types a trainer picks when applying (Trainer Central's filter
// pills). Keep in step with TRAINER_TYPES in client/src/components/trainerUi.jsx.
// Approving an application copies the picks into trainer_profiles.tags, which
// the pills filter on.
export const TRAINER_TYPES = ['Fitness', 'Nutrition'];

// Allowed types from any input (array, a single string, or a form field),
// de-duplicated and in TRAINER_TYPES order.
export function cleanTrainerTypes(value) {
  const list = Array.isArray(value) ? value : value == null ? [] : [value];
  const picked = new Set(list.map((x) => String(x).trim()));
  return TRAINER_TYPES.filter((t) => picked.has(t));
}
