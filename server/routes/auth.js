import { Router } from 'express';
import bcrypt from 'bcryptjs';
import db from '../db.js';
import pool from '../dbPool.js';
import crypto from 'crypto';
import { generateToken, generateAccessToken, generateRefreshToken, verifyRefreshToken, generateLinkToken, verifyLinkToken, authMiddleware } from '../middleware/auth.js';
import { sendWelcomeEmail, sendPasswordResetEmail, sendNewSignupNotification, sendDeletionConfirmationEmail } from '../email.js';
import config from '../config.js';
import { verifyFirebaseIdToken } from '../firebaseAuth.js';
import { validateBody } from '../validation.js';
import { signupPlatformFrom } from '../signupPlatform.js';
import { TRAINER_TYPES, cleanTrainerTypes } from '../trainerTypes.js';
import {
  signupBody, loginBody, socialBody, socialLinkBody, signupProfileBody, refreshBody, requestResetBody,
  resetPasswordBody, changePasswordBody, setPasswordBody, planBody, applyTrainerBody, deleteAccountBody,
} from '../schemas/auth.js';
import { isOffensive } from '../contentFilter.js';

const router = Router();

function parseDevice(ua) {
  if (!ua) return 'Unknown';
  const lower = ua.toLowerCase();
  let device = 'Desktop';
  if (/iphone/.test(lower)) device = 'iPhone';
  else if (/ipad/.test(lower)) device = 'iPad';
  else if (/android.*mobile/.test(lower)) device = 'Android Phone';
  else if (/android/.test(lower)) device = 'Android Tablet';
  else if (/macintosh/.test(lower)) device = 'Mac';
  else if (/windows/.test(lower)) device = 'Windows';
  else if (/linux/.test(lower)) device = 'Linux';

  let browser = '';
  if (/crios/.test(lower)) browser = 'Chrome';
  else if (/fxios/.test(lower)) browser = 'Firefox';
  else if (/safari/.test(lower) && !/chrome/.test(lower)) browser = 'Safari';
  else if (/chrome/.test(lower) && !/edg/.test(lower)) browser = 'Chrome';
  else if (/edg/.test(lower)) browser = 'Edge';
  else if (/firefox/.test(lower)) browser = 'Firefox';

  return browser ? `${device} (${browser})` : device;
}

function isPhone(value) {
  const trimmed = value.trim();
  if (!/^\+?\d[\d\s\-().]{6,}$/.test(trimmed)) return false;
  return trimmed.replace(/\D/g, '').length >= 10;
}

function normalizePhone(value) {
  const digits = value.replace(/\D/g, '');
  if (digits.length === 10) return '+1' + digits;
  if (digits.length === 11 && digits[0] === '1') return '+' + digits;
  return '+' + digits;
}

function userResponse(user) {
  return { id: user.id, accountId: user.accountId ?? null, email: user.email, phone: user.phone, firstName: user.firstName, lastName: user.lastName, username: user.username, role: user.role || 'client', plan: user.plan || 'Free', trialEnd: user.trialEnd || null, photoUrl: user.profilePhoto || null, hasPassword: !!user.passwordHash };
}

// Build the standard auth response body. `token` remains for backwards
// compatibility with older clients that haven't been updated to read
// `accessToken` yet — new clients should use the access/refresh pair.
function authPayload(user) {
  const accessToken = generateAccessToken(user);
  const refreshToken = generateRefreshToken(user);
  return {
    token: accessToken,
    accessToken,
    refreshToken,
    user: userResponse(user),
  };
}

// Username: first initial + last name, with number suffix if taken. Apple
// sign-in can arrive with no name at all, so fall back to replab####.
async function generateUsername(firstName, lastName) {
  let base = ((firstName?.trim()?.[0] || '') + (lastName?.trim() || '')).toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!base) {
    for (let i = 0; i < 20; i++) {
      const candidate = 'replab' + crypto.randomInt(1000, 10000);
      if (!(await db.findUserByUsername(candidate))) return candidate;
    }
    base = 'replab' + crypto.randomInt(10000, 100000);
  }
  let finalUsername = base;
  let suffix = 1;
  while (await db.findUserByUsername(finalUsername)) {
    finalUsername = base + suffix;
    suffix++;
  }
  return finalUsername;
}

// Look up city/state from IP (best-effort — failures return nulls). At most 2
// seconds, so signing up or in never waits on the lookup service.
async function lookupCityState(req) {
  try {
    const ip = req.ip === '::1' || req.ip === '127.0.0.1' ? '' : req.ip;
    if (ip) {
      const geoRes = await fetch(`https://ip-api.com/json/${ip}?fields=city,regionName,status`, { signal: AbortSignal.timeout(2000) });
      const geo = await geoRes.json();
      if (geo.status === 'success') return { city: geo.city || null, state: geo.regionName || null };
    }
  } catch {
    // Geo lookup failed — continue without it
  }
  return { city: null, state: null };
}

async function recordLoginHistory(req, user) {
  try {
    const loginIp = req.ip === '::1' || req.ip === '127.0.0.1' ? '' : req.ip;
    const { city, state } = loginIp ? await lookupCityState(req) : { city: null, state: null };
    await pool.query(
      'INSERT INTO user_login_history (user_id, email, ip, user_agent, city, state) VALUES ($1, $2, $3, $4, $5, $6)',
      [user.id, user.email || user.phone, loginIp, req.headers['user-agent']?.substring(0, 200), city, state]
    );
  } catch (err) { console.error('Login history error:', err); }
}

