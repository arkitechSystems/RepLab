// One-off: rename the master-library exercise "Pec Deck" to "Pec Deck Chest Flyes".
// Same updates as PUT /admin/exercise-library/rename/:id: the exercise keeps its
// id (video, bookmarks), and the stored name follows in workouts, logged sets and
// PRs. "Reverse Pec Deck" and users' custom exercises are not touched.
// Stops without changes if the new name is already taken.
//
// Dry run (default; rolls back):
//   node --env-file=.env scripts/rename-pec-deck-to-pec-deck-chest-flyes.js
// Save:
//   node --env-file=.env scripts/rename-pec-deck-to-pec-deck-chest-flyes.js --apply
// Production (only with Will's OK): add --env-file=.env.production-db after --env-file=.env

import pool from '../dbPool.js';

const APPLY = process.argv.includes('--apply');
const FROM = 'Pec Deck';
const TO = 'Pec Deck Chest Flyes';

const host = (process.env.DATABASE_URL || '').replace(/^.*@/, '').replace(/\/.*$/, '');
console.log(`Database: ${host}  ${APPLY ? '(APPLY)' : '(DRY RUN — nothing is saved)'}`);

let client;
try {
  client = await pool.connect();
  await client.query('BEGIN');
  const { rows } = await client.query(
    `SELECT id, name FROM exercises
      WHERE created_by IS NULL AND LOWER(TRIM(name)) = ANY($1::text[])`,
    [[FROM.toLowerCase(), TO.toLowerCase()]]
  );
  const source = rows.find((r) => r.name.trim().toLowerCase() === FROM.toLowerCase());
  const taken = rows.find((r) => r.name.trim().toLowerCase() === TO.toLowerCase());
  if (!source || taken) {
    console.log(taken ? `"${TO}" already exists (id ${taken.id}).` : `"${FROM}" not found.`, 'No changes made.');
    if (source) process.exitCode = 1; // both exist: needs a merge, not a rename
    await client.query('ROLLBACK');
  } else {
    console.log(`id ${source.id}: "${source.name}" → "${TO}"`);
    for (const [label, sql] of [
      ['exercises', 'UPDATE exercises SET name = $1 WHERE id = $2'],
      ['template_exercises', 'UPDATE template_exercises SET name = $1 WHERE exercise_id = $2'],
      ['session_entries', 'UPDATE session_entries SET exercise_name = $1 WHERE exercise_id = $2'],
      ['personal_bests', 'UPDATE personal_bests SET exercise_name = $1 WHERE exercise_id = $2'],
    ]) {
      const r = await client.query(sql, [TO, source.id]);
      console.log(`  ${label}: ${r.rowCount} rows`);
    }
    await client.query(APPLY ? 'COMMIT' : 'ROLLBACK');
    console.log(APPLY ? 'Saved.' : 'Rolled back. Add --apply to save.');
  }
} catch (err) {
  await client?.query('ROLLBACK').catch(() => {});
  console.error('Failed, nothing saved:', err);
  process.exitCode = 1;
} finally {
  client?.release();
  await pool.end();
}
