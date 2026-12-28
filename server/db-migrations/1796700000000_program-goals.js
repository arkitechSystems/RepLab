// Set-by-set goals for guided programs (Will's Hypertrophy Program, 2026-12-28).
//   single_workout       true = a workout added to the calendar on its own, not as
//                        part of its program: it uses regular goals and doesn't
//                        count toward the program's goals. Sessions copy it from
//                        their calendar day when they're created.
//   program_goal_modes   what a user repeating a program picked for their goals:
//                        'best' (best result per set, the default) or 'first'
//                        (what they did the first time they did that workout).
export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE schedule_days ADD COLUMN IF NOT EXISTS single_workout BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE sessions ADD COLUMN IF NOT EXISTS single_workout BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE TABLE IF NOT EXISTS program_goal_modes (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
      mode TEXT NOT NULL CHECK (mode IN ('best', 'first')),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, program_id)
    );
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS program_goal_modes;
    ALTER TABLE sessions DROP COLUMN IF EXISTS single_workout;
    ALTER TABLE schedule_days DROP COLUMN IF EXISTS single_workout;
  `);
};
