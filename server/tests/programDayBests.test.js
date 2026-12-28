// Featured program goals: db.getProgramDayBests against a real Postgres.
// Skipped without DATABASE_URL (see e2e/README.md for the test database).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key-at-least-thirty-two-chars-long';
const HAS_DB = !!process.env.DATABASE_URL;

describe.skipIf(!HAS_DB)('getProgramDayBests', () => {
  let pool; let db; let userId; let otherId; let programId;
  const t = {};
  const one = async (sql, params) => (await pool.query(sql, params)).rows[0].id;
  const log = async (uid, templateId, date, sets, completed = true) => {
    const sid = await one('INSERT INTO sessions (user_id, template_id, date, completed) VALUES ($1, $2, $3, $4) RETURNING id', [uid, templateId, date, completed]);
    for (const [name, n, weight, reps, done = true] of sets) {
      await pool.query('INSERT INTO session_entries (session_id, exercise_name, set_number, weight, reps, is_completed) VALUES ($1, $2, $3, $4, $5, $6)', [sid, name, n, weight, reps, done]);
    }
  };

  beforeAll(async () => {
    pool = (await import('../dbPool.js')).default;
    db = (await import('../db.js')).default;
    const stamp = Date.now();
    const user = (tag) => one("INSERT INTO users (email, username, password_hash) VALUES ($1, $2, 'x') RETURNING id", [`${tag}-${stamp}@example.com`, `${tag}${stamp}`]);
    userId = await user('bests');
    otherId = await user('other');
    programId = await one("INSERT INTO programs (user_id, name) VALUES ($1, 'Bests test') RETURNING id", [userId]);
    for (let w = 1; w <= 4; w += 1) {
      t[w] = await one("INSERT INTO templates (user_id, program_id, name, sort_order, group_id) VALUES ($1, $2, $3, $4, 'bests_chest') RETURNING id", [userId, programId, `Chest (Week ${w})`, (w - 1) * 7]);
    }
    t.other = await one("INSERT INTO templates (user_id, program_id, name, sort_order, group_id) VALUES ($1, $2, 'Back', 4, 'bests_back') RETURNING id", [userId, programId]);

    await log(userId, t[1], '2026-01-05', [['Bench', 1, 185, 8], ['Bench', 2, 185, 6], ['Pushups', 1, 0, 20], ['Flye', 1, 50, 12, false]]);
    await log(userId, t[2], '2026-01-12', [['Bench', 1, 190, 9], ['Bench', 2, 180, 5], ['Pushups', 1, 0, 25]]); // set 1 PR
    await log(userId, t[3], '2026-01-19', [['Bench', 1, 200, 5], ['Pushups', 1, 0, 22]]); // heavier, less volume
    await log(userId, t.other, '2026-01-06', [['Bench', 1, 300, 10]]); // another day
    await log(otherId, t[1], '2026-01-05', [['Bench', 1, 400, 10]]); // another user
  });

  afterAll(async () => {
    if (!pool) return;
    await pool.query('DELETE FROM sessions WHERE user_id = ANY($1)', [[userId, otherId]]);
    await pool.query('DELETE FROM programs WHERE id = $1', [programId]);
    await pool.query('DELETE FROM users WHERE id = ANY($1)', [[userId, otherId]]);
    await pool.end();
  });

  it('Week 2 gets what was done in Week 1, set by set (checked sets only)', async () => {
    expect(await db.getProgramDayBests(userId, t[2], '2026-01-12')).toEqual({
      Bench: { 1: { weight: 185, reps: 8 }, 2: { weight: 185, reps: 6 } },
      Pushups: { 1: { weight: 0, reps: 20 } },
    });
  });

  it('a Week 2 PR stays the goal in Week 4 after a lower Week 3', async () => {
    expect(await db.getProgramDayBests(userId, t[4], '2026-01-26')).toEqual({
      Bench: { 1: { weight: 190, reps: 9 }, 2: { weight: 185, reps: 6 } },
      Pushups: { 1: { weight: 0, reps: 25 } },
    });
  });
});
