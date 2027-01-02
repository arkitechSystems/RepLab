import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import firebaseAuthProxy from '../firebaseAuthProxy.js';

const fetchImpl = vi.fn();
function makeApp() {
  const app = express();
  app.use(firebaseAuthProxy({ host: 'example-project.firebaseapp.com', fetchImpl }));
  app.use(express.json());
  app.post('/auth/login', (req, res) => res.json(req.body));
  app.get('*', (_req, res) => res.send('the app'));
  return app;
}
beforeEach(() => {
  fetchImpl.mockReset();
  fetchImpl.mockImplementation(async () => new Response('<html>sign-in page</html>', {
    headers: { 'content-type': 'text/html', 'cache-control': 'max-age=1800', 'set-cookie': 'x=1', 'strict-transport-security': 'max-age=1' },
  }));
});

describe('Firebase sign-in pages on our address', () => {
  it('passes the page and its query through, without our cookies or login', async () => {
    const res = await request(makeApp()).get('/__/auth/handler?code=a%2Fb&state=c')
      .set('Cookie', 'admin=secret').set('Authorization', 'Bearer secret').set('User-Agent', 'iPhone');
    expect(res.status).toBe(200);
    expect(res.text).toContain('sign-in page');
    expect(res.headers['set-cookie']).toBeUndefined();
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://example-project.firebaseapp.com/__/auth/handler?code=a%2Fb&state=c');
    expect(options.headers['user-agent']).toBe('iPhone');
    expect(JSON.stringify(options.headers)).not.toContain('secret');
  });

  it("passes Apple's form answer through unchanged and never cached", async () => {
    const form = 'state=abc&code=x%2By&id_token=t';
    const res = await request(makeApp()).post('/__/auth/handler').type('form').send(form);
    expect(fetchImpl.mock.calls[0][1].body.toString()).toBe(form);
    expect(fetchImpl.mock.calls[0][1].headers['content-type']).toMatch(/x-www-form-urlencoded/);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('only reaches the sign-in pages', async () => {
    const app = makeApp();
    for (const path of ['/__/auth/%2e%2e/%2e%2e/secret', '/__/auth/a/b', '/__/auth//evil.com', '/__/auth/..%2f']) {
      expect((await request(app).get(path)).text).not.toContain('sign-in page');
    }
    expect((await request(app).get('/__/other')).text).toBe('the app');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("says so when Firebase doesn't answer, and leaves other requests alone", async () => {
    fetchImpl.mockRejectedValue(new Error('down'));
    const app = makeApp();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await request(app).get('/__/auth/handler')).status).toBe(502);
    expect((await request(app).post('/auth/login').send({ a: 1 })).body).toEqual({ a: 1 });
  });
});
