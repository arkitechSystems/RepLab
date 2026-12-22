// One-off: add the three Will's Hypertrophy Phase 1 exercises that weren't in
// the master library (Rear Delt Cable Fly, Spanish Squat, Dumbbell Skullcrusher).
// Idempotent. Pass --dry-run to only list look-alikes and what would be inserted.

import pool from '../dbPool.js';

const EXERCISES = [
  {
    name: 'Rear Delt Cable Fly',
    muscleGroup: 'Shoulders',
    tags: ['rear delt', 'fly', 'cable', 'isolation', 'pull'],
    lookAlike: '%rear%delt%|%reverse%fl%',
  },
  {
    name: 'Spanish Squat',
    muscleGroup: 'Quads',
    tags: ['squat', 'band', 'quad', 'knee-dominant', 'bodyweight'],
    lookAlike: '%spanish%',
  },
  {
    name: 'Dumbbell Skullcrusher',
    muscleGroup: 'Triceps',
    tags: ['triceps', 'extension', 'dumbbell', 'isolation', 'lying'],
    lookAlike: '%skull%',
  },
];
const DRY_RUN = process.argv.includes('--dry-run');

async function main() {
  console.log(` RepLab master library — add ${EXERCISES.length} exercises${DRY_RUN ? ' (dry run)' : ''}\n`);

  for (const ex of EXERCISES) {
    console.log(`── ${ex.name} (${ex.muscleGroup})`);
    const patterns = ex.lookAlike.split('|');
    const similar = await pool.query(
      `SELECT id, name, muscle_group, created_by FROM exercises
       WHERE name ILIKE ANY($1) ORDER BY id`,
      [patterns]
    );
    for (const r of similar.rows) {
      console.log(`   look-alike id=${r.id}  "${r.name}"  muscle_group=${r.muscle_group}  created_by=${r.created_by ?? 'master'}`);
    }

    const existing = await pool.query(
      `SELECT id, name FROM exercises WHERE LOWER(name) = LOWER($1) AND created_by IS NULL`,
      [ex.name]
    );
    if (existing.rowCount) {
      console.log(`   already exists: id=${existing.rows[0].id}. Skipped.\n`);
      continue;
    }
    if (DRY_RUN) { console.log('   dry run: would insert.\n'); continue; }

    const ins = await pool.query(
      `INSERT INTO exercises (name, muscle_group, tags, is_custom, created_by)
       VALUES ($1, $2, $3, FALSE, NULL)
       RETURNING id`,
      [ex.name, ex.muscleGroup, ex.tags]
    );
    console.log(`   ✓ inserted id=${ins.rows[0].id}\n`);
  }
}

main()
  .catch((err) => { console.error('Fatal:', err); process.exitCode = 1; })
  .finally(async () => { try { await pool.end(); } catch {} });
