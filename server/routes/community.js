import { Router } from 'express';
import db from '../db.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../validation.js';
import { communitySettingsBody, communityNotificationsBody, communityReportBody, RETIRED_COMMUNITY_SETTING_KEYS } from '../schemas/misc.js';
import { parseCommunityItemKey } from '../communityItems.js';
import { notifyCommunityLike } from '../communityLikeNotifier.js';
import { createReport, listBlocks, blockUser, unblockUser } from '../communityModeration.js';
import { sendCommunityReportEmail } from '../email.js';

const router = Router();

const MAX_LIMIT = 100;
const MAX_SINCE_DAYS = 90;

// GET /community/feed?limit=50&sinceDays=30
// Cross-user feed of PRs, program enrollments, program completions and
// workout-streak milestones (5, 10, 15… days).
// Returns { items: [...], authors: { [userId]: { name, photoUrl } } }. Each
// item carries likeCount, likedByMe, and isMine for the viewer.
router.get('/feed', authMiddleware, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), MAX_LIMIT);
    const sinceDays = Math.min(Math.max(parseInt(req.query.sinceDays, 10) || 30, 1), MAX_SINCE_DAYS);
    const feed = await db.getCommunityFeed({ limit, sinceDays, viewerId: req.userId });
    res.json(feed);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});


// GET /community/settings -> { all, pr, program, programComplete, streak }
// (booleans; 'program' = enrolling in a program)
router.get('/settings', authMiddleware, async (req, res) => {
  try {
    res.json(await db.getCommunitySettings(req.userId));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /community/settings  body: { category, enabled, removePast? }
// category is 'all' (master) or one feed category. removePast only applies
// when turning off: it hides everything already posted in that category.
// Master off/on switches every category off/on (see db.setCommunitySharing).
// Returns the full settings object. Retired categories (older app builds) are
// accepted and ignored instead of showing an error.
router.put('/settings', authMiddleware, validateBody(communitySettingsBody), async (req, res) => {
  try {
    const { category, enabled, removePast } = req.body;
    if (RETIRED_COMMUNITY_SETTING_KEYS.has(category)) {
      return res.json(await db.getCommunitySettings(req.userId));
    }
    const settings = await db.setCommunitySharing(req.userId, category, enabled, !enabled && removePast === true);
    res.json(settings);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /community/likes/:itemKey  (itemKey like "pr-123") — like, idempotent.
// Only items currently shown in the feed can be liked, and never your own.
// The first-ever like by this user on the item notifies the owner (batched;
// see communityLikeNotifier.js). Returns { liked, likeCount }.
router.put('/likes/:itemKey', authMiddleware, async (req, res) => {
  try {
    const key = parseCommunityItemKey(req.params.itemKey);
    if (!key) return res.status(400).json({ error: 'Invalid item' });
    const item = await db.getCommunityItem(key.type, key.id, req.userId);
    if (!item) return res.status(404).json({ error: 'That activity is no longer available' });
    if (item.ownerId === req.userId) {
      return res.status(403).json({ error: "You can't like your own activity" });
    }
    const { firstTime } = await db.likeCommunityItem(req.userId, key.type, key.id, item.ownerId);
    // Fire-and-forget; the notifier logs its own failures.
    if (firstTime) notifyCommunityLike(req.userId, item).catch(() => {});
    res.json({ liked: true, likeCount: await db.countCommunityLikes(key.type, key.id) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /community/likes/:itemKey — unlike (no-op if not liked).
router.delete('/likes/:itemKey', authMiddleware, async (req, res) => {
  try {
    const key = parseCommunityItemKey(req.params.itemKey);
    if (!key) return res.status(400).json({ error: 'Invalid item' });
    await db.unlikeCommunityItem(req.userId, key.type, key.id);
    res.json({ liked: false, likeCount: await db.countCommunityLikes(key.type, key.id) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /community/notifications -> { likes } (Profile "Likes on my activity")
router.get('/notifications', authMiddleware, async (req, res) => {
  try {
    res.json(await db.getCommunityNotificationSettings(req.userId));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /community/notifications  body: { likes: boolean }
router.put('/notifications', authMiddleware, validateBody(communityNotificationsBody), async (req, res) => {
  try {
    const { likes } = req.body;
    res.json(await db.setCommunityLikeNotifications(req.userId, likes));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /community/reports  body: { itemKey, reason, details? }
// The item disappears for the reporter right away and the admin is emailed;
// see /admin/community-reports. Reporting the same item again is harmless.
router.post('/reports', authMiddleware, validateBody(communityReportBody), async (req, res) => {
  try {
    const { itemKey, reason, details } = req.body;
    const key = parseCommunityItemKey(itemKey);
    if (!key) return res.status(400).json({ error: 'Invalid item' });
    const item = await db.getCommunityItem(key.type, key.id, req.userId);
    if (!item) return res.status(404).json({ error: 'That activity is no longer available' });
    if (item.ownerId === req.userId) {
      return res.status(403).json({ error: "You can't report your own activity" });
    }
    const { created, report } = await createReport(req.userId, item, { reason, details: details || '' });
    // Fire-and-forget; the email logs its own failures.
    if (created) sendCommunityReportEmail(report);
    res.status(201).json({ reported: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /community/blocks -> { users: [{ id, name, photoUrl }] } this user blocked
router.get('/blocks', authMiddleware, async (req, res) => {
  try {
    res.json({ users: await listBlocks(req.userId) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

function parseUserId(value) {
  const id = /^\d{1,10}$/.test(value) ? Number(value) : 0;
  return id > 0 && id <= 2147483647 ? id : null;
}

// PUT /community/blocks/:userId — block (idempotent). Hides each person from
// the other in the feed and in sharing; the blocked person isn't told.
router.put('/blocks/:userId', authMiddleware, async (req, res) => {
  try {
    const id = parseUserId(req.params.userId);
    if (!id) return res.status(400).json({ error: 'Invalid user' });
    if (id === req.userId) return res.status(400).json({ error: "You can't block yourself" });
    if (!(await blockUser(req.userId, id))) return res.status(404).json({ error: 'User not found' });
    res.json({ blocked: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /community/blocks/:userId — unblock (no-op if not blocked).
router.delete('/blocks/:userId', authMiddleware, async (req, res) => {
  try {
    const id = parseUserId(req.params.userId);
    if (!id) return res.status(400).json({ error: 'Invalid user' });
    await unblockUser(req.userId, id);
    res.json({ blocked: false });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
