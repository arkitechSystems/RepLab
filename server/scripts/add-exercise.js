// Add one exercise to the master library. Does nothing if the name is taken.
// Check for look-alikes first (spelling, hyphens). Production needs Will's OK.
//
// Preview (default), then save with --apply:
//   node --env-file=.env --env-file=.env.production-db scripts/add-exercise.js "Chest-Supported Bent Arm T's" Shoulders "rear delt,dumbbell"

import pool from '../dbPool.js';

const APPLY = process.argv.includes('--apply');
const [name, group, tagList = ''] = process.argv.slice(2).filter((a) => a !== '--apply').map((s) => s.trim());
const tags = tagList.split(',').map((t) => t.trim()).filter(Boolean);

try {
  if (!name || !group) throw new Error('Usage: add-exercise.js "<name>" <muscle group> "<tag,tag>" [--apply]');
  const known = await pool.query('SELECT 1 FROM exercises WHERE created_by IS NULL AND muscle_group = $1 LIMIT 1', [group]);
  if (!known.rowCount) throw new Error(`Unknown muscle group "${group}"`);
  const { rows: [taken] } = await pool.query(
    'SELECT id, name FROM exercises WHERE created_by IS NULL AND LOWER(name) = LOWER($1)', [name]
  );
  if (taken) {
    console.log(`Already exists: ${taken.id} "${taken.name}"`);
  } else if (!APPLY) {
    console.log(`Preview: would add "${name}" (${group}) [${tags.join(', ')}]. Add --apply to save.`);
  } else {
    const { rows: [ex] } = await pool.query(
      `INSERT INTO exercises (name, muscle_group, tags, is_custom, created_by)
       VALUES ($1, $2, $3, FALSE, NULL) RETURNING id, name, muscle_group`,
      [name, group, tags]
    );
    console.log(`Added: ${ex.id} "${ex.name}" (${ex.muscle_group})`);
  }
} catch (err) {
  console.error('Failed:', err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
