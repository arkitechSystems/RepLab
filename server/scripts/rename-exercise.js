// Rename a master-library exercise by id. Same updates as
// PUT /admin/exercise-library/rename/:id: the id, video and bookmarks stay, and
// the stored name follows in workouts, logged sets and PRs. All or nothing.
// The current name must match, so a wrong id can't rename the wrong exercise.
//
// Preview (default), then save with --apply (production needs Will's OK):
//   node --env-file=.env --env-file=.env.production-db scripts/rename-exercise.js 616 "Nordic Hamstring Curl" "GHD Nordic Curl"

import pool from '../dbPool.js';
import { renameInSessionSnapshots } from '../exerciseSnapshots.js';

const APPLY = process.argv.includes('--apply');
const [idArg, from, to] = process.argv.slice(2).filter((a) => a !== '--apply');
const id = Number(idArg);

let client;
try {
  if (!Number.isInteger(id) || !from || !to?.trim()) throw new Error('Usage: rename-exercise.js <id> "<current name>" "<new name>" [--apply]');
  client = await pool.connect();
  await client.query('BEGIN');
  const { rows: [ex] } = await client.query(
    'SELECT name FROM exercises WHERE id = $1 AND created_by IS NULL FOR UPDATE', [id]
  );
  if (ex?.name !== from) throw new Error(`Exercise ${id} is "${ex?.name ?? '(not found)'}", expected "${from}"`);
  console.log(`${id}: "${from}" → "${to.trim()}"`);
  for (const [table, sql] of [
    ['exercises', 'UPDATE exercises SET name = $1 WHERE id = $2'],
    ['template_exercises', 'UPDATE template_exercises SET name = $1 WHERE exercise_id = $2'],
    ['session_entries', 'UPDATE session_entries SET exercise_name = $1 WHERE exercise_id = $2'],
    ['personal_bests', 'UPDATE personal_bests SET exercise_name = $1 WHERE exercise_id = $2'],
  ]) {
    const r = await client.query(sql, [to.trim(), id]);
    console.log(`  ${table}: ${r.rowCount} rows`);
  }
  console.log(`  past workout copies: ${await renameInSessionSnapshots(client, from, to.trim())}`);
  await client.query(APPLY ? 'COMMIT' : 'ROLLBACK');
  console.log(APPLY ? 'Saved.' : 'Preview only, nothing saved. Add --apply to save.');
} catch (err) {
  await client?.query('ROLLBACK').catch(() => {});
  console.error('Nothing saved:', err.message);
  process.exitCode = 1;
} finally {
  client?.release();
  await pool.end();
}
