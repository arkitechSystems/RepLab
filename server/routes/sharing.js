import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../validation.js';
import { shareProgramBody, inviteBody } from '../schemas/misc.js';
import db, { copyTemplateToMyWorkouts } from '../db.js';
import pool from '../dbPool.js';
import { isBlockedBetween } from '../communityModeration.js';

const router = Router();

// Search users for share picker. An empty query returns the first 25 users
// alphabetically by username so the picker can render a default list as soon
// as the modal opens (and the user can refine by typing). Excludes the
// requesting user and demo accounts, capped at 25 results — the LIMIT plus
// no-pagination contract is what keeps this from becoming a directory-scrape
// surface even with the empty-query case allowed.
router.get('/users', authMiddleware, async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    // ILIKE '%%' matches any non-null value; combined with the LIMIT 25 below
    // this returns the first page of users alphabetically when q is empty.
    const pattern = `%${q}%`;
    const { rows } = await pool.query(
      // Match on username, email, first name, last name, OR the full display
      // name (first + last). first_name + last_name are matched explicitly
      // as their own ILIKE conditions so a typed query lands on either field
      // independently — typing "Smith" finds a user whose last_name is Smith
      // even if their first_name is null, and vice versa. Email is checked
      // server-side only — it stays out of the response payload below, so
      // searchers can find a user by typing their email without ever seeing
      // other users' email addresses on the wire. The Apple App Review demo
      // account (seeded by server/scripts/seed-apple-reviewer-account.js) is
      // hidden via an explicit email match so it never surfaces in any
      // user's share / invite picker; the reviewer is for App Review use
      // only and shouldn't show up as a real social contact. ORDER BY
      // username ASC so the picker reads alphabetically by handle; nulls
      // come last under PostgreSQL's default ASC sort.
      `SELECT id, username, first_name, last_name, profile_photo
       FROM users
       WHERE id != $1
         AND (email NOT LIKE '%@willfit.demo' OR email IS NULL)
         AND (email IS NULL OR LOWER(email) != LOWER('apple-reviewer@replab-fitness.com'))
         AND (
              username ILIKE $2
           OR email ILIKE $2
           OR first_name ILIKE $2
           OR last_name ILIKE $2
           OR (COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) ILIKE $2
         )
         AND NOT EXISTS (
           SELECT 1 FROM community_blocks cb
            WHERE (cb.blocker_id = $1 AND cb.blocked_id = users.id)
               OR (cb.blocker_id = users.id AND cb.blocked_id = $1)
         )
       ORDER BY username ASC NULLS LAST
       LIMIT 25`,
      [req.userId, pattern]
    );
    res.json(rows.map(r => ({
      id: r.id,
      username: r.username || '',
      name: r.first_name && r.last_name ? `${r.first_name} ${r.last_name}` : r.first_name || r.username || 'User',
      photo: r.profile_photo || null,
    })));
  } catch (err) {
    console.error('Users list error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Send a share
router.post('/send', authMiddleware, validateBody(shareProgramBody), async (req, res) => {
  try {
    const { programId, recipientIdentifier } = req.body;

    // Verify program belongs to sender
    const { rows: progRows } = await pool.query('SELECT id FROM programs WHERE id = $1 AND user_id = $2', [programId, req.userId]);
    if (progRows.length === 0) {
      return res.status(404).json({ error: 'Program not found' });
    }

    // Find recipient
    // Someone blocked (either way) looks the same as someone who isn't here.
    const recipient = await db.findUserByUsernameOrEmail(recipientIdentifier);
    if (!recipient || await isBlockedBetween(req.userId, recipient.id)) {
      return res.status(404).json({ error: 'User not found. Check the username, email, or phone number and try again.' });
    }
    if (recipient.id === req.userId) {
      return res.status(400).json({ error: "You can't share a program with yourself" });
    }

    // Check for existing pending share of same program to same user
    const { rows: existing } = await pool.query(
      "SELECT id FROM shared_programs WHERE source_program_id = $1 AND recipient_id = $2 AND status = 'pending'",
      [programId, recipient.id]
    );
    if (existing.length > 0) {
      return res.status(400).json({ error: 'You already shared this program with this user' });
    }

    await db.createShare(req.userId, recipient.id, programId);
    res.status(201).json({ success: true, recipientName: recipient.first_name || recipient.username });
  } catch (err) {
    console.error('Share send error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get pending shares for current user
router.get('/pending', authMiddleware, async (req, res) => {
  try {
    const shares = await db.getPendingShares(req.userId);
    res.json(shares);
  } catch (err) {
    console.error('Pending shares error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Accept a share or invite
router.post('/:id/accept', authMiddleware, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid ID' });

    // Check if this is an invite or a program share
    const { rows: shareRows } = await pool.query(
      "SELECT type, template_id FROM shared_programs WHERE id = $1 AND recipient_id = $2 AND status = 'pending'",
      [id, req.userId]
    );
    if (shareRows.length === 0) return res.status(404).json({ error: 'Share not found' });

    if (shareRows[0].type === 'invite') {
      // Another user's workout is copied into the recipient's own My Workouts
      // (they can't schedule or edit the sender's copy). Library workouts
      // (user_id NULL) are already available to everyone, so they're used as-is.
      const client = await pool.connect();
      let template = null;
      try {
        await client.query('BEGIN');
        const { rows: upd } = await client.query(
          "UPDATE shared_programs SET status = 'accepted' WHERE id = $1 AND status = 'pending' RETURNING id",
          [id]
        );
        if (upd.length === 0) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Share not found' }); }
        const { rows: [src] } = await client.query('SELECT id, name, user_id FROM templates WHERE id = $1', [shareRows[0].template_id]);
        if (src && src.user_id != null && src.user_id !== req.userId) {
          template = await copyTemplateToMyWorkouts(client, req.userId, src.id);
        } else if (src) {
          template = { id: src.id, name: src.name };
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
      res.json({ success: true, type: 'invite', template });
    } else {
      const result = await db.acceptShare(id, req.userId);
      res.json({ success: true, type: 'program', program: result });
    }
  } catch (err) {
    console.error('Accept share error:', err);
    res.status(400).json({ error: 'Failed to accept share' });
  }
});

// Decline a share
router.post('/:id/decline', authMiddleware, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid ID' });
    const ok = await db.declineShare(id, req.userId);
    if (!ok) return res.status(404).json({ error: 'Share not found' });
    res.json({ success: true });
  } catch (err) {
    console.error('Decline share error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Send a workout invite (browse library workouts)
router.post('/invite', authMiddleware, validateBody(inviteBody), async (req, res) => {
  try {
    const { templateId, recipientIdentifier } = req.body;

    // Verify template exists AND the sender is allowed to share it. Global
    // library templates have user_id NULL and can be shared by anyone; a
    // user-owned template can only be shared by its owner. Without this check,
    // any authenticated user could enumerate template IDs and invite other
    // users to private templates they don't own.
    const { rows: tmplRows } = await pool.query('SELECT id, name, user_id FROM templates WHERE id = $1', [templateId]);
    if (tmplRows.length === 0) {
      return res.status(404).json({ error: 'Workout not found' });
    }
    const { name: templateName, user_id: ownerId } = tmplRows[0];
    if (ownerId !== null && ownerId !== req.userId) {
      return res.status(403).json({ error: "You can only share workouts you own or from the library" });
    }

    // Find recipient
    // Someone blocked (either way) looks the same as someone who isn't here.
    const recipient = await db.findUserByUsernameOrEmail(recipientIdentifier);
    if (!recipient || await isBlockedBetween(req.userId, recipient.id)) {
      return res.status(404).json({ error: 'User not found. Check the username, email, or phone number and try again.' });
    }
    if (recipient.id === req.userId) {
      return res.status(400).json({ error: "You can't invite yourself" });
    }

    // Get sender name
    const sender = await db.findUserById(req.userId);
    const senderName = sender.firstName && sender.lastName
      ? `${sender.firstName} ${sender.lastName}`
      : sender.firstName || sender.username || 'Someone';

    const message = `${senderName} shared a workout with you: (${templateName}). Give it a try!`;

    // Check for existing pending invite of same template to same user
    const { rows: existing } = await pool.query(
      "SELECT id FROM shared_programs WHERE template_id = $1 AND recipient_id = $2 AND status = 'pending' AND type = 'invite'",
      [templateId, recipient.id]
    );
    if (existing.length > 0) {
      return res.status(400).json({ error: 'You already invited this user to this workout' });
    }

    await pool.query(
      "INSERT INTO shared_programs (sender_id, recipient_id, template_id, type, message) VALUES ($1, $2, $3, 'invite', $4)",
      [req.userId, recipient.id, templateId, message]
    );

    res.status(201).json({ success: true, recipientName: recipient.first_name || recipient.username });
  } catch (err) {
    console.error('Invite send error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get accepted shares map (programId → sender info)
router.get('/accepted', authMiddleware, async (req, res) => {
  try {
    const map = await db.getAcceptedShares(req.userId);
    res.json(map);
  } catch (err) {
    console.error('Accepted shares error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
