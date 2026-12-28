// Featured program goals: db.getProgramGoals against a real Postgres.
// Skipped without DATABASE_URL (see e2e/README.md for the test database).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key-at-least-thirty-two-chars-long';
const HAS_DB = !!process.env.DATABASE_URL;

describe.skipIf(!HAS_DB)('getProgramGoals', () => {
  let pool; let db; let userId; let otherId; let programId;
  const t = {};
  const one = async (sql, params) => (await pool.query(sql, params)).rows[0].id;
  const log = async (uid, templateId, date, sets, { completed = true, single = false } = {}) => {
    const sid = await one('INSERT INTO sessions (user_id, template_id, date, completed, single_workout) VALUES ($1, $2, $3, $4, $5) RETURNING id', [uid, templateId, date, completed, single]);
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
    expect((await db.getProgramGoals(userId, t[2], '2026-01-12')).goals).toEqual({
      Bench: { 1: { weight: 185, reps: 8 }, 2: { weight: 185, reps: 6 } },
      Pushups: { 1: { weight: 0, reps: 20 } },
    });
  });

  it('a Week 2 PR stays the goal in Week 4 after a lower Week 3', async () => {
    expect((await db.getProgramGoals(userId, t[4], '2026-01-26')).goals).toEqual({
      Bench: { 1: { weight: 190, reps: 9 }, 2: { weight: 185, reps: 6 } },
      Pushups: { 1: { weight: 0, reps: 25 } },
    });
  });

  it('the first time through Week 1 there are no goals from this program', async () => {
    expect(await db.getProgramGoals(userId, t[1], '2026-01-05')).toEqual({ mode: 'best', goals: {} });
  });

  it('each set keeps its own best, even from different weeks', async () => {
    const u = userId;
    // 2A = set 5, 2B = set 6, 3A = set 7, 3B = set 8.
    await log(u, t[2], '2026-02-02', [['RP', 5, 100, 8], ['RP', 6, 100, 4], ['RP', 7, 100, 8], ['RP', 8, 100, 5]]);
    await log(u, t[3], '2026-02-09', [['RP', 5, 110, 8], ['RP', 6, 110, 2], ['RP', 7, 90, 8], ['RP', 8, 90, 3]]);
    expect((await db.getProgramGoals(u, t[4], '2026-02-16')).goals.RP).toEqual({
      5: { weight: 110, reps: 8 }, 6: { weight: 100, reps: 4 }, 7: { weight: 100, reps: 8 }, 8: { weight: 100, reps: 5 },
    });
  });

  it('repeating: Week 1 shows the best of the whole first run, or its own first-time numbers', async () => {
    const best = await db.getProgramGoals(userId, t[1], '2026-06-01');
    expect(best.mode).toBe('best');
    expect(best.goals.Bench[1]).toEqual({ weight: 190, reps: 9 });

    expect(await db.setProgramGoalMode(userId, programId, 'first')).toBe(true);
    const first = await db.getProgramGoals(userId, t[1], '2026-06-01');
    expect(first.mode).toBe('first');
    expect(first.goals.Bench).toEqual({ 1: { weight: 185, reps: 8 }, 2: { weight: 185, reps: 6 } });
    expect(first.goals.RP[5]).toEqual({ weight: 110, reps: 8 }); // not done that week: the best instead
    expect((await db.getProgramGoals(userId, t[3], '2026-06-01')).goals.Bench[1]).toEqual({ weight: 200, reps: 5 });

    // Still the first run on a third time through.
    await log(userId, t[1], '2026-06-01', [['Bench', 1, 250, 8]]);
    expect((await db.getProgramGoals(userId, t[1], '2026-09-01')).goals.Bench[1]).toEqual({ weight: 185, reps: 8 });
    await db.setProgramGoalMode(userId, programId, 'best');
    expect((await db.getProgramGoals(userId, t[1], '2026-09-01')).goals.Bench[1]).toEqual({ weight: 250, reps: 8 });
    // Someone else's private program: refused.
    expect(await db.setProgramGoalMode(otherId, programId, 'best')).toBe(false);
  });

  it('a workout added on its own uses regular goals, never feeds the program and is marked from the calendar', async () => {
    const day = (date, extra = {}) => db.updateSchedule(userId, [{ date, templateId: t[2], ...extra }]);
    await day('2026-10-01', { singleWorkout: true });
    expect(await db.getSchedule(userId, '2026-10-01', '2026-10-01')).toMatchObject([{ templateId: t[2], singleWorkout: true }]);
    // Regular goals: the last time this workout was done (Feb 2), not the program's best.
    expect(await db.getProgramGoals(userId, t[2], '2026-10-01')).toEqual({ mode: 'single', goals: { RP: {
      5: { weight: 100, reps: 8 }, 6: { weight: 100, reps: 4 }, 7: { weight: 100, reps: 8 }, 8: { weight: 100, reps: 5 },
    } } });
    const entries = [{ exerciseName: 'Bench', setNumber: 1, weight: 500, reps: 10, isCompleted: true, setType: 'straight' }];
    await db.createSession(userId, t[2], '2026-10-01', entries, {}, null);
    await db.toggleSessionComplete(userId, t[2], '2026-10-01', true);
    expect((await db.getCompletedSessions(userId)).filter((c) => c.singleWorkout)).toMatchObject([{ templateId: t[2], date: '2026-10-01' }]);
    expect((await db.getProgramGoals(userId, t[3], '2026-10-05')).goals.Bench[1]).toEqual({ weight: 250, reps: 8 });

    // Scheduled as part of the program: counts, and re-picking it doesn't change that.
    await day('2026-10-08');
    await day('2026-10-08', { singleWorkout: true });
    await db.createSession(userId, t[2], '2026-10-08', entries.map((e) => ({ ...e, weight: 300 })), {}, null);
    await db.toggleSessionComplete(userId, t[2], '2026-10-08', true);
    expect((await db.getProgramGoals(userId, t[3], '2026-10-12')).goals.Bench[1]).toEqual({ weight: 300, reps: 10 });
  });

  it('a workout added on its own for the first time: best or last result for the exercise anywhere', async () => {
    const fresh = await one("INSERT INTO templates (user_id, program_id, name, sort_order, group_id) VALUES ($1, $2, 'Arms', 5, 'bests_arms') RETURNING id", [userId, programId]);
    for (const [n, label] of [[1, null], [2, '2A'], [3, '2B']]) {
      await pool.query("INSERT INTO template_exercises (template_id, name, set_number, planned_reps, suggested_weight, set_label) VALUES ($1, 'Bench', $2, 8, 0, $3)", [fresh, n, label]);
    }
    await db.updateSchedule(userId, [{ date: '2026-11-01', templateId: fresh, singleWorkout: true }]);
    const { mode, goals } = await db.getProgramGoals(userId, fresh, '2026-11-01');
    expect(mode).toBe('single');
    expect(goals).toEqual({ Bench: { 1: { weight: 500, reps: 10 }, 2: { weight: 500, reps: 10 } } });
  });
});
