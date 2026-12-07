// A trainer's clients and the clients' workouts. Shared by the two places a
// trainer looks at them:
// - the /trainer website (routes/trainer.js, cookie login), and
// - the phone app's My Clients screens (routes/trainers.js, JWT login).
//
// Access rule for both: the caller's users.role is 'trainer' (checked against
// the database, not the token, so a removed trainer loses access at once) and
// the client is linked to them in trainer_clients ("Add a Client" on the
// website, or an accepted "Request to train" — trainerRequests.js).

import pool from './dbPool.js';
import db from './db.js';
import { sessionDisplayNameSql } from './workoutDayName.js';
import { personName } from './trainerRequests.js';

export const isTrainerRole = (role) => String(role || '').trim().toLowerCase() === 'trainer';

// Most sessions a trainer sees for one client (newest first).
export const CLIENT_HISTORY_LIMIT = 100;

export async function userIsTrainer(userId) {
  const { rows } = await pool.query('SELECT role FROM users WHERE id = $1', [userId]);
  return isTrainerRole(rows[0]?.role);
}

export async function isTrainersClient(trainerId, clientId) {
  const { rows } = await pool.query(
    'SELECT 1 FROM trainer_clients WHERE trainer_id = $1 AND client_id = $2',
    [trainerId, clientId]
  );
  return rows.length > 0;
}

// The trainer's clients, A–Z, with their completed-workout count and the
// date of their last completed workout.
export async function listTrainerClients(trainerId) {
  const { rows } = await pool.query(
    `SELECT u.id, u.email, u.phone, u.first_name, u.last_name, u.username, u.plan, u.created_at,
            tc.created_at AS assigned_at,
            (SELECT COUNT(*) FROM sessions WHERE user_id = u.id AND completed = true) AS completed_sessions,
            (SELECT MAX(date) FROM sessions WHERE user_id = u.id AND completed = true) AS last_workout
       FROM trainer_clients tc
       JOIN users u ON tc.client_id = u.id
      WHERE tc.trainer_id = $1
      ORDER BY u.first_name, u.last_name`,
    [trainerId]
  );
  return rows;
}

// App shape of a listTrainerClients row (no email/phone: the app doesn't
// show them).
export function clientJson(row) {
  return {
    id: row.id,
    name: personName(row),
    firstName: row.first_name || '',
    lastName: row.last_name || '',
    username: row.username || '',
    plan: row.plan || 'Free',
    completedSessions: Number(row.completed_sessions) || 0,
    lastWorkout: row.last_workout || null,
    assignedAt: row.assigned_at || null,
  };
}

export async function getClientProfile(clientId) {
  const { rows } = await pool.query(
    'SELECT id, first_name, last_name, username, email, plan FROM users WHERE id = $1',
    [clientId]
  );
  return rows[0] || null;
}

// The client's workouts, newest first. Leaves out the empty shells the app
// creates when a workout is merely opened (nothing logged, not completed).
export async function listClientSessions(clientId, limit = CLIENT_HISTORY_LIMIT) {
  const { rows } = await pool.query(
    `SELECT s.id, s.date, s.completed, s.created_at,
            ${sessionDisplayNameSql('s', 't.name', 'Unknown')} AS template_name,
            COUNT(se.id) AS total_sets,
            COUNT(se.id) FILTER (WHERE se.is_completed = TRUE) AS completed_sets,
            COUNT(DISTINCT se.exercise_name) AS exercise_count
       FROM sessions s
       LEFT JOIN templates t ON t.id = s.template_id
       LEFT JOIN session_entries se ON se.session_id = s.id
      WHERE s.user_id = $1
      GROUP BY s.id, t.name
     HAVING s.completed = TRUE
         OR COALESCE(BOOL_OR(se.weight <> 0 OR se.reps > 0 OR se.cardio_value > 0 OR se.is_completed = TRUE), FALSE)
      ORDER BY s.date DESC, s.created_at DESC
      LIMIT $2`,
    [clientId, limit]
  );
  return rows;
}

export function sessionSummaryJson(row) {
  return {
    id: row.id,
    date: row.date,
    completed: !!row.completed,
    templateName: row.template_name,
    totalSets: Number(row.total_sets) || 0,
    completedSets: Number(row.completed_sets) || 0,
    exerciseCount: Number(row.exercise_count) || 0,
  };
}

// One of the client's sessions in the shape the app's own session detail
// uses (db.getSession), minus the parts only the owner needs. null = not
// this client's session.
export async function getClientSession(clientId, sessionId) {
  const session = await db.getSession(clientId, sessionId);
  if (!session) return null;
  const { workoutData: _workoutData, canRename: _canRename, customName: _customName, ...rest } = session;
  return rest;
}

// Entries grouped per exercise, in the order they were logged:
// [{ name, sets: [entry, ...] }].
export function groupEntriesByExercise(entries) {
  const groups = [];
  const byName = new Map();
  for (const entry of entries || []) {
    if (!byName.has(entry.exerciseName)) {
      byName.set(entry.exerciseName, groups.length);
      groups.push({ name: entry.exerciseName, sets: [] });
    }
    groups[byName.get(entry.exerciseName)].sets.push(entry);
  }
  return groups;
}

// true when a link was removed.
export async function removeTrainerClient(trainerId, clientId) {
  const { rowCount } = await pool.query(
    'DELETE FROM trainer_clients WHERE trainer_id = $1 AND client_id = $2',
    [trainerId, clientId]
  );
  return rowCount > 0;
}
