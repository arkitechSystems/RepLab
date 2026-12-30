// Report and Block (communityModeration.js) against a real database: who
// stops seeing what, and what the admin buttons do. Skipped without
// DATABASE_URL, like cascade-delete.test.js.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';

process.env.JWT_SECRET ||= 'test-secret-key-at-least-thirty-two-chars-long';
process.env.NODE_ENV ||= 'test';

const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

describeIfDb('community report and block (integration)', () => {
  let pool, db, mod, adminAgent;
  let ann, bob, cat;            // user ids
  let bobPr, bobStreak, annPr;  // row ids
  const key = `mod${Date.now()}`;

  const addUser = async (name) => (await pool.query(
    'INSERT INTO users (email, username, password_hash) VALUES ($1, $2, $3) RETURNING id',
    [`${key}-${name}@example.com`, `${key}${name}`, 'x']
  )).rows[0].id;
  const addPr = async (userId, exercise) => (await pool.query(
    `INSERT INTO personal_bests (user_id, exercise_name, best_weight, best_reps, achieved_at)
     VALUES ($1, $2, 100, 5, NOW()) RETURNING id`, [userId, exercise]
  )).rows[0].id;
  // The ids of our own test users' items that this viewer sees.
  const seenBy = async (viewerId) => (await db.getCommunityFeed({ limit: 100, viewerId })).items
    .filter((i) => [ann, bob, cat].includes(i.userId)).map((i) => i.id).sort();
  const report = async (reporterId, type, id, reason = 'offensive') =>
    mod.createReport(reporterId, await db.getCommunityItem(type, id, reporterId), { reason });
  const act = (id, action) => adminAgent.post(`/admin/community-reports/${id}/${action}`);

  beforeAll(async () => {
    const { default: bcrypt } = await import('bcryptjs');
    process.env.ADMIN_USER = 'mod-admin';
    process.env.ADMIN_PASS = bcrypt.hashSync('mod-test-only', 4);
    pool = (await import('../dbPool.js')).default;
    db = (await import('../db.js')).default;
    mod = await import('../communityModeration.js');
    await (await import('../initDb.js')).default();

    const { default: express } = await import('express');
    const { default: cookieParser } = await import('cookie-parser');
    const { default: request } = await import('supertest');
    const { default: adminRouter } = await import('../routes/admin.js');
    const app = express().use(cookieParser()).use('/admin', adminRouter);
    expect((await request(app).get('/admin/community-reports')).status).toBe(401);
    adminAgent = request.agent(app);
    await adminAgent.post('/admin/login').type('form').send({ username: 'mod-admin', password: 'mod-test-only' });
  }, 120000);

  beforeEach(async () => {
    for (const id of [ann, bob, cat]) if (id) await db.deleteUser(id);
    ann = await addUser('ann'); bob = await addUser('bob'); cat = await addUser('cat');
    annPr = await addPr(ann, 'Bench Press');
    bobPr = await addPr(bob, '<b>Bad</b> Curl');
    bobStreak = (await pool.query(
      `INSERT INTO streak_milestones (user_id, milestone, run_start, reached_on)
       VALUES ($1, 5, '2026-01-01', '2026-01-05') RETURNING id`, [bob]
    )).rows[0].id;
  });

  afterAll(async () => {
    for (const id of [ann, bob, cat]) if (id) await db.deleteUser(id);
    await pool.end();
  });

  it('shows everything before anyone reports or blocks', async () => {
    const all = [`pr-${annPr}`, `pr-${bobPr}`, `st-${bobStreak}`].sort();
    expect(await seenBy(ann)).toEqual(all);
    expect(await seenBy(cat)).toEqual(all);
    expect(await seenBy(null)).toEqual(all);
  });

  it('a block hides both people from each other, clears their applause, and unblocking brings the feed back', async () => {
    await db.likeCommunityItem(bob, 'pr', annPr, ann);
    await db.likeCommunityItem(cat, 'pr', annPr, ann);
    expect(await mod.blockUser(ann, bob)).toBe(true);
    expect(await mod.blockUser(ann, bob)).toBe(true); // again is harmless

    expect(await seenBy(ann)).toEqual([`pr-${annPr}`]);
    expect(await seenBy(bob)).toEqual([`pr-${bobPr}`, `st-${bobStreak}`].sort());
    expect(await seenBy(cat)).toHaveLength(3);
    expect(await db.getCommunityItem('pr', annPr, bob)).toBeNull(); // can't applaud
    expect(await db.getCommunityItem('streak', bobStreak, ann)).toBeNull();
    expect(await db.countCommunityLikes('pr', annPr)).toBe(1); // cat's stays
    const { rows } = await pool.query('SELECT user_id, notified_at FROM community_like_notices WHERE item_id = $1 AND item_type = $2 ORDER BY user_id', [annPr, 'pr']);
    expect(rows.map((r) => r.notified_at != null)).toEqual([true, false]);

    expect(await mod.isBlockedBetween(bob, ann)).toBe(true);
    expect(await mod.isBlockedBetween(ann, cat)).toBe(false);
    expect(await mod.listBlocks(ann)).toEqual([{ id: bob, name: `${key}bob`, photoUrl: null }]);
    expect(await mod.listBlocks(bob)).toEqual([]); // the blocked person isn't told

    await mod.unblockUser(bob, ann); // only the blocker can undo it
    expect(await seenBy(ann)).toHaveLength(1);
    await mod.unblockUser(ann, bob);
    expect(await seenBy(ann)).toHaveLength(3);
  });

  it('blocking someone who does not exist does nothing', async () => {
    expect(await mod.blockUser(ann, 2147483647)).toBe(false);
  });

  it('a pending share from someone you blocked is hidden', async () => {
    const { rows: [p] } = await pool.query("INSERT INTO programs (name, user_id) VALUES ('Shared', $1) RETURNING id", [bob]);
    await db.createShare(bob, ann, p.id);
    expect(await db.getPendingShares(ann)).toHaveLength(1);
    await mod.blockUser(ann, bob);
    expect(await db.getPendingShares(ann)).toHaveLength(0);
    await pool.query('DELETE FROM shared_programs WHERE sender_id = $1', [bob]);
  });

  it('a report hides the item from the reporter only, once', async () => {
    const item = await db.getCommunityItem('pr', bobPr, ann);
    const first = await mod.createReport(ann, item, { reason: 'offensive', details: 'rude' });
    expect(first).toMatchObject({ created: true, report: { ownerName: `${key}bob`, summary: '<b>Bad</b> Curl PR, 100 lb × 5' } });
    expect(await mod.createReport(ann, item, { reason: 'spam' })).toEqual({ created: false });
    expect(await seenBy(ann)).toEqual([`pr-${annPr}`, `st-${bobStreak}`].sort());
    expect(await seenBy(cat)).toHaveLength(3);
  });

  it('admin: Remove activity hides it for everyone, even after the reporter leaves; Undo restores it', async () => {
    const { report: r } = await report(ann, 'pr', bobPr);
    await report(cat, 'pr', bobPr);

    const page = await adminAgent.get('/admin/community-reports').set('Accept', 'text/html');
    expect(page.status).toBe(200);
    expect(page.text).toContain('&lt;b&gt;Bad&lt;/b&gt; Curl');
    expect(page.text).not.toContain('<b>Bad</b>');

    expect((await act(r.id, 'remove')).status).toBe(302);
    const { rows } = await pool.query('SELECT status FROM community_reports WHERE item_id = $1', [bobPr]);
    expect(rows.map((x) => x.status)).toEqual(['removed', 'removed']); // both answered at once
    expect(await seenBy(bob)).not.toContain(`pr-${bobPr}`);

    await db.deleteUser(cat);
    expect(await seenBy(null)).not.toContain(`pr-${bobPr}`);
    expect((await act(r.id, 'restore')).status).toBe(302);
    expect(await seenBy(null)).toContain(`pr-${bobPr}`);
  });

  it('admin: Remove person hides all they share and closes the feed to them; Undo reopens it', async () => {
    const { report: r } = await report(ann, 'pr', bobPr, 'profile');
    await act(r.id, 'suspend');
    expect(await seenBy(cat)).toEqual([`pr-${annPr}`]);
    expect(await seenBy(bob)).toEqual([]);
    expect(await db.getCommunityItem('pr', annPr, bob)).toBeNull();
    await act(r.id, 'restore');
    expect(await seenBy(cat)).toHaveLength(3);
    expect(await seenBy(bob)).toHaveLength(3);
  });

  it('admin: Leave it up changes nothing for others, and bad requests are refused', async () => {
    const { report: r } = await report(ann, 'pr', bobPr);
    await act(r.id, 'dismiss');
    expect(await seenBy(cat)).toHaveLength(3);
    expect(await seenBy(ann)).not.toContain(`pr-${bobPr}`);
    expect((await act(r.id, 'explode')).status).toBe(400);
    expect((await act(2147483647, 'remove')).status).toBe(404);
  });

  it('word filter: an offensive exercise name shows only to its owner, an offensive username as Lifter #', async () => {
    const bad = await addPr(bob, 'Fuck You Curl');
    expect(await seenBy(ann)).not.toContain(`pr-${bad}`);
    expect(await seenBy(bob)).toContain(`pr-${bad}`);
    await pool.query('UPDATE users SET username = $2 WHERE id = $1', [bob, `shithead${key}`]);
    const { authors } = await db.getCommunityFeed({ limit: 100, viewerId: ann });
    expect(authors[bob].name).toMatch(/^Lifter/);
  });
});
