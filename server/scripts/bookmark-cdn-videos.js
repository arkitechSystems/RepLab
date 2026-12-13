// Bookmark (save) every exercise that has a RepLab CDN video for Will's own
// account (username "Wmartin", id 37 — exact case: id 58 "wmartin" is a
// different account), so his Saved exercises list = what he has
// already recorded. Re-run after every CDN video is linked (rule in CLAUDE.md).
// Idempotent: existing bookmarks are left alone, nothing is ever un-bookmarked.
// Pass --dry-run to only list what would be added.

import pool from '../dbPool.js';

const USERNAME = 'Wmartin';
const DRY_RUN = process.argv.includes('--dry-run');

async function main() {
  console.log(` Bookmark CDN-video exercises for ${USERNAME}${DRY_RUN ? ' (dry run)' : ''}\n`);

  const users = await pool.query(
    'SELECT id, username, first_name FROM users WHERE username = $1',
    [USERNAME]
  );
  if (users.rowCount !== 1) {
    throw new Error(`Expected exactly 1 user "${USERNAME}", found ${users.rowCount}`);
  }
  const user = users.rows[0];
  console.log(`User: id=${user.id} username=${user.username} (${user.first_name || ''})`);

  // A CDN video is stored as a full URL in exercises.video_id (YouTube = bare ID).
  const { rows } = await pool.query(
    `SELECT e.id, e.name, e.video_id, (f.exercise_id IS NOT NULL) AS saved
     FROM exercises e
     LEFT JOIN exercise_favorites f ON f.exercise_id = e.id AND f.user_id = $1
     WHERE e.video_id ILIKE '%replab-media.%'
     ORDER BY e.name`,
    [user.id]
  );
  console.log(`Exercises with a CDN video: ${rows.length}\n`);

  let added = 0;
  for (const r of rows) {
    if (r.saved) { console.log(`  already saved  ${r.id}  ${r.name}`); continue; }
    if (!DRY_RUN) {
      await pool.query(
        `INSERT INTO exercise_favorites (user_id, exercise_id) VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [user.id, r.id]
      );
    }
    added++;
    console.log(`  ${DRY_RUN ? 'would save' : 'saved     '}  ${r.id}  ${r.name}`);
  }
  console.log(`\n${DRY_RUN ? 'Would add' : 'Added'} ${added} bookmark(s).`);
}

main()
  .catch((err) => { console.error('Fatal:', err.message); process.exitCode = 1; })
  .finally(async () => { try { await pool.end(); } catch {} });
