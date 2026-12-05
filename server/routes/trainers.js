// In-app Trainer Central directory (client/src/pages/TrainerCentral.jsx).
// Not to be confused with routes/trainer.js, the server-rendered trainer
// dashboard at /trainer.
import { Router } from 'express';
import db from '../db.js';
import { authMiddleware } from '../middleware/auth.js';

const router = Router();

// GET /trainers — approved trainers with their public profile.
router.get('/', authMiddleware, async (req, res) => {
  try {
    res.json(await db.getTrainerDirectory());
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