const SOCIAL_ONLY_MESSAGE = 'This account uses Google or Apple sign-in. Continue with Google or Apple, or tap Forgot password? to add a password.';

// Signup password rules, shared by every route that sets a password.
// Returns an error message, or null when the password is acceptable.
function passwordRuleError(password) {
  if (typeof password !== 'string') return 'Password is required';
  const errors = [];
  if (password.length < 8) errors.push('at least 8 characters');
  if (!/[A-Z]/.test(password)) errors.push('at least 1 uppercase letter');
  if (!/[0-9]/.test(password)) errors.push('at least 1 number');
  if (/\s/.test(password)) errors.push('no spaces');
  return errors.length > 0 ? 'Password must have: ' + errors.join(', ') : null;
}

router.post('/signup', validateBody(signupBody), async (req, res) => {
  try {
    const { identifier, password, firstName, lastName, phone: extraPhone, gender, username, referralSource, referralCode, zipCode, timezone, utmSource, utmMedium, utmCampaign, utmContent, utmTerm, deviceInfo, platform } = req.body;


    if (!identifier || !password) {
      return res.status(400).json({ error: 'Email or phone and password are required' });
    }
    const pwErrors = [];
    if (password.length < 8) pwErrors.push('at least 8 characters');
    if (!/[A-Z]/.test(password)) pwErrors.push('at least 1 uppercase letter');
    if (!/[0-9]/.test(password)) pwErrors.push('at least 1 number');
    if (/\s/.test(password)) pwErrors.push('no spaces');
    if (pwErrors.length > 0) {
      return res.status(400).json({ error: 'Password must have: ' + pwErrors.join(', ') });
    }
    if (!firstName || !firstName.trim()) {
      return res.status(400).json({ error: 'First name is required' });
    }
    if (!lastName || !lastName.trim()) {
      return res.status(400).json({ error: 'Last name is required' });
    }
    if (!zipCode || !zipCode.trim()) {
      return res.status(400).json({ error: 'Zip code is required' });
    }

    const phone = isPhone(identifier);
    const normalizedId = phone ? normalizePhone(identifier) : identifier.toLowerCase().trim();

    const existing = await db.findUserByIdentifier(normalizedId);
    if (existing) {
      return res.status(409).json({ error: phone ? 'Phone number already registered' : 'Email already registered' });
    }

    let finalUsername = username?.trim();
    if (!finalUsername) {
      finalUsername = await generateUsername(firstName, lastName);
    } else {
      if (isOffensive(finalUsername)) {
        return res.status(400).json({ error: 'Please choose a different username' });
      }
      const existingUsername = await db.findUserByUsername(finalUsername);
      if (existingUsername) {
        return res.status(409).json({ error: 'Username already taken' });
      }
    }

    const { city: signupCity, state: signupState } = await lookupCityState(req);

    const passwordHash = bcrypt.hashSync(password, 10);
    const user = await db.createUser({
      email: phone ? null : normalizedId,
      phone: phone ? normalizedId : (extraPhone?.trim() ? normalizePhone(extraPhone) : null),
      passwordHash,
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      gender: gender || null,
      username: finalUsername,
      referralSource: referralSource || null,
      referralCode: referralCode || null,
      zipCode: zipCode || null,
      timezone: timezone || null,
      utmSource: utmSource || null,
      utmMedium: utmMedium || null,
      utmCampaign: utmCampaign || null,
      utmContent: utmContent || null,
      utmTerm: utmTerm || null,
      signupDevice: deviceInfo || parseDevice(req.headers['user-agent']),
      // iOS app / Android app / website — see signupPlatform.js
      signupPlatform: signupPlatformFrom({ platform, deviceInfo }),
      signupCity,
      signupState,
    });

    await db.setDefaultSchedule(user.id);
    if (user.email) sendWelcomeEmail(user.email);

    // Notify admin of new signup
    const allUsers = await db.getAllUsers();
    sendNewSignupNotification(user, allUsers.length);

    res.status(201).json(authPayload(user));
  } catch (err) {
    console.error(err);
    // Handle unique constraint violations from concurrent signups
    if (err.code === '23505') {
      if (err.constraint?.includes('email')) return res.status(409).json({ error: 'Email already registered' });
      if (err.constraint?.includes('phone')) return res.status(409).json({ error: 'Phone number already registered' });
      if (err.constraint?.includes('username')) return res.status(409).json({ error: 'Username already taken' });
      return res.status(409).json({ error: 'Account already exists' });
    }
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/login', validateBody(loginBody), async (req, res) => {
  try {
    const { identifier, password } = req.body;

    if (!identifier || !password) {
      return res.status(400).json({ error: 'Username, email, or phone and password are required' });
    }

    const phone = isPhone(identifier);
    const normalizedId = phone ? normalizePhone(identifier) : identifier.toLowerCase().trim();

    const user = await db.findUserByIdentifier(normalizedId);
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Google/Apple-only accounts have no password to compare against.
    if (!user.passwordHash) {
      return res.status(401).json({ error: SOCIAL_ONLY_MESSAGE });
    }

    const valid = bcrypt.compareSync(password, user.passwordHash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    res.json(authPayload(user));

    // Log login history (fire-and-forget)
    await recordLoginHistory(req, user);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /auth/social — "Continue with Google / Apple" (sign up AND sign in).
// The client signs in with the provider through Firebase Auth and sends the
// Firebase ID token. Lookup order:
//   1. existing linked identity (provider + provider uid)
//   2. existing user with the same email — only when the provider says the
//      email is verified, so nobody can claim an account with an unverified
//      address — and link the identity to it
//   3. otherwise create a new, password-less user
// Responds with the same auth payload as /login + /signup, plus isNewUser so
// the client knows to show the optional "finish your profile" step.
router.post('/social', validateBody(socialBody), async (req, res) => {
  try {
    const { idToken, firstName, lastName, referralCode, timezone, utmSource, utmMedium, utmCampaign, utmContent, utmTerm, deviceInfo, platform } = req.body || {};
    if (!idToken || typeof idToken !== 'string') {
      return res.status(400).json({ error: 'Missing sign-in token' });
    }

    let identity;
    try {
      identity = await verifyFirebaseIdToken(idToken);
    } catch (err) {
      console.error('Social sign-in token rejected:', err.message);
      return res.status(401).json({ error: "We couldn't verify that sign-in. Please try again." });
    }
    const { provider, providerUid, email, emailVerified, name } = identity;

    let userId = await db.findUserIdByIdentity(provider, providerUid);
    if (!userId && email && emailVerified) {
      const matchId = await db.findUserIdByEmail(email);
      if (matchId) {
        const existing = await db.findUserById(matchId);
        if (existing?.passwordHash) {
          // Email signups aren't email-verified, so whoever set this
          // account's password may not own the address (pre-registered
          // takeover). Don't link yet: the client asks for the account's
          // password once (/auth/social/link) so the password and Google/
          // Apple both keep working, or the user can continue without it
          // (/auth/social/link-without-password), which turns it off.
          return res.status(409).json({
            code: 'LINK_REQUIRES_PASSWORD',
            error: 'An account with this email already exists. Enter its password to connect.',
            linkToken: generateLinkToken({ userId: matchId, provider, providerUid, email }),
            provider,
            email,
          });
        }
        // No password to protect — link straight away.
        await db.linkIdentity(matchId, provider, providerUid, email);
        userId = matchId;
      }
    }

    if (userId) {
      const user = await db.findUserById(userId);
      if (!user) return res.status(401).json({ error: "We couldn't verify that sign-in. Please try again." });
      res.json({ ...authPayload(user), isNewUser: false, provider });
      await recordLoginHistory(req, user);
      return;
    }

    // New account. users requires an email or phone; both providers normally
    // return an email (Apple may return a private relay address).
    if (!email) {
      return res.status(400).json({ error: `Your ${provider === 'apple' ? 'Apple' : 'Google'} account didn't share an email address, so we can't create an account. Please sign up with email instead.` });
    }
    if (await db.findUserIdByEmail(email)) {
      // Same email as an existing account but the provider didn't verify it.
      return res.status(409).json({ error: 'An account with this email already exists. Sign in with your email and password.' });
    }

    // Name: prefer what the client passed (Apple only shares it on the very
    // first authorization, via the native credential), else the token's name.
    let first = typeof firstName === 'string' ? firstName.trim() : '';
    let last = typeof lastName === 'string' ? lastName.trim() : '';
    if (!first && !last && name) {
      const parts = name.trim().split(/\s+/);
      first = parts.shift() || '';
      last = parts.join(' ');
    }

    const finalUsername = await generateUsername(first, last);
    const { city: signupCity, state: signupState } = await lookupCityState(req);

    const user = await db.createUser({
      email,
      phone: null,
      passwordHash: null,
      firstName: first || null,
      lastName: last || null,
      username: finalUsername,
      referralCode: typeof referralCode === 'string' && referralCode.trim() ? referralCode.trim() : null,
      timezone: timezone || null,
      utmSource: utmSource || null,
      utmMedium: utmMedium || null,
      utmCampaign: utmCampaign || null,
      utmContent: utmContent || null,
      utmTerm: utmTerm || null,
      signupDevice: deviceInfo || parseDevice(req.headers['user-agent']),
      signupPlatform: signupPlatformFrom({ platform, deviceInfo }),
      signupCity,
      signupState,
    });
    await db.linkIdentity(user.id, provider, providerUid, email);

    await db.setDefaultSchedule(user.id);
    sendWelcomeEmail(user.email);

    const allUsers = await db.getAllUsers();
    sendNewSignupNotification(user, allUsers.length);

    res.status(201).json({ ...authPayload(user), isNewUser: true, provider });
  } catch (err) {
    console.error(err);
    if (err.code === '23505') {
      // Concurrent first sign-in (double tap) — the other request created the
      // account. Ask the client to retry; the retry resolves via step 1.
      return res.status(409).json({ error: 'Account already exists. Please try again.' });
    }
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Resolves a /auth/social linkToken to its user, or sends the error response
// and returns null.
async function resolveLinkToken(linkToken, res) {
  if (!linkToken || typeof linkToken !== 'string') {
    res.status(400).json({ error: 'Missing link token' });
    return null;
  }
  let link;
  try {
    link = verifyLinkToken(linkToken);
  } catch {
    res.status(401).json({ error: 'That sign-in expired. Please tap Continue with Google or Apple again.' });
    return null;
  }
  const user = await db.findUserById(link.userId);
  if (!user) {
    res.status(401).json({ error: 'That sign-in expired. Please tap Continue with Google or Apple again.' });
    return null;
  }
  return { link, user };
}

// POST /auth/social/link — connect Google/Apple to an existing account by
// confirming its password once. The password keeps working afterwards, so
// the user can sign in either way on any device.
router.post('/social/link', validateBody(socialLinkBody), async (req, res) => {
  try {
    const { linkToken, password } = req.body || {};
    const resolved = await resolveLinkToken(linkToken, res);
    if (!resolved) return;
    const { link, user } = resolved;
    if (!user.passwordHash || typeof password !== 'string' || !bcrypt.compareSync(password, user.passwordHash)) {
      return res.status(401).json({ error: 'Incorrect password' });
    }
    await db.linkIdentity(user.id, link.provider, link.providerUid, link.email);
    res.json({ ...authPayload(user), isNewUser: false, provider: link.provider });
    await recordLoginHistory(req, user);
  } catch (err) {
    console.error(err);
    if (err.code === '23505') return res.status(409).json({ error: 'That account is already connected. Please try again.' });
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /auth/social/link-without-password — "forgot it, continue with
// Google/Apple": the provider proved the email, so link the account but turn
// its password off (and sign out other devices), since we can't confirm who
// set it. A new password can be set later in Profile → Set a password.
router.post('/social/link-without-password', validateBody(socialLinkBody), async (req, res) => {
  try {
    const { linkToken } = req.body || {};
    const resolved = await resolveLinkToken(linkToken, res);
    if (!resolved) return;
    const { link, user } = resolved;
    await db.linkIdentity(user.id, link.provider, link.providerUid, link.email);
    if (user.passwordHash) await db.updatePassword(user.id, null);
    const refreshed = await db.findUserById(user.id);
    res.json({ ...authPayload(refreshed), isNewUser: false, provider: link.provider });
    await recordLoginHistory(req, refreshed);
  } catch (err) {
    console.error(err);
    if (err.code === '23505') return res.status(409).json({ error: 'That account is already connected. Please try again.' });
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /auth/signup-profile — optional "finish your profile" step shown after
// a first-time Google/Apple sign-up (the providers don't share zip, phone,
// gender, or referral info). Every field is optional; blanks are ignored.
router.put('/signup-profile', authMiddleware, validateBody(signupProfileBody), async (req, res) => {
  try {
    const body = req.body || {};
    const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : undefined);
    const fields = {
      firstName: clean(body.firstName),
      lastName: clean(body.lastName),
      zipCode: clean(body.zipCode),
      gender: clean(body.gender),
      referralSource: clean(body.referralSource),
      referralCode: clean(body.referralCode),
    };
    const phone = clean(body.phone);
    if (phone) {
      if (!isPhone(phone)) return res.status(400).json({ error: 'Please enter a valid phone number' });
      fields.phone = normalizePhone(phone);
    }
    const user = await db.updateSignupProfile(req.userId, fields);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ user: userResponse(user) });
  } catch (err) {
    console.error(err);
    if (err.code === '23505' && err.constraint?.includes('phone')) {
      return res.status(409).json({ error: 'Phone number already registered' });
    }
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /auth/me — Return current user from JWT (used by dashboard bridge)
router.get('/me', authMiddleware, async (req, res) => {
  try {
    const user = await db.findUserById(req.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ user: userResponse(user) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/demo', async (req, res) => {
  try {
    const email = `demo_${Date.now()}_${crypto.randomBytes(4).toString('hex')}@willfit.demo`;
    const passwordHash = bcrypt.hashSync(Math.random().toString(36), 10);
    const user = await db.createUser({ email, phone: null, passwordHash });
    await db.setDefaultSchedule(user.id);
    res.status(201).json(authPayload(user));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Exchange a refresh token for a fresh access token. The refresh token is
// itself re-issued (rotation) — this limits the window in which a leaked
// refresh token is useful and gives us a natural hook if we ever add server-
// side reuse detection. Password-change invalidation works here the same way
// it does in authMiddleware: the refresh token carries tokenVersion, and we
// reject it if the DB's token_version has advanced past it.
router.post('/refresh', validateBody(refreshBody), async (req, res) => {
  try {
    const { refreshToken } = req.body || {};
    if (!refreshToken || typeof refreshToken !== 'string') {
      return res.status(400).json({ error: 'Refresh token required' });
    }

    let decoded;
    try {
      decoded = verifyRefreshToken(refreshToken);
    } catch {
      return res.status(401).json({ error: 'Invalid refresh token' });
    }

    const user = await db.findUserById(decoded.userId);
    if (!user) {
      return res.status(401).json({ error: 'Account no longer exists' });
    }

    const currentVersion = user.tokenVersion ?? 0;
    const tokenVersion = decoded.tokenVersion ?? 0;
    if (tokenVersion !== currentVersion) {
      return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    }

    const accessToken = generateAccessToken(user);
    const newRefreshToken = generateRefreshToken(user);
    res.json({
      accessToken,
      refreshToken: newRefreshToken,
      // Alias for legacy field name, matches login/signup shape.
      token: accessToken,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Server-side revocation on logout. Bumps token_version so every access AND
// refresh JWT previously issued for this account is rejected by authMiddleware
// and /auth/refresh. Without this, a 30-day refresh token cached on a lost or
// stolen device remains usable long after the owner "logs out." This logs out
// every device on the account — same blast radius as a password change, which
// is the correct semantics for an explicit security-event-driven action.
router.post('/logout', authMiddleware, async (req, res) => {
  try {
    await db.bumpTokenVersion(req.userId);
    res.json({ ok: true });
  } catch (err) {
    console.error('Logout error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Per-email rate limit for password reset. The global IP-based limiter blocks
// a single attacker hammering one IP, but an attacker with IP rotation could
// still spam 1000 different email addresses. This caps any given email at 3
// reset emails per 15 minutes regardless of source IP, and returns the same
// "if an account exists..." message either way to preserve enumeration safety.
const resetEmailWindow = new Map(); // email -> [timestamp, timestamp, ...]
const RESET_WINDOW_MS = 15 * 60 * 1000;
const RESET_MAX_PER_EMAIL = 3;

function canSendReset(email) {
  const now = Date.now();
  const recent = (resetEmailWindow.get(email) || []).filter((t) => now - t < RESET_WINDOW_MS);
  if (recent.length >= RESET_MAX_PER_EMAIL) {
    resetEmailWindow.set(email, recent);
    return false;
  }
  recent.push(now);
  resetEmailWindow.set(email, recent);
  return true;
}

// Request password reset email
router.post('/request-reset', validateBody(requestResetBody), async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const normalized = email.toLowerCase().trim();
    const user = await db.findUserByIdentifier(normalized);
    // Always return success to prevent email enumeration
    if (!user || !user.email) return res.json({ message: 'If an account exists with that email, a reset link has been sent.' });

    // Cap per-email even if the request came from a fresh IP. Still return
    // the same success message to avoid leaking that the email was throttled.
    if (!canSendReset(normalized)) {
      return res.json({ message: 'If an account exists with that email, a reset link has been sent.' });
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
    await db.setResetToken(user.id, token, expires, req.ip || null, req.get('user-agent') || null);
    await sendPasswordResetEmail(user.email, token);

    res.json({ message: 'If an account exists with that email, a reset link has been sent.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Reset password with token
router.post('/reset-password', validateBody(resetPasswordBody), async (req, res) => {
  try {
    const { token, password } = req.body;
    if (!token || !password) return res.status(400).json({ error: 'Token and password are required' });
    const rpErrors = [];
    if (password.length < 8) rpErrors.push('at least 8 characters');
    if (!/[A-Z]/.test(password)) rpErrors.push('at least 1 uppercase letter');
    if (!/[0-9]/.test(password)) rpErrors.push('at least 1 number');
    if (/\s/.test(password)) rpErrors.push('no spaces');
    if (rpErrors.length > 0) return res.status(400).json({ error: 'Password must have: ' + rpErrors.join(', ') });

    const user = await db.findUserByResetToken(token);
    if (!user) return res.status(400).json({ error: 'Invalid or expired reset link. Please request a new one.' });

    const passwordHash = bcrypt.hashSync(password, 10);
    await db.updatePassword(user.id, passwordHash);
    // Audit: stamp the log row for this token as used. Non-blocking — never
    // surface a logging failure as a reset failure.
    await db.markResetTokenUsed(token, req.ip || null);

    res.json({ message: 'Password updated successfully. You can now sign in.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ---- Web-based account deletion (Google Play 2024 policy compliance) -----
// The in-app DELETE /delete-account flow above handles signed-in users. This
// pair (request-deletion + confirm-deletion) gives users WITHOUT the app
// installed a way to delete their account through the public web at
// https://replab-fitness.com/delete-account.
//
// Flow:
//   1. User submits email at /delete-account (web page) → POST /auth/request-deletion
//   2. Server generates a single-use token, emails a confirmation link
//   3. User clicks the link → GET /auth/confirm-deletion?token=... performs
//      the same cascade as the in-app delete (db.deleteUser)
//
// Enumeration safety: like /request-reset, we always return {ok:true} so an
// attacker probing emails can't tell which addresses are registered.

// Per-email rate limit for deletion requests. Same approach as canSendReset
// above, but with a 1-hour window and a max of 3.
const deletionEmailWindow = new Map(); // email -> [timestamp, timestamp, ...]
const DELETION_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const DELETION_MAX_PER_EMAIL = 3;

function canSendDeletion(email) {
  const now = Date.now();
  const recent = (deletionEmailWindow.get(email) || []).filter((t) => now - t < DELETION_WINDOW_MS);
  if (recent.length >= DELETION_MAX_PER_EMAIL) {
    deletionEmailWindow.set(email, recent);
    return false;
  }
  recent.push(now);
  deletionEmailWindow.set(email, recent);
  return true;
}

router.post('/request-deletion', async (req, res) => {
  try {
    const { email } = req.body || {};
    if (!email || typeof email !== 'string') {
      // Even on bad input return {ok:true} — never leak validation details.
      return res.json({ ok: true });
    }

    const normalized = email.toLowerCase().trim();
    const user = await db.findUserByIdentifier(normalized);

    // Always return success to prevent email enumeration. Only actually send
    // the email + create the token if the email matches a real account.
    if (!user || !user.email) {
      return res.json({ ok: true });
    }

    // Cap per-email even if request came from a fresh IP.
    if (!canSendDeletion(normalized)) {
      return res.json({ ok: true });
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
    await db.createAccountDeletionToken(user.id, token, expires, req.ip || null);
    await sendDeletionConfirmationEmail(user.email, token);

    res.json({ ok: true });
  } catch (err) {
    console.error('request-deletion error:', err);
    // Still return {ok:true} on errors to preserve enumeration safety. The
    // user-visible behavior shouldn't change whether the server choked.
    res.json({ ok: true });
  }
});

// GET handler — the link in the deletion email points here. On success we
// redirect to /account-deleted; on failure to /account-deletion-failed.
// Using GET (rather than POST + an in-page button) keeps the flow to a single
// click from the email, which matches how `/reset-password/:token` works.
router.get('/confirm-deletion', async (req, res) => {
  try {
    const { token } = req.query || {};
    if (!token || typeof token !== 'string') {
      return res.redirect(`${config.APP_URL}/account-deletion-failed?reason=invalid`);
    }

    const row = await db.findAccountDeletionToken(token);
    if (!row) {
      return res.redirect(`${config.APP_URL}/account-deletion-failed?reason=invalid`);
    }
    if (row.used_at) {
      return res.redirect(`${config.APP_URL}/account-deletion-failed?reason=used`);
    }
    if (row.expires_at && new Date(row.expires_at) < new Date()) {
      return res.redirect(`${config.APP_URL}/account-deletion-failed?reason=expired`);
    }

    // Perform the same cascade as the in-app flow. db.deleteUser is wrapped
    // in a transaction so a partial failure rolls back. account_deletion_tokens
    // FK has ON DELETE CASCADE, so the user's other tokens go away with them;
    // we mark this row used FIRST so a parallel click can't be reused mid-flight.
    await db.markAccountDeletionTokenUsed(row.id);
    await db.deleteUser(row.user_id);

    return res.redirect(`${config.APP_URL}/account-deleted`);
  } catch (err) {
    console.error('confirm-deletion error:', err);
    return res.redirect(`${config.APP_URL}/account-deletion-failed?reason=invalid`);
  }
});

// Change password (logged in)
router.post('/change-password', authMiddleware, validateBody(changePasswordBody), async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) return res.status(400).json({ error: 'Current and new passwords are required' });
    const cpErrors = [];
    if (newPassword.length < 8) cpErrors.push('at least 8 characters');
    if (!/[A-Z]/.test(newPassword)) cpErrors.push('at least 1 uppercase letter');
    if (!/[0-9]/.test(newPassword)) cpErrors.push('at least 1 number');
    if (/\s/.test(newPassword)) cpErrors.push('no spaces');
    if (cpErrors.length > 0) return res.status(400).json({ error: 'Password must have: ' + cpErrors.join(', ') });

    const user = await db.findUserById(req.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!user.passwordHash) {
      return res.status(400).json({ error: 'Your account has no password yet. Use Set a password instead.' });
    }

    const valid = bcrypt.compareSync(currentPassword, user.passwordHash);
    if (!valid) return res.status(401).json({ error: 'Current password is incorrect' });

    const passwordHash = bcrypt.hashSync(newPassword, 10);
    await db.updatePassword(user.id, passwordHash);

    // updatePassword bumps token_version so every existing access AND refresh
    // JWT is now invalid (both carry tokenVersion). Issue a fresh pair so the
    // caller's current session stays signed in — only their OTHER sessions
    // are kicked out, which is the intent.
    const refreshed = await db.findUserById(user.id);
    const newAccessToken = generateAccessToken(refreshed);
    const newRefreshToken = generateRefreshToken(refreshed);
    res.json({
      message: 'Password changed successfully',
      token: newAccessToken,
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /auth/set-password — add a password to an account that has none
// (Google/Apple sign-up, or one whose password was turned off when
// connecting). The user is already signed in, so no current password or
// email is needed. updatePassword bumps token_version, so a fresh token pair
// is returned to keep this device signed in.
router.put('/set-password', authMiddleware, validateBody(setPasswordBody), async (req, res) => {
  try {
    const { password } = req.body || {};
    const ruleError = passwordRuleError(password);
    if (ruleError) return res.status(400).json({ error: ruleError });

    const user = await db.findUserById(req.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (user.passwordHash) {
      return res.status(400).json({ error: 'Your account already has a password. Use Change Password.' });
    }

    await db.updatePassword(user.id, bcrypt.hashSync(password, 10));
    const refreshed = await db.findUserById(user.id);
    res.json({ message: 'Password set', ...authPayload(refreshed) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Start free trial
router.post('/start-trial', authMiddleware, validateBody(planBody), async (req, res) => {
  try {
    const { plan } = req.body;
    if (!plan || !['Pro', 'Elite'].includes(plan)) {
      return res.status(400).json({ error: 'Invalid plan. Choose Pro or Elite.' });
    }

    const user = await db.findUserById(req.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Don't allow trial if already on a paid plan or already had a trial
    if (user.plan !== 'Free') {
      return res.status(400).json({ error: 'You are already on a paid plan.' });
    }
    if (user.trialEnd) {
      return res.status(400).json({ error: 'You have already used your free trial.' });
    }

    const trialEnd = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days
    await pool.query(
      'UPDATE users SET plan = $1, trial_end = $2 WHERE id = $3',
      [plan, trialEnd, req.userId]
    );

    const updated = await db.findUserById(req.userId);
    res.json({ user: userResponse(updated) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Upgrade plan (payment)
router.post('/upgrade', authMiddleware, validateBody(planBody), async (req, res) => {
  try {
    const { plan, billing } = req.body;
    if (!plan || !['Pro', 'Elite'].includes(plan)) {
      return res.status(400).json({ error: 'Invalid plan. Choose Pro or Elite.' });
    }

    // In production, process payment with Stripe here.
    // For now, just update the plan directly.
    await pool.query(
      'UPDATE users SET plan = $1, trial_end = NULL WHERE id = $2',
      [plan, req.userId]
    );

    const updated = await db.findUserById(req.userId);
    res.json({ user: userResponse(updated) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Upload or replace profile photo
router.put('/profile-photo', authMiddleware, async (req, res) => {
  try {
    const { photo } = req.body;
    // Strict MIME allowlist. Rejecting SVG and other types prevents both DB
    // bloat (500KB strings) and any future XSS surface from inline SVG content.
    const ALLOWED = ['data:image/jpeg;base64,', 'data:image/png;base64,', 'data:image/webp;base64,'];
    if (!photo || typeof photo !== 'string' || !ALLOWED.some((p) => photo.startsWith(p))) {
      return res.status(400).json({ error: 'Only JPEG, PNG, or WebP images are accepted' });
    }
    const base64Part = photo.split(',')[1];
    if (!base64Part || !/^[A-Za-z0-9+/]+=*$/.test(base64Part)) {
      return res.status(400).json({ error: 'Invalid base64 image data' });
    }
    if (photo.length > 500000) {
      return res.status(400).json({ error: 'Image too large' });
    }
    await pool.query('UPDATE users SET profile_photo = $1 WHERE id = $2', [photo, req.userId]);
    res.json({ photoUrl: photo });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Remove profile photo
router.delete('/profile-photo', authMiddleware, async (req, res) => {
  try {
    await pool.query('UPDATE users SET profile_photo = NULL WHERE id = $1', [req.userId]);
    res.json({ photoUrl: null });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Log page visit
router.post('/page-visit', authMiddleware, async (req, res) => {
  try {
    const { path } = req.body;
    if (!path || typeof path !== 'string') return res.status(400).json({ error: 'Path required' });
    await pool.query('INSERT INTO page_visits (user_id, path) VALUES ($1, $2)', [req.userId, path.substring(0, 200)]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Apply to become a trainer
router.post('/apply-trainer', authMiddleware, validateBody(applyTrainerBody), async (req, res) => {
  try {
    const { message } = req.body;
    const specialties = cleanTrainerTypes(req.body.specialties);
    if (!specialties.length) {
      return res.status(400).json({ error: `Choose your training type: ${TRAINER_TYPES.join(' or ')}` });
    }
    // Check if already a trainer
    const { rows: userRows } = await pool.query('SELECT role FROM users WHERE id = $1', [req.userId]);
    if (userRows[0]?.role === 'trainer') {
      return res.status(400).json({ error: 'You are already a trainer' });
    }
    // Check for existing pending application
    const { rows: existing } = await pool.query(
      "SELECT id FROM trainer_applications WHERE user_id = $1 AND status = 'pending'",
      [req.userId]
    );
    if (existing.length > 0) {
      return res.status(400).json({ error: 'You already have a pending application' });
    }
    await pool.query(
      'INSERT INTO trainer_applications (user_id, message, specialties) VALUES ($1, $2, $3)',
      [req.userId, message || '', specialties]
    );
    res.status(201).json({ message: 'Application submitted. You will be notified when reviewed.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get current user's trainer application status
router.get('/trainer-application', authMiddleware, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, status, message, specialties, created_at FROM trainer_applications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1',
      [req.userId]
    );
    res.json({ application: rows[0] || null });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/export-data', authMiddleware, async (req, res) => {
  try {
    const userId = req.userId;
    const user = await db.findUserById(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Gather all user-owned data across every table that references users.id.
    // Required for GDPR Art. 20 (right to data portability) — the user should
    // be able to retrieve every piece of personally-identifiable data we hold.
    // Queries wrapped in `catch(() => ({ rows: [] }))` where the table is
    // optional (admin/trainer-only) so missing tables don't break the export.
    const [
      programs, templates, sessions, schedule, pbs, metrics,
      aiUsage, feedback, challengeEntries, pageVisits, loginHistory,
      deviceTokens, trainerClients, trainerApplications, trainerRequests, subscriptions,
      sharesSent, sharesReceived, customExercises, communityBlocks, communityReports,
    ] = await Promise.all([
      pool.query('SELECT id, name, description, created_at FROM programs WHERE user_id = $1 ORDER BY created_at', [userId]),
      pool.query('SELECT t.id, t.name, t.program_id, t.is_rest, t.sort_order FROM templates t JOIN programs p ON t.program_id = p.id WHERE p.user_id = $1 ORDER BY t.id', [userId]),
      // Includes planned + completed entries — full-fidelity GDPR export must
      // surface every row the user typed, not just lifted sets. isCompleted is
      // part of the payload so the user can distinguish them.
      pool.query(`SELECT s.id, s.template_id, s.date, s.completed, s.notes, s.created_at,
        json_agg(json_build_object('exerciseName', se.exercise_name, 'setNumber', se.set_number, 'weight', se.weight, 'reps', se.reps, 'isCompleted', se.is_completed) ORDER BY se.id) AS entries
        FROM sessions s LEFT JOIN session_entries se ON se.session_id = s.id WHERE s.user_id = $1 GROUP BY s.id ORDER BY s.date`, [userId]),
      pool.query('SELECT schedule_date, template_id FROM schedule_days WHERE user_id = $1 AND schedule_date IS NOT NULL ORDER BY schedule_date', [userId]),
      pool.query('SELECT exercise_name, best_weight, best_reps, template_id, achieved_at FROM personal_bests WHERE user_id = $1 ORDER BY exercise_name', [userId]),
      pool.query('SELECT * FROM user_metrics WHERE user_id = $1', [userId]),
      pool.query('SELECT endpoint, input_tokens, output_tokens, created_at FROM ai_usage WHERE user_id = $1 ORDER BY created_at', [userId]).catch(() => ({ rows: [] })),
      pool.query('SELECT type, message, created_at FROM feedback WHERE user_id = $1 ORDER BY created_at', [userId]).catch(() => ({ rows: [] })),
      pool.query('SELECT challenge, value, created_at FROM challenge_entries WHERE user_id = $1 ORDER BY created_at', [userId]).catch(() => ({ rows: [] })),
      pool.query('SELECT path, created_at FROM page_visits WHERE user_id = $1 ORDER BY created_at', [userId]).catch(() => ({ rows: [] })),
      pool.query('SELECT ip, user_agent, city, state, created_at FROM user_login_history WHERE user_id = $1 ORDER BY created_at', [userId]).catch(() => ({ rows: [] })),
      pool.query('SELECT platform, created_at FROM device_tokens WHERE user_id = $1 ORDER BY created_at', [userId]).catch(() => ({ rows: [] })),
      pool.query('SELECT trainer_id, client_id, created_at FROM trainer_clients WHERE trainer_id = $1 OR client_id = $1 ORDER BY created_at', [userId]).catch(() => ({ rows: [] })),
      pool.query('SELECT message, status, created_at, reviewed_at FROM trainer_applications WHERE user_id = $1 ORDER BY created_at', [userId]).catch(() => ({ rows: [] })),
      pool.query('SELECT client_id, trainer_id, message, status, created_at, responded_at FROM trainer_requests WHERE client_id = $1 OR trainer_id = $1 ORDER BY created_at', [userId]).catch(() => ({ rows: [] })),
      pool.query('SELECT plan, status, cancel_at_period_end, current_period_end, created_at FROM subscriptions WHERE user_id = $1 ORDER BY created_at', [userId]).catch(() => ({ rows: [] })),
      pool.query('SELECT recipient_id, type, template_id, source_program_id, status, created_at FROM shared_programs WHERE sender_id = $1 ORDER BY created_at', [userId]).catch(() => ({ rows: [] })),
      pool.query('SELECT sender_id, type, template_id, source_program_id, status, created_at FROM shared_programs WHERE recipient_id = $1 ORDER BY created_at', [userId]).catch(() => ({ rows: [] })),
      pool.query('SELECT id, name, muscle, tags, created_at FROM exercises WHERE created_by = $1 ORDER BY created_at', [userId]).catch(() => ({ rows: [] })),
      pool.query('SELECT blocked_id, created_at FROM community_blocks WHERE blocker_id = $1 ORDER BY created_at', [userId]).catch(() => ({ rows: [] })),
      pool.query('SELECT item_type, item_id, reason, details, status, created_at FROM community_reports WHERE reporter_id = $1 ORDER BY created_at', [userId]).catch(() => ({ rows: [] })),
    ]);

    const exportData = {
      exportDate: new Date().toISOString(),
      account: {
        email: user.email,
        phone: user.phone,
        firstName: user.firstName,
        lastName: user.lastName,
        username: user.username,
        role: user.role,
        plan: user.plan,
        trialEnd: user.trialEnd,
        createdAt: user.createdAt,
      },
      programs: programs.rows,
      templates: templates.rows,
      sessions: sessions.rows.map(s => ({
        ...s,
        entries: s.entries?.[0]?.exerciseName ? s.entries : [],
      })),
      schedule: schedule.rows,
      personalBests: pbs.rows,
      metrics: metrics.rows[0] || null,
      aiUsage: aiUsage.rows,
      feedback: feedback.rows,
      challengeEntries: challengeEntries.rows,
      pageVisits: pageVisits.rows,
      loginHistory: loginHistory.rows,
      deviceTokens: deviceTokens.rows,
      trainerRelationships: trainerClients.rows,
      trainerApplications: trainerApplications.rows,
      trainerRequests: trainerRequests.rows,
      subscriptions: subscriptions.rows,
      sharesSent: sharesSent.rows,
      sharesReceived: sharesReceived.rows,
      customExercises: customExercises.rows,
      communityBlocks: communityBlocks.rows,
      communityReports: communityReports.rows,
    };

    res.setHeader('Content-Disposition', `attachment; filename="replab-data-${new Date().toISOString().slice(0, 10)}.json"`);
    res.setHeader('Content-Type', 'application/json');
    res.json(exportData);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.delete('/delete-account', authMiddleware, validateBody(deleteAccountBody), async (req, res) => {
  try {
    const { password, idToken } = req.body;
    const user = await db.findUserById(req.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Verify password (skip for demo accounts which have no real password).
    // Apple 5.1.1(v) compliance — a deletion must require the account's actual
    // credentials, not just possession of an access token. If the user has a
    // password set, the client MUST send a matching one; missing/empty password
    // on a real account is treated as a failed attempt.
    if (user.passwordHash) {
      if (!password) return res.status(400).json({ error: 'Password is required to delete your account.' });
      const valid = await bcrypt.compare(password, user.passwordHash);
      if (!valid) return res.status(401).json({ error: 'Incorrect password' });
    } else {
      // Google/Apple-only account: the equivalent credential is a fresh
      // provider sign-in whose identity is linked to THIS user.
      const identities = await db.getIdentities(user.id);
      if (identities.length > 0) {
        if (!idToken) return res.status(400).json({ error: 'Please confirm with Google or Apple to delete your account.' });
        let identity;
        try {
          identity = await verifyFirebaseIdToken(idToken);
        } catch {
          return res.status(401).json({ error: "We couldn't verify that sign-in. Please try again." });
        }
        const matches = identities.some((i) => i.provider === identity.provider && i.providerUid === identity.providerUid);
        if (!matches) return res.status(401).json({ error: 'That sign-in belongs to a different account.' });
      }
    }

    await db.deleteUser(req.userId);
    res.json({ message: 'Account deleted' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
