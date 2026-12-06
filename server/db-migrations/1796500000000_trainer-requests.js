// "Request to train" (2026-12-06): a user asks a trainer from Trainer Central
// (list card or profile); the trainer accepts or declines on the /trainer
// dashboard's My Clients page. Accepting adds the trainer_clients row the
// dashboard's "Add a Client" already creates. server/trainerRequests.js.
//
// status: pending | accepted | declined | cancelled. At most one pending
// request per client/trainer pair; older answered ones stay as history.

export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS trainer_requests (
      id SERIAL PRIMARY KEY,
      client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      trainer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      message TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      responded_at TIMESTAMPTZ
    )
  `);
  pgm.sql(`CREATE UNIQUE INDEX IF NOT EXISTS trainer_requests_one_pending
           ON trainer_requests (client_id, trainer_id) WHERE status = 'pending'`);
  pgm.sql(`CREATE INDEX IF NOT EXISTS trainer_requests_trainer_pending
           ON trainer_requests (trainer_id) WHERE status = 'pending'`);
};

export const down = (pgm) => {
  pgm.sql(`DROP TABLE IF EXISTS trainer_requests`);
};
