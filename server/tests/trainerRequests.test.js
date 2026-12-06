// "Request to train" (trainerRequests.js) with a fake pool, push and email —
// never touches a real database. The table itself (cascade on account
// delete) is covered by cascade-delete.test.js against a real database.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({ handler: null, calls: [], pushes: [], emails: [] }));

vi.mock('../dbPool.js', () => {
  const query = vi.fn(async (sql, params = []) => {
    state.calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    return (await state.handler(sql.replace(/\s+/g, ' ').trim(), params)) || { rows: [], rowCount: 0 };
  });
  return { default: { query, connect: async () => ({ query, release: () => {} }) } };
});
vi.mock('../routes/push.js', () => ({
  sendPushToUser: vi.fn(async (...args) => { state.pushes.push(args); return { sent: 1 }; }),
}));
vi.mock('../email.js', () => ({
  sendTrainerRequestEmail: vi.fn(async (...args) => { state.emails.push(args); }),
}));

const {
  getMyTrainerStatuses, createTrainerRequest, cancelTrainerRequest, respondToTrainerRequest,
  TrainerRequestError, buildRequestPush, buildAnswerPush, personName,
} = await import('../trainerRequests.js');
const { trainerRequestBody } = await import('../schemas/misc.js');

const TRAINER = { id: 37, first_name: 'Will', last_name: 'Martin', username: 'Wmartin', email: 'coach@example.com', role: 'trainer' };
const CLIENT = { first_name: 'Dana', last_name: 'Fowler', username: 'Dfowler11' };

beforeEach(() => {
  state.calls = []; state.pushes = []; state.emails = [];
  state.handler = async () => ({ rows: [], rowCount: 0 });
});

// Routes the fake pool by SQL text for a typical request.
function requestFlow({ trainer = TRAINER, linked = false, inserted = true } = {}) {
  return async (sql) => {
    if (sql.startsWith('SELECT id, first_name, last_name, username, email, role FROM users')) return { rows: trainer ? [trainer] : [] };
    if (sql.startsWith('SELECT 1 FROM trainer_clients')) return { rows: linked ? [{}] : [] };
    if (sql.startsWith('INSERT INTO trainer_requests')) return { rows: inserted ? [{ id: 5 }] : [] };
    if (sql.startsWith('SELECT first_name, last_name, username FROM users')) return { rows: [CLIENT] };
    return { rows: [] };
  };
}

describe('statuses', () => {
  it("is 'client' for a linked trainer, else the latest pending/declined request", async () => {
    state.handler = async (sql) => {
      if (sql.startsWith('SELECT trainer_id FROM trainer_clients')) return { rows: [{ trainer_id: 3 }] };
      return { rows: [
        { trainer_id: 1, status: 'pending' }, { trainer_id: 2, status: 'declined' },
        { trainer_id: 3, status: 'pending' }, { trainer_id: 4, status: 'cancelled' }, { trainer_id: 5, status: 'accepted' },
      ] };
    };
    const out = await getMyTrainerStatuses(10);
    expect(out).toEqual(expect.arrayContaining([
      { trainerId: 1, status: 'pending' }, { trainerId: 2, status: 'declined' }, { trainerId: 3, status: 'client' },
    ]));
    expect(out).toHaveLength(3);
  });
});

