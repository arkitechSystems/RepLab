// Logging out removes this phone's push token, so the next person to use the
// phone doesn't get the old account's notifications. Also: broken addresses
// from bots get a 400 and aren't recorded as errors.
import { it, expect, vi, beforeEach } from 'vitest';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = 'test-secret-key-at-least-thirty-two-chars-long';
process.env.NODE_ENV = 'test';

vi.mock('../dbPool.js', () => ({ default: { query: vi.fn(), on: vi.fn(), connect: vi.fn() } }));
vi.mock('../initDb.js', () => ({ default: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@sentry/node', () => ({ init: vi.fn(), captureException: vi.fn() }));
const bumpTokenVersion = vi.fn();
vi.mock('../db.js', () => ({ default: { bumpTokenVersion } }));

const { default: request } = await import('supertest');
const { default: pool } = await import('../dbPool.js');
const { app } = await import('../index.js');
const auth = `Bearer ${jwt.sign({ userId: 7, tokenVersion: 0, type: 'access' }, process.env.JWT_SECRET)}`;
const order = [];
const removed = () => pool.query.mock.calls.filter(([sql]) => /DELETE FROM device_tokens/.test(sql));

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  pool.query.mockImplementation(async (sql) => {
    if (/DELETE FROM device_tokens/.test(sql)) order.push('token');
    return { rows: [{ id: 7, token_version: 0 }] };
  });
  bumpTokenVersion.mockImplementation(async () => { order.push('signout'); });
});

it('removes only this account\'s copy of the token, then signs out', async () => {
  const res = await request(app).post('/auth/logout').set('Authorization', auth).send({ pushToken: 'phone-1' });
  expect(res.status).toBe(200);
  expect(removed()).toHaveLength(1);
  expect(removed()[0][1]).toEqual(['phone-1', 7]);
  expect(order).toEqual(['token', 'signout']);
});

it('still signs out with no token, as the website and older apps do', async () => {
  const res = await request(app).post('/auth/logout').set('Authorization', auth);
  expect(res.status).toBe(200);
  expect(removed()).toHaveLength(0);
  expect(order).toEqual(['signout']);
});

it('answers a broken address with 400 and records nothing', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const res = await request(app).get('/%c0');
  expect(res.status).toBe(400);
  expect(logged).not.toHaveBeenCalled();
  logged.mockRestore();
});
