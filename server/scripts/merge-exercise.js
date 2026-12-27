// Merge a duplicate master-library exercise into the one to keep, then delete
// the duplicate. Workouts, logged sets, PRs and bookmarks move to the kept one.
// If both have a PR at the same weight in the same workout, the higher reps win
// (then the earlier date). All or nothing. The names must match the ids.
//
// Preview (default), then save with --apply (production needs Will's OK):
//   node --env-file=.env --env-file=.env.production-db scripts/merge-exercise.js 625 "DB Shoulder Press" 252 "Dumbbell Shoulder Press"

import pool from '../dbPool.js';
import { renameInSessionSnapshots } from '../exerciseSnapshots.js';

const APPLY = process.argv.includes('--apply');
const [dupArg, dupName, keepArg, keepName] = process.argv.slice(2).filter((a) => a !== '--apply');
const dup = Number(dupArg);
const keep = Number(keepArg);

let client;
try {
  if (!dup || !keep || dup === keep || !dupName || !keepName) {
    throw new Error('Usage: merge-exercise.js <duplicate id> "<its name>" <keep id> "<its name>" [--apply]');
  }
  client = await pool.connect();
  await client.query('BEGIN');
  const { rows } = await client.query(
    'SELECT * FROM exercises WHERE id = ANY($1) AND created_by IS NULL ORDER BY id FOR UPDATE', [[dup, keep]]
  );
  for (const [id, name] of [[dup, dupName], [keep, keepName]]) {
    const found = rows.find((r) => r.id === id);
    if (found?.name !== name) throw new Error(`Exercise ${id} is "${found?.name ?? '(not found)'}", expected "${name}"`);
  }
  console.log('Deleting (saved here in case it is needed again):', JSON.stringify(rows.find((r) => r.id === dup)));

  const run = async (label, sql, params) => console.log(`  ${label}: ${(await client.query(sql, params)).rowCount}`);
  await run('workout rows moved', 'UPDATE template_exercises SET exercise_id = $1, name = $2 WHERE exercise_id = $3', [keep, keepName, dup]);
  await run('logged sets moved', 'UPDATE session_entries SET exercise_id = $1, exercise_name = $2 WHERE exercise_id = $3', [keep, keepName, dup]);
  const same = 'a.user_id = b.user_id AND a.template_id IS NOT DISTINCT FROM b.template_id AND a.best_weight = b.best_weight';
  await run('kept PRs improved from the duplicate', `UPDATE personal_bests a SET best_reps = b.best_reps, achieved_at = b.achieved_at
     FROM personal_bests b WHERE a.exercise_id = $1 AND b.exercise_id = $2 AND ${same}
      AND (b.best_reps > a.best_reps OR (b.best_reps = a.best_reps AND b.achieved_at < a.achieved_at))`, [keep, dup]);
  await run('overlapping PRs dropped', `DELETE FROM personal_bests b USING personal_bests a
     WHERE a.exercise_id = $1 AND b.exercise_id = $2 AND ${same}`, [keep, dup]);
  await run('PRs moved', 'UPDATE personal_bests SET exercise_id = $1, exercise_name = $2 WHERE exercise_id = $3', [keep, keepName, dup]);
  await run('bookmarks copied', `INSERT INTO exercise_favorites (user_id, exercise_id)
     SELECT user_id, $1 FROM exercise_favorites WHERE exercise_id = $2 ON CONFLICT DO NOTHING`, [keep, dup]);
  await run('exercise deleted', 'DELETE FROM exercises WHERE id = $1', [dup]);
  console.log(`  past workout copies renamed: ${await renameInSessionSnapshots(client, dupName, keepName)}`);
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