describe('asking a trainer', () => {
  it('creates a pending request and tells the trainer by push and email', async () => {
    state.handler = requestFlow();
    await expect(createTrainerRequest(10, 37, '  Want to get strong  ')).resolves.toEqual({ id: 5, status: 'pending' });
    const insert = state.calls.find((c) => c.sql.startsWith('INSERT INTO trainer_requests'));
    expect(insert.params).toEqual([10, 37, 'Want to get strong']);
    expect(state.pushes).toEqual([[37, '🏋️ New training request', 'Dana Fowler wants to train with you: “Want to get strong”', { kind: 'trainer_request' }]]);
    expect(state.emails).toEqual([['coach@example.com', { trainerName: 'Will Martin', clientName: 'Dana Fowler', note: 'Want to get strong' }]]);
  });

  it('refuses yourself, a non-trainer, an existing trainer, and a second pending request', async () => {
    await expect(createTrainerRequest(37, 37)).rejects.toThrow("You can't request yourself as a trainer");
    state.handler = requestFlow({ trainer: { ...TRAINER, role: 'client' } });
    await expect(createTrainerRequest(10, 37)).rejects.toMatchObject({ status: 404, message: 'Trainer not found' });
    state.handler = requestFlow({ linked: true });
    await expect(createTrainerRequest(10, 37)).rejects.toThrow('Will Martin is already your trainer');
    state.handler = requestFlow({ inserted: false });
    await expect(createTrainerRequest(10, 37)).rejects.toThrow('You already asked Will Martin — waiting for an answer');
    expect(state.pushes).toHaveLength(0);
  });

  it('a failed notification does not fail the request', async () => {
    const push = await import('../routes/push.js');
    push.sendPushToUser.mockRejectedValueOnce(new Error('fcm down'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    state.handler = requestFlow();
    await expect(createTrainerRequest(10, 37)).resolves.toEqual({ id: 5, status: 'pending' });
    spy.mockRestore();
  });

  it('withdraw cancels only a pending request', async () => {
    state.handler = async () => ({ rows: [], rowCount: 1 });
    await expect(cancelTrainerRequest(10, 37)).resolves.toEqual({ status: null });
    state.handler = async () => ({ rows: [], rowCount: 0 });
    await expect(cancelTrainerRequest(10, 37)).rejects.toBeInstanceOf(TrainerRequestError);
  });
});

describe('trainer answers', () => {
  function answerFlow(found = true) {
    return async (sql) => {
      if (sql.startsWith('SELECT id, client_id FROM trainer_requests')) return { rows: found ? [{ id: 5, client_id: 10 }] : [] };
      if (sql.startsWith('SELECT first_name, last_name, username FROM users')) return { rows: [TRAINER] };
      return { rows: [], rowCount: 1 };
    };
  }

  it('accept links the client in the same transaction and tells them', async () => {
    state.handler = answerFlow();
    await expect(respondToTrainerRequest(37, 5, true)).resolves.toBe(true);
    const sqls = state.calls.map((c) => c.sql);
    expect(sqls[0]).toBe('BEGIN');
    expect(sqls).toContain('INSERT INTO trainer_clients (trainer_id, client_id) VALUES ($1, $2) ON CONFLICT DO NOTHING');
    expect(state.calls.find((c) => c.sql.startsWith('UPDATE trainer_requests')).params).toEqual(['accepted', 5]);
    expect(sqls.indexOf('COMMIT')).toBeGreaterThan(sqls.findIndex((s) => s.startsWith('UPDATE trainer_requests')));
    expect(state.pushes).toEqual([[10, '✅ Request accepted', "Will Martin accepted your request. You're now training together.", { kind: 'trainer_request_reply', status: 'accepted' }]]);
  });

  it('decline does not link the client', async () => {
    state.handler = answerFlow();
    await respondToTrainerRequest(37, 5, false);
    expect(state.calls.some((c) => c.sql.startsWith('INSERT INTO trainer_clients'))).toBe(false);
    expect(state.calls.find((c) => c.sql.startsWith('UPDATE trainer_requests')).params).toEqual(['declined', 5]);
  });

  it("someone else's or an already-answered request changes nothing", async () => {
    state.handler = answerFlow(false);
    await expect(respondToTrainerRequest(37, 5, true)).resolves.toBe(false);
    expect(state.calls.map((c) => c.sql)).toContain('ROLLBACK');
    expect(state.pushes).toHaveLength(0);
  });
});

describe('wording and body', () => {
  it('names and pushes', () => {
    expect(personName({ username: 'x' })).toBe('x');
    expect(personName({})).toBe('A RepLab member');
    expect(buildRequestPush('Dana', '').body).toBe('Dana wants to train with you');
    expect(buildAnswerPush('Will', false).body).toBe("Will isn't taking your request right now.");
  });

  it('note is optional text up to 500 characters', () => {
    expect(trainerRequestBody.safeParse({}).success).toBe(true);
    expect(trainerRequestBody.safeParse({ message: 'hi' }).success).toBe(true);
    expect(trainerRequestBody.safeParse({ message: 'x'.repeat(501) }).success).toBe(false);
    expect(trainerRequestBody.safeParse({ message: 5 }).success).toBe(false);
  });
});
