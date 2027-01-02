// Serves Firebase's web sign-in pages (/__/auth/handler and friends) from our
// own address, passing each request on to the Firebase project's site.
//
// Why: RepLab opened from an iPhone Home Screen icon can't get the answer back
// from Google or Apple when the sign-in page is on firebaseapp.com, because
// Safari keeps the two sites' storage apart. On our own address it can.
// Firebase documents this setup as "proxy auth requests to firebaseapp.com":
// https://firebase.google.com/docs/auth/web/redirect-best-practices
//
// Only these pages on this one host are reachable, and only the few headers
// below are passed on: never our cookies or a RepLab login.
import express from 'express';
import rateLimit from 'express-rate-limit';

const PAGE = /^\/__\/auth\/[\w-]+(\.[\w-]+)*$/;
const SEND = ['accept', 'accept-language', 'content-type', 'user-agent'];
const RETURN = ['content-type', 'cache-control', 'location'];

export default function firebaseAuthProxy({
  host = 'replabapp-c3a0d.firebaseapp.com',
  fetchImpl = fetch,
} = {}) {
  const router = express.Router();
  router.use('/__/auth', rateLimit({ windowMs: 60_000, max: 300, standardHeaders: true, legacyHeaders: false }));
  // Apple posts its answer as a form, which must arrive unchanged.
  router.use('/__/auth', express.raw({ type: () => true, limit: '100kb' }));
  router.use(async (req, res, next) => {
    if (!req.path.startsWith('/__/auth/')) return next();
    if (!PAGE.test(req.path)) return res.status(404).send('Not found');
    if (!['GET', 'HEAD', 'POST'].includes(req.method)) return res.status(405).send('Not allowed');
    const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    const headers = {};
    for (const name of SEND) if (req.get(name)) headers[name] = req.get(name);
    try {
      const answer = await fetchImpl(`https://${host}${req.path}${query}`, {
        method: req.method,
        headers,
        body: req.method === 'POST' && Buffer.isBuffer(req.body) ? req.body : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
      const body = Buffer.from(await answer.arrayBuffer());
      for (const name of RETURN) if (answer.headers.get(name)) res.setHeader(name, answer.headers.get(name));
      if (req.method === 'POST') res.setHeader('cache-control', 'no-store'); // carries the sign-in answer
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'SAMEORIGIN'); // RepLab frames /__/auth/iframe
      res.status(answer.status).end(body);
    } catch {
      // No details: the address can hold a one-time sign-in code.
      console.error('Firebase sign-in page did not load:', req.path);
      res.status(502).send('Sign-in is not available right now. Please try again.');
    }
  });
  return router;
}
