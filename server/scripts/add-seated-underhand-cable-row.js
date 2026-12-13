// One-off: add "Seated Underhand Cable Row" to the master library under the
// Back muscle group. Idempotent. Pass --dry-run to only check for look-alikes.

import pool from '../dbPool.js';

const NAME = 'Seated Underhand Cable Row';
const MUSCLE_GROUP = 'Back';
const TAGS = ['row', 'horizontal', 'cable', 'compound', 'seated', 'underhand'];
const DRY_RUN = process.argv.includes('--dry-run');

async function main() {
  console.log(` RepLab master library — add "${NAME}"${DRY_RUN ? ' (dry run)' : ''}\n`);

  const similar = await pool.query(
    `SELECT id, name, muscle_group, created_by FROM exercises
     WHERE name ILIKE '%cable%row%' AND (name ILIKE '%underhand%' OR name ILIKE '%supinated%' OR name ILIKE '%reverse%grip%')
     ORDER BY id`
  );
  console.log(`Look-alike rows: ${similar.rowCount}`);
  for (const r of similar.rows) {
    console.log(`  id=${r.id}  "${r.name}"  muscle_group=${r.muscle_group}  created_by=${r.created_by ?? 'master'}`);
  }

  const existing = await pool.query(
    `SELECT id, name, muscle_group FROM exercises
     WHERE LOWER(name) = LOWER($1) AND created_by IS NULL`,
    [NAME]
  );
  if (existing.rowCount) {
    const row = existing.rows[0];
    console.log(`\nRow already exists. No insert performed.`);
    console.log(`  id=${row.id}  name="${row.name}"  muscle_group="${row.muscle_group}"`);
    return;
  }
  if (DRY_RUN) { console.log('\nDry run: would insert.'); return; }

  const ins = await pool.query(
    `INSERT INTO exercises (name, muscle_group, tags, is_custom, created_by)
     VALUES ($1, $2, $3, FALSE, NULL)
     RETURNING id, name, muscle_group`,
    [NAME, MUSCLE_GROUP, TAGS]
  );
  const row = ins.rows[0];
  console.log(`\n✓ Inserted master-library exercise:`);
  console.log(`  id=${row.id}  name="${row.name}"  muscle_group="${row.muscle_group}"  tags=${JSON.stringify(TAGS)}`);
}

main()
  .catch((err) => { console.error('Fatal:', err); process.exitCode = 1; })
  .finally(async () => { try { await pool.end(); } catch {} });
