// "Request to train": a user asks a trainer from Trainer Central (the Add
// button on a list card, or Request to train on the trainer's profile); the
// trainer accepts or declines on the /trainer dashboard's My Clients page.
// Accepting adds the same trainer_clients row "Add a Client" creates.
//
// Notifications (never throw to the caller — a failed send must not undo the
// request or the answer):
// - new request → push to the trainer's devices + an email to the trainer
// - accepted / declined → push to the user who asked
// sendPushToUser no-ops when FCM isn't configured; the email is skipped when
// Resend isn't (email.js).

import pool from './dbPool.js';
import { sendPushToUser } from './routes/push.js';
import { sendTrainerRequestEmail } from './email.js';

const isTrainerRole = (role) => String(role || '').trim().toLowerCase() === 'trainer';

// Same name Trainer Central shows for a trainer; for the user asking, the
// name the trainer already sees on the dashboard.
export function personName(u) {
  const name = [u?.first_name, u?.last_name].map((x) => String(x || '').trim()).filter(Boolean).join(' ');
  return name || u?.username || 'A RepLab member';
}

export class TrainerRequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// GET /trainers/requests: the signed-in user's standing with each trainer.
// 'client' when they're already that trainer's client, else the latest
// request's status when it's still meaningful (pending / declined). An
// accepted request whose client link was later removed, or a cancelled one,
// shows nothing — the user can ask again.
export async function getMyTrainerStatuses(userId) {
  const [{ rows: clients }, { rows: requests }] = await Promise.all([
    pool.query('SELECT trainer_id FROM trainer_clients WHERE client_id = $1', [userId]),
    pool.query(
      `SELECT DISTINCT ON (trainer_id) trainer_id, status
         FROM trainer_requests
        WHERE client_id = $1
        ORDER BY trainer_id, created_at DESC, id DESC`,
      [userId]
    ),
  ]);
  const byTrainer = new Map();
  for (const r of requests) {
    if (r.status === 'pending' || r.status === 'declined') byTrainer.set(r.trainer_id, r.status);
  }
  for (const c of clients) byTrainer.set(c.trainer_id, 'client');
  return [...byTrainer].map(([trainerId, status]) => ({ trainerId, status }));
}

// POST /trainers/:trainerId/request
export async function createTrainerRequest(clientId, trainerId, message) {
  if (clientId === trainerId) throw new TrainerRequestError("You can't request yourself as a trainer");
  const { rows: trainers } = await pool.query(
    'SELECT id, first_name, last_name, username, email, role FROM users WHERE id = $1',
    [trainerId]
  );
  const trainer = trainers[0];
  if (!trainer || !isTrainerRole(trainer.role)) throw new TrainerRequestError('Trainer not found', 404);

  const { rows: linked } = await pool.query(
    'SELECT 1 FROM trainer_clients WHERE trainer_id = $1 AND client_id = $2',
    [trainerId, clientId]
  );
  if (linked.length) throw new TrainerRequestError(`${personName(trainer)} is already your trainer`);

  const note = String(message || '').trim();
  const { rows: inserted } = await pool.query(
    `INSERT INTO trainer_requests (client_id, trainer_id, message)
     VALUES ($1, $2, $3)
     ON CONFLICT (client_id, trainer_id) WHERE status = 'pending' DO NOTHING
     RETURNING id`,
    [clientId, trainerId, note]
  );
  if (!inserted.length) throw new TrainerRequestError(`You already asked ${personName(trainer)} — waiting for an answer`);

  await notifyTrainerOfRequest(trainer, clientId, note);
  return { id: inserted[0].id, status: 'pending' };
}

// DELETE /trainers/:trainerId/request: withdraw a request still waiting.
export async function cancelTrainerRequest(clientId, trainerId) {
  const { rowCount } = await pool.query(
    `UPDATE trainer_requests SET status = 'cancelled', responded_at = NOW()
      WHERE client_id = $1 AND trainer_id = $2 AND status = 'pending'`,
    [clientId, trainerId]
  );
  if (!rowCount) throw new TrainerRequestError('No request waiting for this trainer', 404);
  return { status: null };
}

// Dashboard: requests waiting for this trainer, oldest first.
export async function listPendingRequestsForTrainer(trainerId) {
  const { rows } = await pool.query(
    `SELECT tr.id, tr.message, tr.created_at, u.id AS client_id,
            u.first_name, u.last_name, u.username, u.email, u.phone
       FROM trainer_requests tr
       JOIN users u ON u.id = tr.client_id
      WHERE tr.trainer_id = $1 AND tr.status = 'pending'
      ORDER BY tr.created_at, tr.id`,
    [trainerId]
  );
  return rows;
}

// Dashboard Accept / Decline. Only a pending request addressed to this
// trainer; returns false otherwise (already answered, cancelled, someone
// else's). Accept links the client in the same transaction.
export async function respondToTrainerRequest(trainerId, requestId, accept) {
  const client = await pool.connect();
  let request;
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id, client_id FROM trainer_requests
        WHERE id = $1 AND trainer_id = $2 AND status = 'pending'
        FOR UPDATE`,
      [requestId, trainerId]
    );
    request = rows[0];
    if (!request) {
      await client.query('ROLLBACK');
      return false;
    }
    if (accept) {
      await client.query(
        'INSERT INTO trainer_clients (trainer_id, client_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [trainerId, request.client_id]
      );
    }
    await client.query(
      'UPDATE trainer_requests SET status = $1, responded_at = NOW() WHERE id = $2',
      [accept ? 'accepted' : 'declined', requestId]
    );
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
  await notifyClientOfAnswer(trainerId, request.client_id, accept);
  return true;
}

export function buildRequestPush(clientName, note) {
  return {
    title: '🏋️ New training request',
    body: note ? `${clientName} wants to train with you: “${note.slice(0, 120)}”` : `${clientName} wants to train with you`,
    data: { kind: 'trainer_request' },
  };
}

export function buildAnswerPush(trainerName, accept) {
  return accept
    ? { title: '✅ Request accepted', body: `${trainerName} accepted your request. You're now training together.`, data: { kind: 'trainer_request_reply', status: 'accepted' } }
    : { title: 'Training request', body: `${trainerName} isn't taking your request right now.`, data: { kind: 'trainer_request_reply', status: 'declined' } };
}

async function notifyTrainerOfRequest(trainer, clientId, note) {
  try {
    const { rows } = await pool.query('SELECT first_name, last_name, username FROM users WHERE id = $1', [clientId]);
    const clientName = personName(rows[0]);
    const push = buildRequestPush(clientName, note);
    await sendPushToUser(trainer.id, push.title, push.body, push.data);
    if (trainer.email) await sendTrainerRequestEmail(trainer.email, { trainerName: personName(trainer), clientName, note });
  } catch (err) {
    console.error('[trainer-request] notify trainer failed:', err.message);
  }
}

async function notifyClientOfAnswer(trainerId, clientId, accept) {
  try {
    const { rows } = await pool.query('SELECT first_name, last_name, username FROM users WHERE id = $1', [trainerId]);
    const push = buildAnswerPush(personName(rows[0]), accept);
    await sendPushToUser(clientId, push.title, push.body, push.data);
  } catch (err) {
    console.error('[trainer-request] notify client failed:', err.message);
  }
}
