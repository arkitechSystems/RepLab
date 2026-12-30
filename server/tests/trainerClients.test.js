// A trainer's clients and their workouts (trainerClients.js): the app's JWT
// routes under /trainers/clients and the /trainer website's client pages and
// create-program API. Fake pool routed by SQL text — never touches a real
// database.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { TECHNIQUE_OPTIONS } from '../workoutOptions.js';

process.env.JWT_SECRET = 'test-secret-key-at-least-thirty-two-chars-long';

const state = vi.hoisted(() => ({ calls: [], pushes: [], extra: null, plan: 'Pro' }));

const TRAINER = 37;
const CLIENT = 10;
const STRANGER = 11; // a client of someone else
const PLAIN_USER = 12; // not a trainer

const ROLES = { [TRAINER]: 'trainer', [CLIENT]: 'client', [STRANGER]: 'client', [PLAIN_USER]: ' Client ' };

function handle(sql, params) {
  const extra = state.extra?.(sql, params);
  if (extra) return extra;
  if (sql.startsWith('SELECT id, token_version FROM users')) return { rows: [{ id: params[0], token_version: 0 }] };
  if (sql.startsWith('SELECT role FROM users')) return { rows: ROLES[params[0]] ? [{ role: ROLES[params[0]] }] : [] };
  if (sql.startsWith('SELECT 1 FROM trainer_clients')) {
    return { rows: params[0] === TRAINER && params[1] === CLIENT ? [{}] : [] };
  }
  if (sql.startsWith('SELECT u.id, u.email')) {
    return { rows: [{ id: CLIENT, first_name: 'Dana', last_name: 'Fowler', username: 'dfowler11', plan: 'Free', completed_sessions: '12', last_workout: '2026-12-01', assigned_at: '2026-11-01T00:00:00Z' }] };
  }
  if (sql.startsWith('SELECT tr.id, tr.message')) {
    return { rows: [{ id: 5, message: 'Help me squat', created_at: '2026-12-02T00:00:00Z', client_id: 20, first_name: 'Sam', last_name: '', username: 'sam' }] };
  }
  if (sql.startsWith('SELECT id, first_name, last_name, username, email, plan FROM users')) {
    return { rows: [{ id: params[0], first_name: 'Dana', last_name: 'Fowler', username: 'dfowler11', email: 'd@example.com', plan: 'Free' }] };
  }
  if (sql.startsWith('SELECT s.id, s.date, s.completed')) {
    return { rows: [{ id: 900, date: '2026-12-01', completed: true, created_at: 'x', template_name: 'Upper A', total_sets: '9', completed_sets: '8', exercise_count: '3' }] };
  }
  if (sql.startsWith('DELETE FROM trainer_clients')) return { rows: [], rowCount: 1 };
  if (sql.startsWith('SELECT id, client_id FROM trainer_requests')) return { rows: params[0] === 5 && params[1] === TRAINER ? [{ id: 5, client_id: 20 }] : [] };
  if (sql.startsWith('SELECT first_name, last_name, username FROM users')) return { rows: [{ first_name: 'Will', last_name: 'Martin' }] };
  if (sql.includes('FROM trainer_sessions ts')) {
    return { rows: [{ user_id: TRAINER, email: 'coach@example.com', first_name: 'Will', last_name: 'Martin', role: 'trainer', plan: state.plan }] };
  }
  if (sql.startsWith('SELECT id FROM exercises WHERE id = ANY')) return { rows: [{ id: 101 }] };
  if (sql.startsWith('INSERT INTO programs')) return { rows: [{ id: 300, name: params[1] }] };
  if (sql.startsWith('INSERT INTO templates')) return { rows: [{ id: 400 + state.calls.filter((c) => c.sql.startsWith('INSERT INTO templates')).length }] };
  return { rows: [], rowCount: 0 };
}

vi.mock('../dbPool.js', () => {
  const query = vi.fn(async (sql, params = []) => {
    const flat = sql.replace(/\s+/g, ' ').trim();
    state.calls.push({ sql: flat, params });
    return handle(flat, params);
  });
  return { default: { query, connect: async () => ({ query, release: () => {} }), on: () => {} } };
});
vi.mock('../db.js', () => ({
  default: {
    getTrainerDirectory: vi.fn(async () => []),
    getSession: vi.fn(async (userId, sessionId) => (userId === CLIENT && sessionId === 900 ? {
      id: 900, date: '2026-12-01', templateName: 'Upper A', programName: 'Strength Block', completed: true,
      canRename: true, customName: null, workoutData: { secret: true }, elapsedSecs: 0,
      entries: [
        { id: 1, exerciseName: 'Bench Press', setNumber: 1, weight: 185, reps: 8, isCompleted: true, cardioMetric: null, cardioValue: null },
        { id: 2, exerciseName: 'Bench Press', setNumber: 2, weight: 185, reps: 7, isCompleted: false, cardioMetric: null, cardioValue: null },
        { id: 3, exerciseName: 'Treadmill', setNumber: 1, weight: 0, reps: 0, isCompleted: true, cardioMetric: 'time', cardioValue: 20 },
      ],
    } : null)),
    getExercises: vi.fn(async () => []),
    getMuscleGroups: vi.fn(async () => []),
  },
  clearDayNamesForTemplate: vi.fn(),
}));
vi.mock('../routes/push.js', () => ({
  sendPushToUser: vi.fn(async (...args) => { state.pushes.push(args); return { sent: 1 }; }),
}));
vi.mock('../email.js', () => ({ sendTrainerRequestEmail: vi.fn(async () => {}) }));

