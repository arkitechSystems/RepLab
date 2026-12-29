// Report and Block for the RepLab Community (server/communityModeration.js).
//   community_blocks         one person blocked another. Hides each from the other,
//                            both ways, in the feed and in workout/program sharing.
//   community_reports        a user reported a feed item. owner_name and summary are
//                            what the reporter saw, kept in case it changes later.
//   community_removed_items  items an admin took out of the feed. Separate from the
//                            reports so an item stays removed if the reporter
//                            deletes their account.
//   users.community_suspended_at  set = removed from the Community altogether.
export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS community_suspended_at TIMESTAMPTZ;
    CREATE TABLE IF NOT EXISTS community_blocks (
      blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (blocker_id, blocked_id)
    );
    CREATE INDEX IF NOT EXISTS community_blocks_blocked ON community_blocks (blocked_id);
    CREATE TABLE IF NOT EXISTS community_reports (
      id SERIAL PRIMARY KEY,
      reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      item_type TEXT NOT NULL,
      item_id INTEGER NOT NULL,
      reason TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      owner_name TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'removed', 'suspended', 'dismissed')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ,
      UNIQUE (reporter_id, item_type, item_id)
    );
    CREATE INDEX IF NOT EXISTS community_reports_status ON community_reports (status, created_at);
    CREATE INDEX IF NOT EXISTS community_reports_owner ON community_reports (owner_user_id);
    CREATE TABLE IF NOT EXISTS community_removed_items (
      item_type TEXT NOT NULL,
      item_id INTEGER NOT NULL,
      owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      removed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (item_type, item_id)
    );
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS community_removed_items;
    DROP TABLE IF EXISTS community_reports;
    DROP TABLE IF EXISTS community_blocks;
    ALTER TABLE users DROP COLUMN IF EXISTS community_suspended_at;
  `);
};
