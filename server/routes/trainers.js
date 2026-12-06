// In-app Trainer Central directory (client/src/pages/TrainerCentral.jsx).
// Not to be confused with routes/trainer.js, the server-rendered trainer
// dashboard at /trainer.
import { Router } from 'express';
import db from '../db.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../validation.js';
import { trainerRequestBody } from '../schemas/misc.js';
import {
  getMyTrainerStatuses, createTrainerRequest, cancelTrainerRequest, TrainerRequestError,
} from '../trainerRequests.js';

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

// ── Request to train (server/trainerRequests.js) ──

// GET /trainers/requests — [{ trainerId, status }] for the signed-in user:
// 'client' (already their trainer), 'pending' or 'declined'.
router.get('/requests', authMiddleware, async (req, res) => {
  try {
    res.json(await getMyTrainerStatuses(req.userId));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

function trainerIdParam(req, res) {
  const id = Number(req.params.trainerId);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid trainer' });
    return null;
  }
  return id;
}

function sendRequestError(res, err) {
  if (err instanceof TrainerRequestError) return res.status(err.status).json({ error: err.message });
  console.error(err);
  return res.status(500).json({ error: 'Internal server error' });
}

// POST /trainers/:trainerId/request { message? } — ask to train with them.
router.post('/:trainerId/request', authMiddleware, validateBody(trainerRequestBody), async (req, res) => {
  const trainerId = trainerIdParam(req, res);
  if (trainerId == null) return;
  try {
    res.status(201).json(await createTrainerRequest(req.userId, trainerId, req.body.message));
  } catch (err) {
    sendRequestError(res, err);
  }
});

// DELETE /trainers/:trainerId/request — withdraw a request still waiting.
router.delete('/:trainerId/request', authMiddleware, async (req, res) => {
  const trainerId = trainerIdParam(req, res);
  if (trainerId == null) return;
  try {
    res.json(await cancelTrainerRequest(req.userId, trainerId));
  } catch (err) {
    sendRequestError(res, err);
  }
});

export default router;