const { default: request } = await import('supertest');
const { default: trainersRouter } = await import('../routes/trainers.js');
const { default: trainerRouter } = await import('../routes/trainer.js');
const { groupEntriesByExercise, isTrainerRole } = await import('../trainerClients.js');
const { clientProgramBody } = await import('../schemas/staff.js');

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/trainers', trainersRouter);
app.use('/trainer', trainerRouter);

const auth = (userId) => `Bearer ${jwt.sign({ userId, role: 'client', type: 'access' }, process.env.JWT_SECRET, { expiresIn: '1h' })}`;
const WEB = 'trainer_session=abc';

beforeEach(() => {
  state.calls = []; state.pushes = []; state.extra = null; state.plan = 'Pro';
});

describe('app: My Clients (JWT)', () => {
  it('lists clients (count + last workout) and waiting requests', async () => {
    const res = await request(app).get('/trainers/clients').set('Authorization', auth(TRAINER));
    expect(res.status).toBe(200);
    expect(res.body.clients).toEqual([{
      id: CLIENT, name: 'Dana Fowler', firstName: 'Dana', lastName: 'Fowler', username: 'dfowler11', plan: 'Free',
      completedSessions: 12, lastWorkout: '2026-12-01', assignedAt: '2026-11-01T00:00:00Z',
    }]);
    expect(res.body.requests).toEqual([{ id: 5, clientId: 20, name: 'Sam', username: 'sam', message: 'Help me squat', createdAt: '2026-12-02T00:00:00Z' }]);
  });

  it('refuses users who are not trainers (403) and signed-out callers (401)', async () => {
    for (const path of ['/trainers/clients', `/trainers/clients/${CLIENT}`, `/trainers/clients/${CLIENT}/sessions/900`]) {
      const res = await request(app).get(path).set('Authorization', auth(PLAIN_USER));
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('Trainer access required');
    }
    expect((await request(app).post('/trainers/clients/requests/5/accept').set('Authorization', auth(CLIENT))).status).toBe(403);
    expect((await request(app).delete(`/trainers/clients/${CLIENT}`).set('Authorization', auth(CLIENT))).status).toBe(403);
    expect((await request(app).get('/trainers/clients')).status).toBe(401);
  });

  it("refuses someone else's client (403) on history, session and remove", async () => {
    const history = await request(app).get(`/trainers/clients/${STRANGER}`).set('Authorization', auth(TRAINER));
    expect(history.status).toBe(403);
    expect(history.body.error).toBe('Not your client');
    expect((await request(app).get(`/trainers/clients/${STRANGER}/sessions/900`).set('Authorization', auth(TRAINER))).status).toBe(403);
    const del = await request(app).delete(`/trainers/clients/${STRANGER}`).set('Authorization', auth(TRAINER));
    expect(del.status).toBe(403);
    expect(state.calls.some((c) => c.sql.startsWith('DELETE FROM trainer_clients'))).toBe(false);
  });

  it('rejects ids that are not numbers with a 400 naming the param', async () => {
    const res = await request(app).get('/trainers/clients/abc').set('Authorization', auth(TRAINER));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'clientId: must be an id number', field: 'clientId' });
  });

  it("shows a client's history", async () => {
    const res = await request(app).get(`/trainers/clients/${CLIENT}`).set('Authorization', auth(TRAINER));
    expect(res.status).toBe(200);
    expect(res.body.client).toEqual({ id: CLIENT, name: 'Dana Fowler', username: 'dfowler11', plan: 'Free' });
    expect(res.body.sessions).toEqual([{ id: 900, date: '2026-12-01', completed: true, templateName: 'Upper A', totalSets: 9, completedSets: 8, exerciseCount: 3 }]);
  });

  it("shows one session's sets, without the owner-only fields", async () => {
    const res = await request(app).get(`/trainers/clients/${CLIENT}/sessions/900`).set('Authorization', auth(TRAINER));
    expect(res.status).toBe(200);
    expect(res.body.templateName).toBe('Upper A');
    expect(res.body.entries).toHaveLength(3);
    expect(res.body).not.toHaveProperty('workoutData');
    expect(res.body).not.toHaveProperty('canRename');
    const missing = await request(app).get(`/trainers/clients/${CLIENT}/sessions/901`).set('Authorization', auth(TRAINER));
    expect(missing.status).toBe(404);
  });

  it('accepts a request through trainerRequests (links the client, pushes the answer)', async () => {
    const res = await request(app).post('/trainers/clients/requests/5/accept').set('Authorization', auth(TRAINER));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, status: 'accepted' });
    expect(state.calls.find((c) => c.sql.startsWith('INSERT INTO trainer_clients')).params).toEqual([TRAINER, 20]);
    expect(state.pushes[0][0]).toBe(20);
    expect(state.pushes[0][1]).toBe('✅ Request accepted');
  });

  it("declines, and 404s a request that isn't the caller's", async () => {
    const res = await request(app).post('/trainers/clients/requests/5/decline').set('Authorization', auth(TRAINER));
    expect(res.body.status).toBe('declined');
    expect(state.calls.some((c) => c.sql.startsWith('INSERT INTO trainer_clients'))).toBe(false);
    expect((await request(app).post('/trainers/clients/requests/6/accept').set('Authorization', auth(TRAINER))).status).toBe(404);
  });

  it('removes a client', async () => {
    const res = await request(app).delete(`/trainers/clients/${CLIENT}`).set('Authorization', auth(TRAINER));
    expect(res.status).toBe(200);
    expect(state.calls.find((c) => c.sql.startsWith('DELETE FROM trainer_clients')).params).toEqual([TRAINER, CLIENT]);
  });
});

