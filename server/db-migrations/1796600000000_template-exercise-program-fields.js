// Program row fields for guided programs (Will's Hypertrophy Program, 2026-12-21).
// All nullable; every other workout leaves them empty.
//   rest_seconds       rest after this set (60 for 10x10, 30 for pull-ups)
//   set_label          display label, e.g. '2A' / '2B' (rest-pause rows)
//   target_text        goal shown instead of a number: 'Fail', 'AMRAP', 'Max'
//   set_timer_seconds  countdown shown with the set (finisher = 120)
//   technique          exercise technique key (rest_pause, ten_by_ten, ...)
export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE template_exercises
      ADD COLUMN IF NOT EXISTS rest_seconds INTEGER,
      ADD COLUMN IF NOT EXISTS set_label TEXT,
      ADD COLUMN IF NOT EXISTS target_text TEXT,
      ADD COLUMN IF NOT EXISTS set_timer_seconds INTEGER,
      ADD COLUMN IF NOT EXISTS technique TEXT
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    ALTER TABLE template_exercises
      DROP COLUMN IF EXISTS rest_seconds,
      DROP COLUMN IF EXISTS set_label,
      DROP COLUMN IF EXISTS target_text,
      DROP COLUMN IF EXISTS set_timer_seconds,
      DROP COLUMN IF EXISTS technique
  `);
};
