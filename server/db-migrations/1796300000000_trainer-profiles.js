// Trainer Central directory from the database (2026-12-04). The in-app
// Trainer Central page used to list a hard-coded trainer array
// (client/src/data/trainers.js); it now lists users whose role is 'trainer'
// (GET /trainers). This table holds the public profile shown there — edited
// by Will on /admin/trainers. A trainer with no row still appears, with
// defaults (title "RepLab Trainer", location "Online").
//
// One row per trainer, removed with the account (ON DELETE CASCADE).

export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS trainer_profiles (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      title TEXT,
      credentials TEXT,
      bio TEXT,
      tags TEXT[] NOT NULL DEFAULT '{}',
      location TEXT,
      accepting_clients BOOLEAN NOT NULL DEFAULT TRUE,
      featured BOOLEAN NOT NULL DEFAULT FALSE,
      photo TEXT,
      years TEXT,
      clients TEXT,
      rating NUMERIC(2,1),
      reviews INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
};

export const down = (pgm) => {
  pgm.sql(`DROP TABLE IF EXISTS trainer_profiles`);
};