describe('website: client pages', () => {
  it('history rows link to each workout', async () => {
    const res = await request(app).get(`/trainer/clients/${CLIENT}/history`).set('Cookie', WEB);
    expect(res.status).toBe(200);
    expect(res.text).toContain(`/trainer/clients/${CLIENT}/sessions/900`);
    expect(res.text).toContain('Upper A');
  });

  it('session page shows each exercise and its sets', async () => {
    const res = await request(app).get(`/trainer/clients/${CLIENT}/sessions/900`).set('Cookie', WEB);
    expect(res.status).toBe(200);
    expect(res.text).toContain('Bench Press');
    expect(res.text).toContain('Treadmill');
    expect(res.text).toContain('20 min');
    expect(res.text).toContain('2 of 3 sets checked off');
  });

  it("sends other trainers' clients back to My Clients", async () => {
    for (const path of [`/trainer/clients/${STRANGER}/history`, `/trainer/clients/${STRANGER}/sessions/900`, `/trainer/clients/${STRANGER}/create-program`]) {
      const res = await request(app).get(path).set('Cookie', WEB);
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe('/trainer/clients');
    }
  });

  it('create-program page: builder for Pro, upgrade note for Free', async () => {
    const pro = await request(app).get(`/trainer/clients/${CLIENT}/create-program`).set('Cookie', WEB);
    expect(pro.status).toBe(200);
    expect(pro.text).toContain('Create a Program for Dana Fowler');
    expect(pro.text).toContain('/trainer/api/clients/');
    // The builder's inline script is valid JavaScript.
    const scripts = [...pro.text.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const builder = scripts.find((s) => s.includes('saveProgram'));
    expect(() => new Function(builder)).not.toThrow();
    state.plan = 'Free';
    const free = await request(app).get(`/trainer/clients/${CLIENT}/create-program`).set('Cookie', WEB);
    expect(free.text).toContain('Pro or Elite plan');
    expect(free.text).not.toContain('saveProgram');
  });
});

describe('website: POST /trainer/api/clients/:clientId/programs', () => {
  const body = {
    name: 'Strength Block',
    programType: 'strength',
    startWeekday: 1,
    workouts: [
      { name: 'Upper A', exercises: [
        { name: 'Warm Up', isSectionHeader: true, sectionNotes: '5 min bike' },
        { name: 'Bench Press', exerciseId: 101, supersetLabel: 'A1', programNotes: 'Pause at the chest', sets: [
          { setType: 'warm_up', plannedReps: 10, suggestedWeight: 95, repRange: '8-12', restSeconds: 60, setLabel: '1A' },
          { setType: 'nonsense', plannedReps: 8, suggestedWeight: 185 },
        ] },
        { name: 'My Custom Move', exerciseId: 999, technique: 'nonsense', sets: [{ plannedReps: 12 }] },
        { name: 'Pushups', technique: 'finisher', sets: [{ targetText: 'AMRAP', setTimerSeconds: 120 }] },
      ] },
      { name: 'Rest', isRest: true },
      { name: 'Upper A', exercises: [] },
    ],
  };

  it('creates the program as whole weeks with every template field', async () => {
    const res = await request(app).post(`/trainer/api/clients/${CLIENT}/programs`).set('Cookie', WEB).send(body);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ program: { id: 300, name: 'Strength Block' }, days: 7 });

    const program = state.calls.find((c) => c.sql.startsWith('INSERT INTO programs'));
    expect(program.params).toEqual([CLIENT, 'Strength Block', '', 'strength', JSON.stringify({ startWeekday: 1 })]);

    const templates = state.calls.filter((c) => c.sql.startsWith('INSERT INTO templates'));
    expect(templates).toHaveLength(7); // 3 days + 4 rest days to finish the week
    expect(templates.map((t) => t.params[4])).toEqual([false, true, false, true, true, true, true]);

    const rows = state.calls.filter((c) => c.sql.startsWith('INSERT INTO template_exercises'));
    const header = rows.find((r) => r.sql.includes('is_section_header'));
    expect(header.params.slice(1)).toEqual(['Warm Up', 0, '5 min bike']);
    const sets = rows.filter((r) => r.sql.includes('superset_label'));
    // [template, exercise_id, name, set_type, set_number, reps, weight, sort, rep_range, notes, superset,
    //  technique, goal text, rest, timer, label]
    expect(sets.map((r) => r.params.slice(1))).toEqual([
      [101, 'Bench Press', 'warm_up', 1, 10, 95, 1, '8-12', 'Pause at the chest', 'A1', null, null, 60, null, '1A'],
      [101, 'Bench Press', 'straight', 2, 8, 185, 1, '', 'Pause at the chest', 'A1', null, null, null, null, null],
      [null, 'My Custom Move', 'straight', 1, 12, 0, 2, '', '', null, null, null, null, null, null],
      [null, 'Pushups', 'straight', 1, 0, 0, 3, '', '', null, 'finisher', 'AMRAP', null, 120, null],
    ]);
  });

  it('refuses a Free trainer and a client who is not theirs', async () => {
    state.plan = 'Free';
    expect((await request(app).post(`/trainer/api/clients/${CLIENT}/programs`).set('Cookie', WEB).send(body)).status).toBe(403);
    state.plan = 'Pro';
    const res = await request(app).post(`/trainer/api/clients/${STRANGER}/programs`).set('Cookie', WEB).send(body);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Not your client');
    expect(state.calls.some((c) => c.sql.startsWith('INSERT INTO programs'))).toBe(false);
  });

  it('answers 409 when the client already has a program with that name', async () => {
    state.extra = (sql) => {
      if (sql.startsWith('INSERT INTO programs')) throw Object.assign(new Error('dupe'), { code: '23505' });
      return null;
    };
    const res = await request(app).post(`/trainer/api/clients/${CLIENT}/programs`).set('Cookie', WEB).send(body);
    expect(res.status).toBe(409);
  });

  it('schema: rejects a bad weekday or a non-number exercise id', () => {
    expect(clientProgramBody.safeParse({ name: 'x', startWeekday: 9 }).success).toBe(false);
    expect(clientProgramBody.safeParse({ name: 'x', workouts: [{ exercises: [{ exerciseId: 'abc' }] }] }).success).toBe(false);
    expect(clientProgramBody.safeParse(body).success).toBe(true);
  });

  it('schema: checks the optional set fields', () => {
    const ok = (set) => clientProgramBody.safeParse({ name: 'x', workouts: [{ exercises: [{ name: 'y', sets: [set] }] }] }).success;
    expect(ok({ restSeconds: null, setTimerSeconds: '', targetText: '', setLabel: '2A' })).toBe(true);
    expect(ok({ restSeconds: 601 })).toBe(false);
    expect(ok({ restSeconds: 1.5 })).toBe(false);
    expect(ok({ setTimerSeconds: 0 })).toBe(false);
    expect(ok({ targetText: 'x'.repeat(13) })).toBe(false);
  });

  it('technique list matches the app', async () => {
    const { SECTION_TITLE } = await import('../../client/src/utils/featuredProgram.js');
    const { superset, ...app } = SECTION_TITLE;
    expect(Object.fromEntries(TECHNIQUE_OPTIONS.map((t) => [t.value, t.label]))).toEqual(app);
  });
});

describe('helpers', () => {
  it('groups entries per exercise in logged order', () => {
    const groups = groupEntriesByExercise([
      { exerciseName: 'Squat', setNumber: 1 }, { exerciseName: 'Bench', setNumber: 1 }, { exerciseName: 'Squat', setNumber: 2 },
    ]);
    expect(groups.map((g) => [g.name, g.sets.length])).toEqual([['Squat', 2], ['Bench', 1]]);
  });

  it('trainer role ignores case and spaces', () => {
    expect(isTrainerRole(' Trainer ')).toBe(true);
    expect(isTrainerRole('client')).toBe(false);
    expect(isTrainerRole(null)).toBe(false);
  });
});
