// One-off: add "1-Arm Farmer's Carry" to the master library (Will, 2026-12-26).
// Same group and tags as Suitcase Carry, the same one-sided carry.
// Idempotent. Pass --dry-run to only show what would happen.

import pool from '../dbPool.js';

const NAME = "1-Arm Farmer's Carry";
const MUSCLE_GROUP = 'Core';
const TAGS = ['compound', 'carry', 'unilateral', 'anti-lateral', 'grip', 'dumbbell', 'kettlebell'];

try {
  const existing = await pool.query(
    'SELECT id FROM exercises WHERE LOWER(name) = LOWER($1) AND created_by IS NULL',
    [NAME]
  );
  if (existing.rowCount) {
    console.log(`Already exists: id=${existing.rows[0].id}`);
  } else if (process.argv.includes('--dry-run')) {
    console.log(`Dry run: would add "${NAME}" (${MUSCLE_GROUP})`);
  } else {
    const { rows } = await pool.query(
      `INSERT INTO exercises (name, muscle_group, tags, is_custom, created_by)
       VALUES ($1, $2, $3, FALSE, NULL) RETURNING id, name, muscle_group, tags`,
      [NAME, MUSCLE_GROUP, TAGS]
    );
    console.log('Added:', rows[0]);
  }
} catch (err) {
  console.error('Failed:', err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
