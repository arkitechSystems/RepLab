// Trainer applications record the training types the applicant picked
// (Fitness / Nutrition — server/trainerTypes.js), 2026-12-05. Approving the
// application copies them into trainer_profiles.tags, which Trainer Central's
// filter pills match on. Applications made before this have none.

export const up = (pgm) => {
  pgm.sql(`ALTER TABLE trainer_applications ADD COLUMN IF NOT EXISTS specialties TEXT[] NOT NULL DEFAULT '{}'`);
};

export const down = (pgm) => {
  pgm.sql(`ALTER TABLE trainer_applications DROP COLUMN IF EXISTS specialties`);
};
