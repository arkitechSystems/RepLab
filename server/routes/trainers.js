// App (JWT) routes for trainers: the in-app Trainer Central directory
// (client/src/pages/TrainerCentral.jsx), "Request to train", and the
// trainer's own My Clients screens (client/src/pages/MyClients.jsx).
// Not to be confused with routes/trainer.js, the server-rendered trainer
// dashboard at /trainer.
import { Router } from 'express';
import db from '../db.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody, validateParams } from '../validation.js';
import {
  trainerRequestBody, trainerClientParams, trainerClientSessionParams, trainerRequestIdParams,
} from '../schemas/misc.js';
import {
  getMyTrainerStatuses, createTrainerRequest, cancelTrainerRequest, TrainerRequestError,
  listPendingRequestsForTrainer, respondToTrainerRequest, personName,
} from '../trainerRequests.js';
import {
  userIsTrainer, isTrainersClient, listTrainerClients, clientJson, getClientProfile,
  listClientSessions, sessionSummaryJson, getClientSession, removeTrainerClient,
} from '../trainerClients.js';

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

// ── My Clients (the app's trainer screens; trainerClients.js) ──
// Same data as the /trainer website's My Clients pages, for the app's JWT
// login. Trainers only (users.role, checked against the database), and only
// clients linked to the caller in trainer_clients.

async function requireTrainer(req, res, next) {
  try {
    if (await userIsTrainer(req.userId)) return next();
    return res.status(403).json({ error: 'Trainer access required' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function requireOwnClient(req, res, next) {
  try {
    if (await isTrainersClient(req.userId, req.ids.clientId)) return next();
    return res.status(403).json({ error: 'Not your client' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

const trainerOnly = [authMiddleware, requireTrainer];

function requestJson(r) {
  return {
    id: r.id,
    clientId: r.client_id,
    name: personName(r),
    username: r.username || '',
    message: r.message || '',
    createdAt: r.created_at,
  };
}

// GET /trainers/clients — { clients, requests }: the caller's clients (A–Z,
// with completed-workout count and last workout date) and the requests to
// train still waiting for an answer (oldest first).
router.get('/clients', trainerOnly, async (req, res) => {
  try {
    const [clients, requests] = await Promise.all([
      listTrainerClients(req.userId),
      listPendingRequestsForTrainer(req.userId),
    ]);
    res.json({ clients: clients.map(clientJson), requests: requests.map(requestJson) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /trainers/clients/requests/:id/accept | decline — same as the
// website's buttons (trainerRequests.js), so the person who asked still gets
// the push. 404 when it isn't a pending request addressed to the caller.
async function answerRequest(req, res, accept) {
  try {
    const ok = await respondToTrainerRequest(req.userId, req.ids.id, accept);
    if (!ok) return res.status(404).json({ error: 'Request not found' });
    res.json({ success: true, status: accept ? 'accepted' : 'declined' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
}
router.post('/clients/requests/:id/accept', trainerOnly, validateParams(trainerRequestIdParams), (req, res) => answerRequest(req, res, true));
router.post('/clients/requests/:id/decline', trainerOnly, validateParams(trainerRequestIdParams), (req, res) => answerRequest(req, res, false));

// GET /trainers/clients/:clientId — { client, sessions }: the client and
// their workouts, newest first (empty opened-but-not-logged days left out).
router.get('/clients/:clientId', trainerOnly, validateParams(trainerClientParams), requireOwnClient, async (req, res) => {
  try {
    const [client, sessions] = await Promise.all([
      getClientProfile(req.ids.clientId),
      listClientSessions(req.ids.clientId),
    ]);
    if (!client) return res.status(404).json({ error: 'Client not found' });
    res.json({
      client: { id: client.id, name: personName(client), username: client.username || '', plan: client.plan || 'Free' },
      sessions: sessions.map(sessionSummaryJson),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /trainers/clients/:clientId/sessions/:sessionId — one workout with
// every set (same shape as the app's own GET /sessions/:id).
router.get('/clients/:clientId/sessions/:sessionId', trainerOnly, validateParams(trainerClientSessionParams), requireOwnClient, async (req, res) => {
  try {
    const session = await getClientSession(req.ids.clientId, req.ids.sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    res.json(session);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /trainers/clients/:clientId — stop training this client.
router.delete('/clients/:clientId', trainerOnly, validateParams(trainerClientParams), requireOwnClient, async (req, res) => {
  try {
    await removeTrainerClient(req.userId, req.ids.clientId);
    res.json({ removed: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
