// Attempt limits for signing in and up. Phones on one carrier or gym Wi-Fi can
// share an address, so the per-address limits leave room for a group; guessing
// one account's password is held much tighter.
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

const WINDOW_MS = 15 * 60 * 1000;
const limiter = (max, options = {}) => rateLimit({
  windowMs: WINDOW_MS,
  max: process.env.NODE_ENV === 'production' ? max : Math.max(max, 100), // higher limit in dev
  message: { error: 'Too many attempts. Please try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  ...options,
});

export function createAuthLimits() {
  return {
    // Wrong passwords for one account from one address.
    loginAccount: limiter(15, {
      skipSuccessfulRequests: true,
      keyGenerator: (req) => `${ipKeyGenerator(req.ip || '')}|${String(req.body?.identifier ?? '').trim().toLowerCase().slice(0, 320)}`,
    }),
    // Wrong passwords for any accounts from one address.
    loginAddress: limiter(60, { skipSuccessfulRequests: true }),
    // New accounts and Google/Apple sign-in.
    signup: limiter(60),
    // Admin login and password-reset emails.
    strict: limiter(15),
  };
}
