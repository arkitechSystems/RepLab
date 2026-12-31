import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { clientIp } from '../clientIp.js';
import { createAuthLimits } from '../authLimits.js';

const saved = { RENDER: process.env.RENDER, NODE_ENV: process.env.NODE_ENV };
beforeEach(() => { process.env.RENDER = 'true'; process.env.NODE_ENV = 'production'; });
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

function makeApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json(), clientIp);
  const limits = createAuthLimits();
  app.post('/login', limits.loginAddress, limits.loginAccount, (req, res) => res.sendStatus(req.body.ok ? 200 : 401));
  app.post('/signup', limits.signup, (_req, res) => res.sendStatus(201));
  app.post('/trainer/login', express.urlencoded({ extended: false }), limits.trainerAddress, limits.trainerAccount,
    (req, res) => res.redirect(req.body.password === 'right' ? '/trainer' : '/trainer/login?error=Invalid+credentials'));
  app.get('/ip', (req, res) => res.send(req.ip));
  return app;
}
let hop = 0; // Cloudflare's own address changes from request to request
const send = (r, visitor) => r.set('X-Forwarded-For', `172.70.0.${(hop++ % 200) + 1}`).set('CF-Connecting-IP', visitor);
const login = (app, visitor, identifier, ok = false) => send(request(app).post('/login'), visitor).send({ identifier, ok });

describe('clientIp', () => {
  it('uses the visitor address from Cloudflare on Render', async () => {
    expect((await send(request(makeApp()).get('/ip'), '203.0.113.7')).text).toBe('203.0.113.7');
  });
  it('ignores the header off Render, and ignores nonsense', async () => {
    expect((await send(request(makeApp()).get('/ip'), 'not-an-ip')).text).toMatch(/^172\.70\./);
    delete process.env.RENDER;
    expect((await send(request(makeApp()).get('/ip'), '203.0.113.7')).text).toMatch(/^172\.70\./);
  });
});

describe('sign-in limits', () => {
  it('stops guessing one account after 15 wrong passwords, without blocking anyone else', async () => {
    const app = makeApp();
    for (let i = 0; i < 15; i++) expect((await login(app, '203.0.113.7', 'a@example.com')).status).toBe(401);
    expect((await login(app, '203.0.113.7', ' A@Example.com')).status).toBe(429);
    expect((await login(app, '203.0.113.7', 'b@example.com', true)).status).toBe(200); // same Wi-Fi
    expect((await login(app, '203.0.113.8', 'a@example.com', true)).status).toBe(200); // elsewhere
  });
  it('does not count correct passwords', async () => {
    const app = makeApp();
    for (let i = 0; i < 70; i++) expect((await login(app, '203.0.113.7', 'a@example.com', true)).status).toBe(200);
  });
  it('stops one address trying many accounts after 60 wrong passwords', async () => {
    const app = makeApp();
    for (let i = 0; i < 60; i++) expect((await login(app, '203.0.113.7', `u${i}@example.com`)).status).toBe(401);
    expect((await login(app, '203.0.113.7', 'z@example.com')).status).toBe(429);
  });
  it('limits the trainer login form the same way, and says so on the form', async () => {
    const app = makeApp();
    const trainer = async (visitor, identifier, password = 'wrong') => (await send(request(app).post('/trainer/login'), visitor)
      .type('form').send({ identifier, password })).headers.location;
    for (let i = 0; i < 20; i++) expect(await trainer('203.0.113.7', 'a@example.com', 'right')).toBe('/trainer');
    for (let i = 0; i < 15; i++) expect(await trainer('203.0.113.7', 'a@example.com')).toContain('Invalid');
    expect(await trainer('203.0.113.7', ' A@Example.com', 'right')).toContain('15+minutes');
    expect(await trainer('203.0.113.7', 'b@example.com', 'right')).toBe('/trainer'); // same Wi-Fi
    expect(await trainer('203.0.113.8', 'a@example.com', 'right')).toBe('/trainer'); // elsewhere
    for (let i = 0; i < 44; i++) await trainer('203.0.113.7', `u${i}@example.com`); // 60 wrong in all
    expect(await trainer('203.0.113.7', 'c@example.com', 'right')).toContain('15+minutes');
  });
  it('lets a group on one address sign up, up to 60', async () => {
    const app = makeApp();
    for (let i = 0; i < 60; i++) expect((await send(request(app).post('/signup'), '203.0.113.7')).status).toBe(201);
    expect((await send(request(app).post('/signup'), '203.0.113.7')).status).toBe(429);
  });
});
