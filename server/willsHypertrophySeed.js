// Builds Will's Hypertrophy Program (Featured) in the database from
// data/willsHypertrophyPhase1.js. Used by initDb (fresh databases) and by
// scripts/rebuild-wills-hypertrophy.js (existing ones, with --dry-run).

import {
  PROGRAM_NAME, PREVIOUS_PROGRAM_NAME, PROGRAM_DESCRIPTION, PHASE, BUILT_WEEKS, DAYS, PROGRAM_DETAILS, rowsForDay,
} from './data/willsHypertrophyPhase1.js';

const groupIdFor = (dayKey) => `wills_hypertrophy_${dayKey.replace(/-/g, '_')}`;
const COLS = [
  'template_id', 'name', 'set_number', 'planned_reps', 'suggested_weight', 'sort_order', 'set_type',
  'rep_range', 'exercise_description', 'program_notes', 'superset_label',
  'technique', 'set_label', 'target_text', 'rest_seconds', 'set_timer_seconds', 'exercise_id',
];

// The templates one built program week needs, in order (6 days + Rest).
function weekSlots(week) {
  const suffix = ` (Week ${week})`;
  const slots = DAYS.map((day, i) => ({
    sortOrder: (week - 1) * 7 + i,
    name: `${day.name}${suffix}`,
    description: day.description,
    isRest: false,
    groupId: groupIdFor(day.key),
    day,
  }));
  slots.push({ sortOrder: (week - 1) * 7 + 6, name: `Rest${suffix}`, description: 'Recovery Day', isRest: true, groupId: null, day: null });
  return slots;
}

export async function rebuildWillsHypertrophy(pool, { dryRun = false, log = () => {} } = {}) {
  const client = await pool.connect();
  const report = { programId: null, created: false, templatesUpdated: 0, templatesCreated: 0, templatesDeleted: 0, rowsWritten: 0, affectedByDelete: null, namesNotInLibrary: [] };
  try {
    await client.query('BEGIN');

    // Library ids for each exercise name (case-insensitive). Unmatched names are
    // reported; they still work, just without a library video or exercise id.
    // Shared library = created_by IS NULL (a few of its rows are still flagged
    // is_custom; an unflagged row wins when a name is there twice).
    const names = [...new Set(DAYS.flatMap((d) => d.exercises.map((e) => e.name)))];
    const { rows: libRows } = await client.query(
      'SELECT id, name FROM exercises WHERE lower(name) = ANY($1) AND created_by IS NULL ORDER BY is_custom DESC',
      [names.map((n) => n.toLowerCase())],
    );
    const libId = new Map(libRows.map((r) => [r.name.toLowerCase(), r.id]));
    report.namesNotInLibrary = names.filter((n) => !libId.has(n.toLowerCase()));

    let { rows: [prog] } = await client.query('SELECT id FROM programs WHERE name = ANY($1) AND user_id IS NULL ORDER BY (name = $2) DESC, id LIMIT 1', [[PROGRAM_NAME, PREVIOUS_PROGRAM_NAME], PROGRAM_NAME]);
    if (!prog) {
      ({ rows: [prog] } = await client.query(
        "INSERT INTO programs (user_id, name, description, is_featured, program_type, program_details) VALUES (NULL, $1, $2, TRUE, 'hypertrophy', $3) RETURNING id",
        [PROGRAM_NAME, PROGRAM_DESCRIPTION, PROGRAM_DETAILS],
      ));
      report.created = true;
    } else {
      await client.query('UPDATE programs SET name = $1, description = $2, is_featured = TRUE, program_details = $3 WHERE id = $4', [PROGRAM_NAME, PROGRAM_DESCRIPTION, PROGRAM_DETAILS, prog.id]);
    }
    report.programId = prog.id;

    const { rows: existing } = await client.query('SELECT id, sort_order FROM templates WHERE program_id = $1 ORDER BY sort_order, id', [prog.id]);
    const bySort = new Map();
    for (const t of existing) if (!bySort.has(t.sort_order)) bySort.set(t.sort_order, t.id);

    const keep = new Set();
    for (let week = 1; week <= BUILT_WEEKS; week++) {
      for (const slot of weekSlots(week)) {
        let id = bySort.get(slot.sortOrder);
        if (id) {
          await client.query(
            'UPDATE templates SET name = $1, description = $2, is_rest = $3, group_id = $4, phase = $5, user_id = NULL WHERE id = $6',
            [slot.name, slot.description, slot.isRest, slot.groupId, PHASE, id],
          );
          await client.query('DELETE FROM template_exercises WHERE template_id = $1', [id]);
          report.templatesUpdated++;
        } else {
          ({ rows: [{ id }] } = await client.query(
            'INSERT INTO templates (user_id, program_id, name, description, is_rest, sort_order, group_id, phase) VALUES (NULL, $1, $2, $3, $4, $5, $6, $7) RETURNING id',
            [prog.id, slot.name, slot.description, slot.isRest, slot.sortOrder, slot.groupId, PHASE],
          ));
          report.templatesCreated++;
        }
        keep.add(id);
        if (!slot.day) continue;
        const rows = rowsForDay(slot.day);
        const values = [];
        const params = [];
        for (const r of rows) {
          const vals = [id, r.name, r.setNumber, r.plannedReps, 0, r.sortOrder, r.setType,
            r.repRange, r.exerciseDescription, r.programNotes, r.supersetLabel,
            r.technique, r.setLabel, r.targetText, r.restSeconds, r.setTimerSeconds, libId.get(r.name.toLowerCase()) ?? null];
          values.push(`(${vals.map((_, i) => `$${params.length + i + 1}`).join(', ')})`);
          params.push(...vals);
        }
        await client.query(`INSERT INTO template_exercises (${COLS.join(', ')}) VALUES ${values.join(', ')}`, params);
        report.rowsWritten += rows.length;
      }
    }

    const drop = existing.map((t) => t.id).filter((id) => !keep.has(id));
    if (drop.length) {
      const count = async (sql) => Number((await client.query(sql, [drop])).rows[0].n);
      report.affectedByDelete = {
        scheduleDaysRemoved: await count('SELECT count(*) AS n FROM schedule_days WHERE template_id = ANY($1)'),
        personalBestsRemoved: await count('SELECT count(*) AS n FROM personal_bests WHERE template_id = ANY($1)'),
        sessionsUnlinked: await count('SELECT count(*) AS n FROM sessions WHERE template_id = ANY($1)'),
      };
      await client.query('DELETE FROM templates WHERE id = ANY($1)', [drop]);
      report.templatesDeleted = drop.length;
    }

    await client.query(dryRun ? 'ROLLBACK' : 'COMMIT');
    log(dryRun ? 'Dry run: rolled back.' : `Rebuilt ${PROGRAM_NAME} (program ${prog.id}).`);
    return report;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
