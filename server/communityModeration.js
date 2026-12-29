// Report and Block for the RepLab Community: what users can do (report an
// item, block/unblock a person) and what an admin does with the reports
// (/admin/community-reports). The feed itself applies the results — see
// communityAllowedSql in db.js. Names here are the public ones the feed
// shows, never an email or legal name.

import pool from './dbPool.js';
import { REPORT_REASONS } from './communityItems.js';

const NAME_SQL = (u) => `COALESCE(NULLIF(${u}.username, ''), 'Lifter #' || ${u}.account_id, 'Lifter')`;

async function inTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// The item in words, from a db.getCommunityItem row.
export function summarizeItem(item) {
  if (item.type === 'pr') {
    return `${item.exercise} PR, ${item.weight > 0 ? `${item.weight} lb` : 'BW'} × ${item.reps}`;
  }
  if (item.type === 'program') return `Started ${item.programName}`;
  if (item.type === 'programComplete') return `Completed ${item.programName}`;
  return `${item.days}-day workout streak`;
}

// ── Reports ──

// Saves a report. Returns { created, report }; a repeat of the same report is
// { created: false } so the admin isn't emailed twice.
export async function createReport(reporterId, item, { reason, details = '' }) {
  const summary = summarizeItem(item);
  const { rows } = await pool.query(
    `INSERT INTO community_reports
       (reporter_id, owner_user_id, item_type, item_id, reason, details, owner_name, summary)
     SELECT $1, u.id, $3, $4, $5, $6, ${NAME_SQL('u')}, $7 FROM users u WHERE u.id = $2
     ON CONFLICT (reporter_id, item_type, item_id) DO NOTHING
     RETURNING id, owner_name`,
    [reporterId, item.ownerId, item.type, item.id, reason, details, summary]
  );
  if (!rows[0]) return { created: false };
  return {
    created: true,
    report: { id: rows[0].id, ownerName: rows[0].owner_name, summary, reason: REPORT_REASONS[reason], details },
  };
}

export async function listReports(status) {
  const { rows } = await pool.query(
    `SELECT r.*, ${NAME_SQL('o')} AS current_name, o.profile_photo AS owner_photo,
            o.community_suspended_at, ${NAME_SQL('p')} AS reporter_name
       FROM community_reports r
       JOIN users o ON o.id = r.owner_user_id
       JOIN users p ON p.id = r.reporter_id
      WHERE (r.status = 'open') = $1
      ORDER BY COALESCE(r.reviewed_at, r.created_at) DESC
      LIMIT 200`,
    [status === 'open']
  );
  return rows;
}

export async function countOpenReports() {
  const { rows } = await pool.query("SELECT COUNT(*)::int AS n FROM community_reports WHERE status = 'open'");
  return rows[0].n;
}

export const REPORT_ACTIONS = new Set(['remove', 'suspend', 'dismiss', 'restore']);

// remove  = take the item out of the feed for everyone
// suspend = that, plus remove the person from the Community altogether
// dismiss = leave it up (the reporter still doesn't see it)
// restore = undo an earlier remove or suspend
// Answers every report on the same item (or person, for suspend/restore of a
// suspension) at once. Returns false if the report doesn't exist.
export async function reviewReport(reportId, action) {
  return inTransaction(async (client) => {
    const { rows: [r] } = await client.query('SELECT * FROM community_reports WHERE id = $1 FOR UPDATE', [reportId]);
    if (!r) return false;
    const item = [r.item_type, r.item_id];
    if (action === 'remove' || action === 'suspend') {
      await client.query(
        `INSERT INTO community_removed_items (item_type, item_id, owner_user_id)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [...item, r.owner_user_id]
      );
    }
    if (action === 'suspend') {
      await client.query('UPDATE users SET community_suspended_at = NOW() WHERE id = $1', [r.owner_user_id]);
      await client.query(
        `UPDATE community_reports SET status = 'suspended', reviewed_at = NOW()
          WHERE id = $2 OR (owner_user_id = $1 AND status = 'open')`,
        [r.owner_user_id, r.id]
      );
      return true;
    }
    if (action === 'restore') {
      await client.query('DELETE FROM community_removed_items WHERE item_type = $1 AND item_id = $2', item);
      if (r.status === 'suspended') {
        await client.query('UPDATE users SET community_suspended_at = NULL WHERE id = $1', [r.owner_user_id]);
        await client.query(
          "UPDATE community_reports SET status = 'dismissed' WHERE owner_user_id = $1 AND status = 'suspended'",
          [r.owner_user_id]
        );
      }
    }
    await client.query(
      `UPDATE community_reports SET status = $3, reviewed_at = NOW()
        WHERE item_type = $1 AND item_id = $2 AND (status = 'open' OR id = $4 OR $5::boolean)`,
      [...item, action === 'remove' ? 'removed' : 'dismissed', r.id, action === 'restore']
    );
    return true;
  });
}

// ── Blocks ──

export async function listBlocks(userId) {
  const { rows } = await pool.query(
    `SELECT u.id, ${NAME_SQL('u')} AS name, u.profile_photo
       FROM community_blocks b JOIN users u ON u.id = b.blocked_id
      WHERE b.blocker_id = $1
      ORDER BY b.created_at DESC`,
    [userId]
  );
  return rows.map((r) => ({ id: r.id, name: r.name, photoUrl: r.profile_photo || null }));
}

// Blocks someone and clears the applause between the two, including any push
// still waiting to go out. Returns false if there's no such user.
export async function blockUser(userId, blockedId) {
  return inTransaction(async (client) => {
    const { rows } = await client.query('SELECT 1 FROM users WHERE id = $1', [blockedId]);
    if (!rows.length) return false;
    await client.query(
      'INSERT INTO community_blocks (blocker_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [userId, blockedId]
    );
    const pair = `((user_id = $1 AND owner_user_id = $2) OR (user_id = $2 AND owner_user_id = $1))`;
    await client.query(`DELETE FROM community_likes WHERE ${pair}`, [userId, blockedId]);
    await client.query(
      `UPDATE community_like_notices SET notified_at = NOW(), pushed = FALSE
        WHERE notified_at IS NULL AND ${pair}`,
      [userId, blockedId]
    );
    return true;
  });
}

export async function unblockUser(userId, blockedId) {
  await pool.query('DELETE FROM community_blocks WHERE blocker_id = $1 AND blocked_id = $2', [userId, blockedId]);
}

// True when either person has blocked the other.
export async function isBlockedBetween(a, b) {
  const { rows } = await pool.query(
    `SELECT 1 FROM community_blocks
      WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1) LIMIT 1`,
    [a, b]
  );
  return rows.length > 0;
}
