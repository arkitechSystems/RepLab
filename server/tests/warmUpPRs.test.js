// Warm-up sets never count as PRs, on the first save or a later one (which
// rebuilds the workout's PRs). Skipped without DATABASE_URL.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key-at-least-thirty-two-chars-long';

describe.skipIf(!process.env.DATABASE_URL)('warm-ups and PRs', () => {
  let pool; let db; let userId; let templateId;
  const one = async (sql, params) => (await pool.query(sql, params)).rows[0].id;
  beforeAll(async () => {
    pool = (await import('../dbPool.js')).default;
    db = (await import('../db.js')).default;
    const tag = `warmup${Date.now()}`;
    userId = await one("INSERT INTO users (email, username, password_hash) VALUES ($1, $2, 'x') RETURNING id", [`${tag}@example.com`, tag]);
    templateId = await one("INSERT INTO templates (user_id, name) VALUES ($1, 'Warm-up test') RETURNING id", [userId]);
  });
  afterAll(async () => {
    if (!pool) return;
    for (const table of ['personal_bests', 'sessions', 'templates']) await pool.query(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await pool.end();
  });

  it('a second save keeps the working-set PR and leaves the warm-up out', async () => {
    const set = (setNumber, weight, reps, setType) => ({ exerciseName: 'Bench', setNumber, weight, reps, isCompleted: true, setType });
    const entries = [set(1, 95, 12, 'warm_up'), set(2, 185, 8, 'straight')];
    const workoutData = { exercises: [{ name: 'Bench', setType: 'straight', sets: entries.map(({ setNumber, setType }) => ({ setNumber, setType })) }] };
    const prs = async () => (await pool.query('SELECT best_weight::float AS w, best_reps AS r FROM personal_bests WHERE user_id = $1', [userId])).rows;
    for (let i = 0; i < 2; i += 1) {
      await db.createSession(userId, templateId, '2026-01-05', entries, {}, workoutData, { confirmOverwrite: true });
      expect(await prs()).toEqual([{ w: 185, r: 8 }]);
    }
    // No saved set types (older sessions): sets still count.
    await db.createSession(userId, templateId, '2026-01-05', entries, {}, null, { confirmOverwrite: true });
    expect(await prs()).toHaveLength(2);
  });
});
