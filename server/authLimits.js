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

const accountKey = (req) => `${ipKeyGenerator(req.ip || '')}|${String(req.body?.identifier ?? '').trim().toLowerCase().slice(0, 320)}`;

// The trainer login is a web form: it answers right and wrong passwords alike
// with a redirect, and a wrong one goes back to the form with ?error=.
const trainerForm = {
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => !/[?&]error=/.test(String(res.getHeader('location') || '')),
  handler: (_req, res) => res.redirect('/trainer/login?error=Too+many+attempts.+Please+try+again+in+15+minutes.'),
};

export function createAuthLimits() {
  return {
    // Wrong passwords for one account from one address.
    loginAccount: limiter(15, {
      skipSuccessfulRequests: true,
      keyGenerator: accountKey,
    }),
    // Wrong passwords for any accounts from one address.
    loginAddress: limiter(60, { skipSuccessfulRequests: true }),
    // The same two limits for the Trainer Central login page.
    trainerAccount: limiter(15, { ...trainerForm, keyGenerator: accountKey }),
    trainerAddress: limiter(60, trainerForm),
    // New accounts and Google/Apple sign-in.
    signup: limiter(60),
    // Admin login and password-reset emails.
    strict: limiter(15),
  };
}
