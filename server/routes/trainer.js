import express, { Router } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import pool from '../dbPool.js';
import db, { clearDayNamesForTemplate } from '../db.js';
import config from '../config.js';
import { DASHBOARD_CSS, SIDEBAR_JS, ICONS, PASSWORD_TOGGLE_JS } from '../dashboardCSS.js';
import { exerciseCardScript } from '../exerciseCardBuilder.js';
import { generateToken, generateAccessToken, generateRefreshToken } from '../middleware/auth.js';
import { validateBody } from '../validation.js';
import { staffCreateExerciseBody, staffCreateProgramBody, assignClientBody, clientProgramBody } from '../schemas/staff.js';
import { listPendingRequestsForTrainer, respondToTrainerRequest } from '../trainerRequests.js';
import {
  isTrainersClient, listTrainerClients, getClientProfile, listClientSessions, getClientSession,
  groupEntriesByExercise, removeTrainerClient,
} from '../trainerClients.js';
import {
  SET_TYPE_OPTIONS, PROGRAM_TYPE_OPTIONS, TECHNIQUE_OPTIONS, programTypeKey, setTypeKey, techniqueKey,
  MAX_GOAL_TEXT, MAX_SET_LABEL, MAX_REST_SECONDS, MAX_TIMER_SECONDS,
} from '../workoutOptions.js';
import { MAX_PROGRAM_WEEKS, REST_TEMPLATE_NAME } from '../programLayout.js';

const router = Router();

// Session management — DB-backed so server restarts don't log trainers out.
// Cookies hold the raw token; the DB stores only its sha256 hash so a leaked
// row can't be replayed. Sessions expire after 24 hours.
const TRAINER_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function hashTrainerToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function trainerAuth(req, res, next) {
  const sessionToken = req.cookies?.trainer_session;
  if (sessionToken) {
    try {
      const tokenHash = hashTrainerToken(sessionToken);
      const { rows } = await pool.query(
        `SELECT u.id AS user_id, u.email, u.first_name, u.last_name, u.role, u.plan
           FROM trainer_sessions ts
           JOIN users u ON u.id = ts.user_id
          WHERE ts.token_hash = $1 AND ts.expires_at > NOW()
          LIMIT 1`,
        [tokenHash]
      );
      if (rows[0]) {
        req.trainer = {
          userId: rows[0].user_id,
          email: rows[0].email,
          firstName: rows[0].first_name,
          lastName: rows[0].last_name,
          role: rows[0].role || 'client',
          plan: rows[0].plan || 'Free',
        };
        return next();
      }
    } catch {
      // Fall through to unauthorized response.
    }
  }
  if (req.headers.accept?.includes('text/html') || req.query.format === 'html') {
    return res.redirect('/trainer/login');
  }
  return res.status(401).json({ error: 'Unauthorized' });
}

// Best-effort cleanup of expired rows. Runs hourly so the table doesn't grow
// unbounded for inactive sessions.
setInterval(() => {
  pool.query(`DELETE FROM trainer_sessions WHERE expires_at <= NOW()`).catch(() => {});
}, 60 * 60 * 1000).unref?.();

// CSRF defense-in-depth: reject state-changing requests whose Origin/Referer
// doesn't match the host. SameSite=strict on the session cookie is the
// primary defense; this catches edge cases (cookie-less browsers, relaxed
// cross-origin setups) and gives clear logs if someone is probing.
function trainerCsrfCheck(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const host = req.get('host');
  const origin = req.get('origin');
  const referer = req.get('referer');
  try {
    if (origin) {
      if (new URL(origin).host !== host) return res.status(403).send('Cross-origin request blocked');
    } else if (referer) {
      if (new URL(referer).host !== host) return res.status(403).send('Cross-origin referer blocked');
    }
  } catch {
    return res.status(403).send('Malformed Origin/Referer');
  }
  next();
}
router.use(trainerCsrfCheck);

// CSS is now shared via dashboardCSS.js

function trainerLoginPage(error) {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" type="image/jpeg" href="/RepLabLogo4.jpg">
  <link rel="apple-touch-icon" href="/RepLabLogo4.jpg">
  <title>RepLab Trainer — Login</title>
  <link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">
  <style>
    ${DASHBOARD_CSS}
    /* Login page overrides */
    body { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 0; }
    .login-logo { font-size: 36px; font-weight: 900; letter-spacing: 2px; text-align: center; margin-bottom: 8px; }
    .login-logo span { color: #ef4444; }
  </style>
</head>
<body>
  <div class="login-card">
    <div class="login-logo">REP<span>LAB</span></div>
    <div class="eyebrow" style="display:block;text-align:center;margin-bottom:24px;">Trainer / Sign In</div>
    <div class="glass" style="padding:28px;border-radius:20px;">
      ${error ? `<div class="error">${esc(error)}</div>` : ''}
      <form method="POST" action="/trainer/login">
        <div class="field">
          <label for="trainer-login-identifier">Email</label>
          <input type="text" id="trainer-login-identifier" name="identifier" placeholder="Enter your email" required autocomplete="email" />
        </div>
        <div class="field">
          <label for="trainer-login-password">Password</label>
          <input type="password" id="trainer-login-password" name="password" placeholder="Enter password" required autocomplete="current-password" />
        </div>
        <button type="submit" class="btn-login">Sign In</button>
      </form>
    </div>
  </div>
<script>${PASSWORD_TOGGLE_JS}</script>
</body>
</html>`;
}

function trainerPage(title, body, trainer) {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" type="image/jpeg" href="/RepLabLogo4.jpg">
  <link rel="apple-touch-icon" href="/RepLabLogo4.jpg">
  <title>RepLab Trainer — ${title}</title>
  <link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">
  <style>${DASHBOARD_CSS}</style>
</head>
<body>
<nav style="position:fixed;top:0;left:0;right:0;z-index:100;display:flex;align-items:center;justify-content:space-between;padding:12px 32px;background:linear-gradient(135deg,rgba(20,0,0,0.92),rgba(30,5,5,0.92),rgba(20,0,0,0.92));backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);border-bottom:1px solid rgba(239,68,68,0.2);box-shadow:0 2px 20px rgba(239,68,68,0.08),inset 0 -1px 0 rgba(239,68,68,0.1);">
  <a href="/trainer" style="text-decoration:none;"><div class="logo" style="margin:0;color:#fff;">REP<span style="color:#ef4444;">LAB</span></div></a>
  <div style="display:flex;align-items:center;gap:12px;">
    <span style="color:rgba(255,255,255,0.4);font-size:12px;font-weight:600;">${trainer ? esc(trainer.firstName || trainer.email) : 'Trainer'}</span>
    <a href="/trainer" style="color:rgba(255,255,255,0.5);font-size:12px;font-weight:600;text-decoration:none;padding:8px 14px;border-radius:8px;transition:all 0.2s;" onmouseover="this.style.color='#fff';this.style.background='rgba(255,255,255,0.08)'" onmouseout="this.style.color='rgba(255,255,255,0.5)';this.style.background='none'">Home</a>
    <a href="/trainer/logout" style="color:rgba(255,255,255,0.5);font-size:12px;font-weight:600;text-decoration:none;padding:8px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.12);transition:all 0.2s;" onmouseover="this.style.color='#fff';this.style.background='rgba(255,255,255,0.08)';this.style.borderColor='rgba(255,255,255,0.25)'" onmouseout="this.style.color='rgba(255,255,255,0.5)';this.style.background='none';this.style.borderColor='rgba(255,255,255,0.12)'">Logout</a>
  </div>
</nav>
<div style="height:56px;"></div>
<!-- Sidebar -->
<div class="sidebar" id="dashboard-sidebar">
  <div class="sidebar-toggle">
    <button id="sidebar-toggle-btn" onclick="toggleSidebar()" title="Toggle sidebar">
      <svg id="sidebar-toggle-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="transition:transform 0.2s;"><path stroke-linecap="round" stroke-linejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5"/></svg>
    </button>
  </div>
  <div class="sidebar-section" onclick="toggleSection('workouts')">
    <span>Workouts</span>
    <svg class="chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
  </div>
  <div class="sidebar-links" id="section-workouts">
    <a href="/trainer"${title === 'Dashboard' ? ' class="active"' : ''}>Dashboard</a>
    <a href="/trainer/create-workout"${title === 'Create a Workout' ? ' class="active"' : ''}>Create Workout</a>
    <a href="/trainer/workouts"${title === 'View Current Workouts' ? ' class="active"' : ''}>View Workouts</a>
  </div>
  <div class="sidebar-section" onclick="toggleSection('clients')">
    <span>Clients</span>
    <svg class="chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
  </div>
  <div class="sidebar-links" id="section-clients">
    <a href="/trainer/clients"${title === 'My Clients' ? ' class="active"' : ''}>My Clients</a>
  </div>
  <div class="sidebar-section" onclick="toggleSection('resources')">
    <span>Resources</span>
    <svg class="chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
  </div>
  <div class="sidebar-links" id="section-resources">
    <a href="/trainer/guide"${title === 'User Guide' ? ' class="active"' : ''}>User Guide</a>
  </div>
</div>
<script>${SIDEBAR_JS}</script>
<div class="main-with-sidebar">
<div class="container">
<div class="eyebrow" style="display:block;margin-bottom:14px;">Trainer / ${title}</div>
${body}
</div>
</div>
</body>
</html>`;
}

// GET /trainer/login
router.get('/login', (req, res) => {
  const error = req.query.error || '';
  res.send(trainerLoginPage(error));
});

// POST /trainer/login — authenticate with app credentials
router.post('/login', express.urlencoded({ extended: false }), async (req, res) => {
  const { identifier, password } = req.body;

  if (!identifier || !password) {
    return res.redirect('/trainer/login?error=Email+and+password+are+required');
  }

  try {
    const { rows } = await pool.query(
      'SELECT id, email, phone, password_hash, first_name, last_name, role, plan FROM users WHERE email = $1 OR phone = $1',
      [identifier.toLowerCase().trim()]
    );

    if (rows.length === 0) {
      return res.redirect('/trainer/login?error=Invalid+credentials');
    }

    const user = rows[0];
    // Google/Apple-only accounts (no password) can't use this form.
    const valid = !!user.password_hash && bcrypt.compareSync(password, user.password_hash);
    if (!valid) {
      return res.redirect('/trainer/login?error=Invalid+credentials');
    }

    // Only users with trainer role can access the trainer dashboard
    if (user.role !== 'trainer') {
      return res.redirect('/trainer/login?error=Trainer+access+required.+Apply+in+the+app+to+become+a+trainer.');
    }

    // Log login with geo lookup
    try {
      const loginIp = req.ip === '::1' || req.ip === '127.0.0.1' ? '' : req.ip;
      let city = null, state = null;
      if (loginIp) {
        try {
          const geoRes = await fetch(`https://ip-api.com/json/${loginIp}?fields=city,regionName,status`, { signal: AbortSignal.timeout(2000) });
          const geo = await geoRes.json();
          if (geo.status === 'success') { city = geo.city || null; state = geo.regionName || null; }
        } catch {}
      }
      await pool.query(
        'INSERT INTO trainer_login_history (user_id, email, ip, user_agent, city, state) VALUES ($1, $2, $3, $4, $5, $6)',
        [user.id, user.email || user.phone, req.ip, req.headers['user-agent']?.substring(0, 200), city, state]
      );
    } catch {}

    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashTrainerToken(token);
    const expiresAt = new Date(Date.now() + TRAINER_SESSION_TTL_MS);
    await pool.query(
      `INSERT INTO trainer_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
      [tokenHash, user.id, expiresAt]
    );

    res.cookie('trainer_session', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      maxAge: TRAINER_SESSION_TTL_MS,
    });
    return res.redirect('/trainer');
  } catch (err) {
    console.error('Trainer login error:', err);
    return res.redirect('/trainer/login?error=Something+went+wrong');
  }
});

// GET /trainer/guide — User Manual (public, no auth required)
// Legacy URL — guide moved to top-level /userguide. 301 keeps old email links working.
router.get('/guide', (_req, res) => {
  res.redirect(301, '/userguide');
});


// GET /trainer/logout
router.get('/logout', async (req, res) => {
  const sessionToken = req.cookies?.trainer_session;
  if (sessionToken) {
    try {
      await pool.query(`DELETE FROM trainer_sessions WHERE token_hash = $1`, [hashTrainerToken(sessionToken)]);
    } catch {
      // Best-effort — clear cookie regardless so the user is logged out client-side.
    }
    res.clearCookie('trainer_session');
  }
  res.redirect('/trainer/login');
});

// GET /trainer — Dashboard home
router.get('/', trainerAuth, (req, res) => {
  const isAdmin = req.trainer.isAdmin || false;
  const scopeMsg = isAdmin
    ? 'Workouts you create here will appear in the <strong style="color:#ef4444;">Browse Workout Library</strong> for all users.'
    : 'Workouts you create here will appear in your <strong style="color:#ef4444;">My Workouts</strong> section.';

  res.send(trainerPage('Dashboard', `
    <div class="header">
      <h1>Trainer Dashboard${isAdmin ? ' <span style="font-size:14px;background:rgba(239,68,68,0.15);color:#ef4444;padding:4px 10px;border-radius:8px;font-weight:700;vertical-align:middle;margin-left:8px;">ADMIN</span>' : ''}</h1>
      <p>Welcome back, ${esc(req.trainer.firstName || req.trainer.email)}. Manage your workouts and programs.</p>
    </div>
    <div class="glass" style="padding:16px 20px;margin-bottom:24px;border-left:3px solid ${isAdmin ? '#ef4444' : '#3b82f6'};">
      <p style="font-size:13px;color:rgba(255,255,255,0.6);line-height:1.6;">${scopeMsg}</p>
    </div>
    <div class="card-grid">
      <a class="card glass" href="/trainer/create-workout">
        <div class="card-icon">${ICONS.plus}</div>
        <div class="card-title">Create a Workout</div>
        <div class="card-desc">Build a new workout from scratch. Add exercises, sets, reps, and weights.</div>
      </a>
      <a class="card glass" href="/trainer/workouts">
        <div class="card-icon">${ICONS.clipboardList}</div>
        <div class="card-title">View Current Workouts</div>
        <div class="card-desc">Browse and manage your existing programs and workouts.</div>
      </a>
      <a class="card glass" href="/trainer/clients">
        <div class="card-icon">${ICONS.userGroup}</div>
        <div class="card-title">My Clients</div>
        <div class="card-desc">View your client list, check their workout history, and assign programs.</div>
      </a>
      <a class="card glass" href="/trainer/guide">
        <div class="card-icon">${ICONS.book}</div>
        <div class="card-title">User Guide</div>
        <div class="card-desc">Detailed instructions on how to use every feature in RepLab.</div>
      </a>
    </div>
  `, req.trainer));
});

function esc(str) {
  if (!str) return '';
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ─── Clients Page ───
router.get('/clients', trainerAuth, async (req, res) => {
  const isPro = req.trainer.plan === 'Pro' || req.trainer.plan === 'Elite';
  try {
    const clients = await listTrainerClients(req.trainer.userId);
    // "Request to train" from Trainer Central in the app (trainerRequests.js).
    const requests = await listPendingRequestsForTrainer(req.trainer.userId);
    const requestRows = requests.map((r) => {
      const name = [r.first_name, r.last_name].filter(Boolean).join(' ') || r.username || 'RepLab member';
      const btn = 'border:none;padding:6px 14px;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600;font-family:inherit;';
      return `
        <div style="display:flex;align-items:center;gap:12px;padding:12px;border-radius:10px;background:rgba(255,255,255,0.03);margin-bottom:6px">
          <div style="flex:1;min-width:0">
            <div><span style="color:#fff;font-weight:600;font-size:13px">${esc(name)}</span><span style="color:rgba(255,255,255,0.4);font-size:11px;margin-left:8px">${esc(r.username || r.email || r.phone || '')}</span></div>
            ${r.message ? `<div style="color:rgba(255,255,255,0.65);font-size:12px;margin-top:4px;white-space:pre-wrap">“${esc(r.message)}”</div>` : ''}
            <div style="color:rgba(255,255,255,0.3);font-size:11px;margin-top:4px">Asked ${new Date(r.created_at).toLocaleDateString()}</div>
          </div>
          <form method="POST" action="/trainer/api/requests/${Number(r.id)}/accept" style="display:inline"><button type="submit" style="${btn}background:rgba(34,197,94,0.15);color:#4ade80">Accept</button></form>
          <form method="POST" action="/trainer/api/requests/${Number(r.id)}/decline" style="display:inline"><button type="submit" style="${btn}background:rgba(255,255,255,0.06);color:rgba(255,255,255,0.6)">Decline</button></form>
        </div>`;
    }).join('');

    const clientRows = clients.map(c => `
      <tr>
        <td><strong>${esc(c.first_name || '')} ${esc(c.last_name || '')}</strong><br><span style="color:rgba(255,255,255,0.4);font-size:11px">${esc(c.username || c.email || c.phone)}</span></td>
        <td>${c.plan}</td>
        <td>${c.completed_sessions || 0}</td>
        <td>${c.last_workout || '—'}</td>
        <td>${new Date(c.assigned_at).toLocaleDateString()}</td>
        <td>
          <a href="/trainer/clients/${c.id}/history" style="color:#ef4444;text-decoration:none;font-weight:600;font-size:12px">View History</a>
          ${isPro ? `<span style="margin:0 4px;color:rgba(255,255,255,0.2)">|</span><a href="/trainer/clients/${c.id}/create-program" style="color:#3b82f6;text-decoration:none;font-weight:600;font-size:12px">Create Program</a>` : ''}
          <span style="margin:0 4px;color:rgba(255,255,255,0.2)">|</span>
          <form method="POST" action="/trainer/clients/${c.id}/remove" style="display:inline"><button type="submit" style="background:none;border:none;color:rgba(255,255,255,0.3);cursor:pointer;font-size:12px;font-weight:600" onclick="return confirm('Remove this client?')">Remove</button></form>
        </td>
      </tr>
    `).join('');

    res.send(trainerPage('My Clients', `
      <div class="header">
        <h1>My Clients</h1>
        <p>Manage your assigned clients, view their workout history${isPro ? ', and create programs for them' : ''}.</p>
        ${!isPro ? '<p style="color:#f59e0b;font-size:12px;margin-top:8px">⭐ Upgrade to Pro to create and assign workout programs to clients.</p>' : ''}
      </div>

      ${requests.length ? `
      <div class="glass" style="padding:20px;margin-bottom:24px;border:1px solid rgba(239,68,68,0.35)">
        <h3 style="font-size:14px;font-weight:700;margin-bottom:4px">Requests <span style="color:#ef4444">(${requests.length})</span></h3>
        <p style="color:rgba(255,255,255,0.45);font-size:12px;margin-bottom:12px">People who asked to train with you from Trainer Central. Accept adds them to your clients.</p>
        ${requestRows}
      </div>` : ''}

      <div class="glass" style="padding:20px;margin-bottom:24px">
        <h3 style="font-size:14px;font-weight:700;margin-bottom:12px">Add a Client</h3>
        <div style="display:flex;gap:8px">
          <input type="text" id="client-search" placeholder="Search by name, email, or username..." style="flex:1;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:10px 14px;color:#fff;font-size:13px;outline:none" oninput="searchClients(this.value)">
        </div>
        <div id="search-results" style="margin-top:8px"></div>
      </div>

      <div class="glass" style="padding:0;overflow:hidden">
        <table style="width:100%;border-collapse:collapse">
          <thead>
            <tr style="border-bottom:1px solid rgba(255,255,255,0.08)">
              <th style="padding:12px 16px;text-align:left;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:0.5px">Client</th>
              <th style="padding:12px 16px;text-align:left;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:0.5px">Plan</th>
              <th style="padding:12px 16px;text-align:left;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:0.5px">Workouts</th>
              <th style="padding:12px 16px;text-align:left;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:0.5px">Last Workout</th>
              <th style="padding:12px 16px;text-align:left;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:0.5px">Assigned</th>
              <th style="padding:12px 16px;text-align:left;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:0.5px">Actions</th>
            </tr>
          </thead>
          <tbody style="font-size:13px">
            ${clientRows || '<tr><td colspan="6" style="text-align:center;padding:32px;color:rgba(255,255,255,0.3)">No clients yet. Search above to add one.</td></tr>'}
          </tbody>
        </table>
      </div>

      <script>
      let searchTimer;
      function searchClients(q) {
        clearTimeout(searchTimer);
        if (q.length < 2) { document.getElementById('search-results').innerHTML = ''; return; }
        searchTimer = setTimeout(async () => {
          try {
            const res = await fetch('/trainer/api/clients/search?q=' + encodeURIComponent(q));
            const data = await res.json();
            const el = document.getElementById('search-results');
            if (!data.users || data.users.length === 0) {
              el.innerHTML = '<p style="color:rgba(255,255,255,0.3);font-size:12px;padding:4px">No users found</p>';
              return;
            }
            function escHtml(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
            el.innerHTML = data.users.map(u => \`
              <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-radius:8px;background:rgba(255,255,255,0.03);margin-bottom:4px">
                <div>
                  <span style="color:#fff;font-weight:600;font-size:13px">\${escHtml(u.firstName || '')} \${escHtml(u.lastName || '')}</span>
                  <span style="color:rgba(255,255,255,0.4);font-size:11px;margin-left:8px">\${escHtml(u.email || u.username || '')}</span>
                </div>
                <button onclick="addClient(\${parseInt(u.id)})" style="background:rgba(239,68,68,0.15);color:#ef4444;border:none;padding:6px 14px;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600">Add</button>
              </div>
            \`).join('');
          } catch (err) { console.error(err); }
        }, 300);
      }
      async function addClient(id) {
        try {
          const res = await fetch('/trainer/api/clients', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clientId: id }),
          });
          if (res.ok) { location.reload(); }
          else { const d = await res.json(); alert(d.error || 'Failed'); }
        } catch (err) { alert('Failed to add client'); }
      }
      </script>
    `, req.trainer));
  } catch (err) {
    console.error(err);
    res.status(500).send('Internal server error');
  }
});

// Accept / decline a "Request to train" (form POST from the clients page,
// or JSON). Only a pending request addressed to this trainer.
async function answerRequest(req, res, accept) {
  const id = Number(req.params.id);
  const wantsJson = req.headers.accept?.includes('application/json') && !req.headers.accept?.includes('text/html');
  try {
    const ok = Number.isInteger(id) && id > 0 && await respondToTrainerRequest(req.trainer.userId, id, accept);
    if (wantsJson) return ok ? res.json({ success: true }) : res.status(404).json({ error: 'Request not found' });
    res.redirect('/trainer/clients');
  } catch (err) {
    console.error(err);
    if (wantsJson) return res.status(500).json({ error: 'Internal server error' });
    res.redirect('/trainer/clients');
  }
}
router.post('/api/requests/:id/accept', trainerAuth, (req, res) => answerRequest(req, res, true));
router.post('/api/requests/:id/decline', trainerAuth, (req, res) => answerRequest(req, res, false));

// Remove a client (form POST from clients page)
router.post('/clients/:clientId/remove', trainerAuth, async (req, res) => {
  try {
    const clientId = Number(req.params.clientId);
    if (Number.isInteger(clientId) && clientId > 0) await removeTrainerClient(req.trainer.userId, clientId);
    res.redirect('/trainer/clients');
  } catch (err) {
    console.error(err);
    res.redirect('/trainer/clients');
  }
});

// ─── A client's workouts (trainerClients.js shares the queries with the app) ───

// Positive whole-number id from the URL, else null.
function urlId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function clientDisplayName(client) {
  return `${client.first_name || ''} ${client.last_name || ''}`.trim() || client.username || client.email || 'Client';
}

// Weight cell: -1 is the app's bodyweight marker.
function weightText(weight) {
  const w = Number(weight);
  if (w < 0) return 'BW';
  return Number.isFinite(w) ? String(Math.round(w * 100) / 100) : '—';
}

const CARDIO_UNITS = { time: 'min', distance: 'mi', reps: 'reps' };

const TH = 'padding:12px 16px;text-align:left;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:0.5px';

// Client workout history page — each row opens that workout's sets.
router.get('/clients/:clientId/history', trainerAuth, async (req, res) => {
  const clientId = urlId(req.params.clientId);
  try {
    if (!clientId || !(await isTrainersClient(req.trainer.userId, clientId))) return res.redirect('/trainer/clients');
    const client = await getClientProfile(clientId);
    if (!client) return res.redirect('/trainer/clients');
    const clientName = clientDisplayName(client);
    const sessions = await listClientSessions(clientId);

    const sessionRows = sessions.map((s) => {
      const href = `/trainer/clients/${clientId}/sessions/${Number(s.id)}`;
      return `
      <tr class="tc-row" onclick="location.href='${href}'" style="cursor:pointer;border-top:1px solid rgba(255,255,255,0.05)">
        <td style="padding:12px 16px">${esc(s.date)}</td>
        <td style="padding:12px 16px"><a href="${href}" style="color:#fff;text-decoration:none;font-weight:600">${esc(s.template_name || 'Unknown')}</a></td>
        <td style="padding:12px 16px">${Number(s.exercise_count) || 0} exercises · ${Number(s.total_sets) || 0} sets</td>
        <td style="padding:12px 16px"><span style="color:${s.completed ? '#22c55e' : '#f59e0b'};font-weight:600">${s.completed ? 'Completed' : 'In Progress'}</span></td>
        <td style="padding:12px 16px;text-align:right;color:rgba(255,255,255,0.3)">&rsaquo;</td>
      </tr>`;
    }).join('');

    res.send(trainerPage('My Clients', `
      <style>.tc-row:hover { background: rgba(255,255,255,0.04); }</style>
      <div class="header">
        <p style="margin-bottom:8px"><a href="/trainer/clients" style="color:#ef4444;text-decoration:none;font-size:13px">&larr; Back to Clients</a></p>
        <h1>${esc(clientName)}'s Workout History</h1>
        <p>${sessions.length} recorded session${sessions.length === 1 ? '' : 's'}${sessions.length ? ' — click a workout to see every set.' : ''}</p>
      </div>

      <div class="glass" style="padding:0;overflow:hidden">
        <table style="width:100%;border-collapse:collapse">
          <thead>
            <tr style="border-bottom:1px solid rgba(255,255,255,0.08)">
              <th style="${TH}">Date</th>
              <th style="${TH}">Workout</th>
              <th style="${TH}">Volume</th>
              <th style="${TH}">Status</th>
              <th style="${TH}"></th>
            </tr>
          </thead>
          <tbody style="font-size:13px">
            ${sessionRows || '<tr><td colspan="5" style="text-align:center;padding:32px;color:rgba(255,255,255,0.3)">No workout sessions yet</td></tr>'}
          </tbody>
        </table>
      </div>
    `, req.trainer));
  } catch (err) {
    console.error(err);
    res.status(500).send('Internal server error');
  }
});

// One of a client's workouts: each exercise and its sets.
router.get('/clients/:clientId/sessions/:sessionId', trainerAuth, async (req, res) => {
  const clientId = urlId(req.params.clientId);
  const sessionId = urlId(req.params.sessionId);
  try {
    if (!clientId || !(await isTrainersClient(req.trainer.userId, clientId))) return res.redirect('/trainer/clients');
    const historyUrl = `/trainer/clients/${clientId}/history`;
    if (!sessionId) return res.redirect(historyUrl);
    const [client, session] = await Promise.all([getClientProfile(clientId), getClientSession(clientId, sessionId)]);
    if (!client) return res.redirect('/trainer/clients');
    if (!session) return res.redirect(historyUrl);

    const groups = groupEntriesByExercise(session.entries);
    const doneSets = session.entries.filter((e) => e.isCompleted).length;
    const cards = groups.map((g) => {
      const rows = g.sets.map((set) => {
        const cardio = set.cardioMetric && Number(set.cardioValue) > 0;
        const main = cardio
          ? `<td style="padding:10px 16px" colspan="2">${Number(set.weight) > 0 ? `${esc(weightText(set.weight))} · ` : ''}${esc(String(Number(set.cardioValue)))} ${esc(CARDIO_UNITS[set.cardioMetric] || set.cardioMetric)}</td>`
          : `<td style="padding:10px 16px">${esc(weightText(set.weight))}</td><td style="padding:10px 16px">${esc(String(set.reps ?? 0))}</td>`;
        return `
          <tr style="border-top:1px solid rgba(255,255,255,0.05)">
            <td style="padding:10px 16px;color:rgba(255,255,255,0.5)">Set ${Number(set.setNumber) || ''}</td>
            ${main}
            <td style="padding:10px 16px">${set.isCompleted ? '<span style="color:#22c55e;font-weight:700">&#10003; Done</span>' : '<span style="color:rgba(255,255,255,0.3)">Not checked</span>'}</td>
          </tr>`;
      }).join('');
      return `
        <div class="glass" style="padding:0;overflow:hidden;margin-bottom:16px">
          <div style="padding:14px 16px;border-bottom:1px solid rgba(255,255,255,0.08);display:flex;justify-content:space-between;align-items:center">
            <h3 style="font-size:15px;font-weight:700;margin:0">${esc(g.name)}</h3>
            <span style="color:rgba(255,255,255,0.4);font-size:12px">${g.sets.length} set${g.sets.length === 1 ? '' : 's'}</span>
          </div>
          <table style="width:100%;border-collapse:collapse;font-size:13px">
            <thead><tr><th style="${TH}">Set</th><th style="${TH}">Weight (lbs)</th><th style="${TH}">Reps</th><th style="${TH}"></th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>`;
    }).join('');

    const dateText = (() => {
      const d = new Date(`${session.date}T12:00:00`);
      return Number.isNaN(d.getTime()) ? session.date : d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' });
    })();

    res.send(trainerPage('My Clients', `
      <div class="header">
        <p style="margin-bottom:8px"><a href="${historyUrl}" style="color:#ef4444;text-decoration:none;font-size:13px">&larr; Back to ${esc(clientDisplayName(client))}'s history</a></p>
        <h1>${esc(session.templateName)}</h1>
        <p>${esc(dateText)}${session.programName ? ` · ${esc(session.programName)}` : ''} ·
          <span style="color:${session.completed ? '#22c55e' : '#f59e0b'};font-weight:600">${session.completed ? 'Completed' : 'In Progress'}</span>
          · ${doneSets} of ${session.entries.length} sets checked off</p>
      </div>
      ${cards || '<div class="glass" style="padding:32px;text-align:center;color:rgba(255,255,255,0.3)">No sets logged in this workout.</div>'}
    `, req.trainer));
  } catch (err) {
    console.error(err);
    res.status(500).send('Internal server error');
  }
});

// Build a program for a client (Pro / Elite). Same layout as the trainer
// workout template sheet (docs/trainer-workout-template.md): program name,
// description, type and "Day 1 is"; distinct workouts as exercise cards
// (library exercise or custom name, section headers + notes, superset
// letter, technique, coach notes, sets with type / goal weight / goal reps /
// rep range and optional goal text / rest / time limit / label);
// and a Week N × Day 1–7 schedule where each day is a workout or Rest. The
// browser expands the schedule into one workout copy per day (rest days are
// rest templates) and posts it to POST /trainer/api/clients/:id/programs.
router.get('/clients/:clientId/create-program', trainerAuth, async (req, res) => {
  const clientId = urlId(req.params.clientId);
  try {
    if (!clientId || !(await isTrainersClient(req.trainer.userId, clientId))) return res.redirect('/trainer/clients');
    const client = await getClientProfile(clientId);
    if (!client) return res.redirect('/trainer/clients');
    const clientName = clientDisplayName(client);

    if (!requireProPlan(req.trainer)) {
      return res.send(trainerPage('My Clients', `
        <div class="header">
          <p style="margin-bottom:8px"><a href="/trainer/clients" style="color:#ef4444;text-decoration:none;font-size:13px">&larr; Back to Clients</a></p>
          <h1>Create a Program for ${esc(clientName)}</h1>
        </div>
        <div class="glass" style="padding:20px;border-left:3px solid #f59e0b">
          <p style="color:#f59e0b;font-size:13px">⭐ Creating programs for clients needs the Pro or Elite plan.</p>
        </div>
      `, req.trainer));
    }

    const field = 'width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:15px;font-family:inherit;outline:none;box-sizing:border-box;';
    const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

    res.send(trainerPage('My Clients', `
      <style>
        .cp-small { padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.08);background:rgba(255,255,255,0.04);color:#fff;font-size:13px;font-family:inherit;outline:none;box-sizing:border-box; }
        .cp-small option, .cp-sched option, #cp-type option, #cp-weekday option { background:#141414;color:#fff; }
        .cp-link { background:none;border:none;color:#ef4444;font-weight:600;font-size:12px;cursor:pointer;font-family:inherit;padding:4px 0; }
        .cp-x { background:rgba(255,255,255,0.06);border:none;color:rgba(255,255,255,0.5);width:28px;height:28px;border-radius:50%;cursor:pointer;font-size:14px;flex-shrink:0; }
        .cp-x:hover { color:#ef4444;background:rgba(239,68,68,0.15); }
        .cp-results { position:absolute;left:0;right:0;top:100%;z-index:50;margin-top:4px;background:rgba(20,20,20,0.98);border:1px solid rgba(255,255,255,0.15);border-radius:10px;max-height:240px;overflow-y:auto;display:none; }
        .cp-results button { display:block;width:100%;text-align:left;padding:9px 12px;border:none;background:none;color:#fff;font-size:13px;cursor:pointer;font-family:inherit; }
        .cp-results button:hover { background:rgba(255,255,255,0.08); }
        .cp-sched { width:100%;padding:6px;border-radius:8px;border:1px solid rgba(255,255,255,0.08);background:rgba(255,255,255,0.04);color:#fff;font-size:12px;font-family:inherit; }
        .cp-sched.rest { color:rgba(255,255,255,0.35); }
        .cp-extra { display:none; }
        .cp-card.more .cp-extra { display:inline-block; }
        .cp-label { display:block;font-size:11px;color:rgba(255,255,255,0.45);text-transform:uppercase;letter-spacing:0.5px;margin-bottom:6px; }
      </style>
      <div class="header">
        <p style="margin-bottom:8px"><a href="/trainer/clients" style="color:#ef4444;text-decoration:none;font-size:13px">&larr; Back to Clients</a></p>
        <h1>Create a Program for ${esc(clientName)}</h1>
        <p>Build the workouts, then lay them out on the weekly schedule. The program appears in ${esc(client.first_name || clientName)}'s My Workouts in the app, ready to begin.</p>
      </div>

      <div id="cp-msg"></div>

      <div class="glass" style="padding:24px;border-radius:16px;margin-bottom:20px">
        <h3 style="font-size:14px;font-weight:700;margin-bottom:14px">1. Program</h3>
        <div style="display:flex;gap:16px;flex-wrap:wrap">
          <div style="flex:2;min-width:220px"><label class="cp-label" for="cp-name">Program name</label><input id="cp-name" type="text" maxlength="200" placeholder="e.g. 8-Week Strength Block" style="${field}"></div>
          <div style="flex:1;min-width:160px"><label class="cp-label" for="cp-type">Program type</label>
            <select id="cp-type" style="${field}">${PROGRAM_TYPE_OPTIONS.map((t) => `<option value="${t.value}"${t.value === 'other' ? ' selected' : ''}>${esc(t.label)}</option>`).join('')}</select></div>
        </div>
        <div style="margin-top:14px"><label class="cp-label" for="cp-desc">Description (optional)</label><input id="cp-desc" type="text" maxlength="5000" placeholder="e.g. Upper / lower split, 4 days a week" style="${field}"></div>
        <div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:14px">
          <div style="flex:1;min-width:140px"><label class="cp-label" for="cp-weeks">Weeks</label><input id="cp-weeks" type="number" min="1" max="${MAX_PROGRAM_WEEKS}" value="4" style="${field}"></div>
          <div style="flex:1;min-width:160px"><label class="cp-label" for="cp-weekday">Day 1 is</label>
            <select id="cp-weekday" style="${field}"><option value="">Day 1–7 (no weekday)</option>${weekdays.map((d, i) => `<option value="${i}">${d}</option>`).join('')}</select></div>
        </div>
      </div>

      <div class="glass" style="padding:24px;border-radius:16px;margin-bottom:20px">
        <h3 style="font-size:14px;font-weight:700;margin-bottom:4px">2. Workouts</h3>
        <p style="color:rgba(255,255,255,0.45);font-size:12px;margin-bottom:14px">Each different workout once. Goal weight and goal reps show as the client's goals in the session.</p>
        <div id="cp-workouts"></div>
        <button type="button" class="btn-ghost" style="width:100%;text-align:center;padding:12px;margin:0" onclick="addWorkout()">+ Add Workout</button>
      </div>

      <div class="glass" style="padding:24px;border-radius:16px;margin-bottom:20px">
        <h3 style="font-size:14px;font-weight:700;margin-bottom:4px">3. Schedule</h3>
        <p style="color:rgba(255,255,255,0.45);font-size:12px;margin-bottom:14px">Pick a workout or Rest for each day. The same workout on several days becomes its own copy per day.</p>
        <div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;min-width:640px" id="cp-schedule"></table></div>
      </div>

      <button type="button" id="cp-save" class="btn" style="width:100%;padding:14px;font-size:15px;margin:0" onclick="saveProgram()">Create Program for ${esc(client.first_name || clientName)}</button>

      <script>
      (function () {
        var CLIENT_ID = ${clientId};
        var SET_TYPES = ${JSON.stringify(SET_TYPE_OPTIONS)};
        var TECHNIQUES = ${JSON.stringify(TECHNIQUE_OPTIONS)};
        var MAX_WEEKS = ${MAX_PROGRAM_WEEKS};
        var SUPERSET_LETTERS = 'ABCDEFGHIJ'.split('');
        var WEEKDAYS = ${JSON.stringify(weekdays.map((d) => d.slice(0, 3)))};
        var nextId = 1;
        var workouts = [];        // [{ id, el }]
        var schedule = {};        // 'w-d' -> workout id | 'rest'

        function h(tag, attrs, children) {
          var e = document.createElement(tag);
          if (attrs) Object.keys(attrs).forEach(function (k) {
            if (k === 'style') e.style.cssText = attrs[k];
            else if (k === 'className') e.className = attrs[k];
            else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), attrs[k]);
            else e.setAttribute(k, attrs[k]);
          });
          (children || []).forEach(function (c) { if (c != null) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
          return e;
        }
        function input(cls, placeholder, extra) {
          var i = h('input', Object.assign({ type: 'text', className: cls || 'cp-small', placeholder: placeholder || '' }, extra || {}));
          return i;
        }

        // ── Sets ──
        function setRow(setsBox, prefill) {
          var type = h('select', { className: 'cp-small', 'data-f': 'setType', 'aria-label': 'Set type' },
            SET_TYPES.map(function (t) { return h('option', { value: t.value }, [t.label]); }));
          if (prefill && prefill.setType) type.value = prefill.setType;
          var wt = input('cp-small', 'Goal wt', { 'data-f': 'weight', inputmode: 'decimal', 'aria-label': 'Goal weight (lbs)', style: 'width:90px' });
          var reps = input('cp-small', 'Goal reps', { 'data-f': 'reps', inputmode: 'numeric', 'aria-label': 'Goal reps', style: 'width:90px' });
          var range = input('cp-small', 'Rep range', { 'data-f': 'range', maxlength: '20', 'aria-label': 'Rep range', style: 'width:100px' });
          // Hidden until "More set options" is tapped.
          var extras = [
            input('cp-small cp-extra', 'Goal text', { 'data-f': 'goalText', maxlength: '${MAX_GOAL_TEXT}', 'aria-label': 'Goal text', title: 'Shown instead of goal reps, e.g. AMRAP or Fail', style: 'width:90px' }),
            input('cp-small cp-extra', 'Rest (sec)', { 'data-f': 'rest', inputmode: 'numeric', 'aria-label': 'Rest after this set (seconds)', style: 'width:90px' }),
            input('cp-small cp-extra', 'Time limit (sec)', { 'data-f': 'timer', inputmode: 'numeric', 'aria-label': 'Time limit for this set (seconds)', style: 'width:120px' }),
            input('cp-small cp-extra', 'Label', { 'data-f': 'label', maxlength: '${MAX_SET_LABEL}', 'aria-label': 'Set label', title: 'Shown instead of the set number, e.g. 2A', style: 'width:60px' }),
          ];
          if (prefill) { extras.forEach(function (x) { if (x.getAttribute('data-f') !== 'label') x.value = prefill[x.getAttribute('data-f')] || ''; }); }
          if (prefill) { wt.value = prefill.weight || ''; reps.value = prefill.reps || ''; range.value = prefill.range || ''; }
          var row = h('div', { className: 'cp-set', style: 'display:flex;gap:8px;align-items:center;margin-bottom:6px;flex-wrap:wrap' }, [
            h('span', { className: 'cp-setnum', style: 'width:44px;color:rgba(255,255,255,0.45);font-size:12px' }),
            type, wt, reps, range,
          ].concat(extras));
          row.appendChild(h('button', { type: 'button', className: 'cp-x', title: 'Remove set', onclick: function () { row.remove(); numberSets(setsBox); } }, ['×']));
          setsBox.appendChild(row);
          numberSets(setsBox);
        }
        function numberSets(setsBox) {
          Array.prototype.forEach.call(setsBox.querySelectorAll('.cp-setnum'), function (s, i) { s.textContent = 'Set ' + (i + 1); });
        }

        // ── Exercise / section cards ──
        function moveCard(card, dir) {
          var sib = dir < 0 ? card.previousElementSibling : card.nextElementSibling;
          if (!sib) return;
          if (dir < 0) card.parentNode.insertBefore(card, sib); else card.parentNode.insertBefore(sib, card);
        }
        function cardButtons(card) {
          return h('div', { style: 'display:flex;gap:4px' }, [
            h('button', { type: 'button', className: 'cp-x', title: 'Move up', onclick: function () { moveCard(card, -1); } }, ['↑']),
            h('button', { type: 'button', className: 'cp-x', title: 'Move down', onclick: function () { moveCard(card, 1); } }, ['↓']),
            h('button', { type: 'button', className: 'cp-x', title: 'Remove', onclick: function () { card.remove(); } }, ['×']),
          ]);
        }

        function addSection(list) {
          var card = h('div', { className: 'cp-card', 'data-kind': 'section', style: 'border:1px solid rgba(239,68,68,0.3);border-left:4px solid #ef4444;border-radius:12px;padding:12px;margin-bottom:10px;background:linear-gradient(90deg,rgba(239,68,68,0.08),transparent)' });
          var title = input('cp-small', 'Section title (e.g. WARM UP)', { 'data-f': 'title', maxlength: '200', style: 'flex:1;text-transform:uppercase;font-weight:700' });
          var notes = h('textarea', { className: 'cp-small', 'data-f': 'notes', rows: '2', placeholder: 'Section notes (optional)', style: 'width:100%;margin-top:8px;resize:vertical' });
          card.appendChild(h('div', { style: 'display:flex;gap:8px;align-items:center' }, [
            h('span', { style: 'font-size:9px;color:#ef4444;letter-spacing:1.5px;font-weight:700' }, ['SECTION']), title, cardButtons(card),
          ]));
          card.appendChild(notes);
          list.appendChild(card);
          title.focus();
        }

        var searchTimer = null;
        function addExercise(list) {
          var card = h('div', { className: 'cp-card', 'data-kind': 'exercise', style: 'border:1px solid rgba(255,255,255,0.08);border-radius:12px;padding:12px;margin-bottom:10px;background:rgba(255,255,255,0.02)' });
          var nameInput = input('cp-small', 'Search the exercise library or type a custom exercise', { 'data-f': 'name', maxlength: '200', style: 'width:100%;font-weight:600', autocomplete: 'off' });
          var badge = h('span', { 'data-f': 'badge', style: 'font-size:10px;color:rgba(255,255,255,0.4);white-space:nowrap' }, ['']);
          var results = h('div', { className: 'cp-results' });
          card.dataset.exerciseId = '';
          function setBadge() {
            badge.textContent = card.dataset.exerciseId ? 'LIBRARY' : (nameInput.value.trim() ? 'CUSTOM' : '');
            badge.style.color = card.dataset.exerciseId ? '#22c55e' : '#f59e0b';
          }
          nameInput.addEventListener('input', function () {
            card.dataset.exerciseId = '';
            setBadge();
            var q = nameInput.value.trim();
            clearTimeout(searchTimer);
            if (q.length < 2) { results.style.display = 'none'; return; }
            searchTimer = setTimeout(function () {
              fetch('/trainer/api/exercises?q=' + encodeURIComponent(q)).then(function (r) { return r.json(); }).then(function (list) {
                results.innerHTML = '';
                (Array.isArray(list) ? list : []).slice(0, 20).forEach(function (ex) {
                  results.appendChild(h('button', { type: 'button', onmousedown: function (e) {
                    e.preventDefault();
                    nameInput.value = ex.name;
                    card.dataset.exerciseId = String(ex.id);
                    results.style.display = 'none';
                    setBadge();
                  } }, [ex.name, h('span', { style: 'color:rgba(255,255,255,0.35);font-size:11px;margin-left:8px' }, [ex.muscle || ''])]));
                });
                results.style.display = results.children.length ? 'block' : 'none';
              }).catch(function () { results.style.display = 'none'; });
            }, 250);
          });
          nameInput.addEventListener('blur', function () { setTimeout(function () { results.style.display = 'none'; }, 150); });

          var superset = h('select', { className: 'cp-small', 'data-f': 'superset', 'aria-label': 'Superset group' },
            [h('option', { value: '' }, ['No superset'])].concat(SUPERSET_LETTERS.map(function (l) { return h('option', { value: l }, ['Superset ' + l]); })));
          var notes = input('cp-small', 'Coach notes (optional)', { 'data-f': 'coachNotes', maxlength: '2000', style: 'flex:1;min-width:180px' });
          var technique = h('select', { className: 'cp-small', 'data-f': 'technique', 'aria-label': 'Technique' },
            [h('option', { value: '' }, ['No technique'])].concat(TECHNIQUES.map(function (t) { return h('option', { value: t.value }, [t.label]); })));
          var setsBox = h('div', { className: 'cp-sets', style: 'margin-top:10px' });

          card.appendChild(h('div', { style: 'display:flex;gap:8px;align-items:center' }, [
            h('div', { style: 'position:relative;flex:1' }, [nameInput, results]), badge, cardButtons(card),
          ]));
          card.appendChild(h('div', { style: 'display:flex;gap:8px;margin-top:8px;flex-wrap:wrap' }, [superset, technique, notes]));
          card.appendChild(setsBox);
          card.appendChild(h('button', { type: 'button', className: 'cp-link', onclick: function () {
            var rows = setsBox.querySelectorAll('.cp-set');
            var last = rows[rows.length - 1];
            setRow(setsBox, last ? { setType: last.querySelector('[data-f=setType]').value, weight: last.querySelector('[data-f=weight]').value, reps: last.querySelector('[data-f=reps]').value, range: last.querySelector('[data-f=range]').value, goalText: last.querySelector('[data-f=goalText]').value, rest: last.querySelector('[data-f=rest]').value, timer: last.querySelector('[data-f=timer]').value } : null);
          } }, ['+ Add set']));
          card.appendChild(h('button', { type: 'button', className: 'cp-link', style: 'margin-left:16px;color:rgba(255,255,255,0.6)', onclick: function (e) {
            card.classList.toggle('more');
            e.target.textContent = card.classList.contains('more') ? 'Fewer set options' : 'More set options (rest, time limit, goal text)';
          } }, ['More set options (rest, time limit, goal text)']));
          setRow(setsBox); setRow(setsBox); setRow(setsBox);
          list.appendChild(card);
          nameInput.focus();
        }

        // ── Workouts ──
        function workoutName(w, i) {
          var v = w.el.querySelector('[data-f=wname]').value.trim();
          return v || ('Workout ' + (i + 1));
        }
        window.addWorkout = function () {
          var id = nextId++;
          var el = h('div', { style: 'border:1px solid rgba(255,255,255,0.1);border-radius:14px;padding:16px;margin-bottom:14px' });
          var w = { id: id, el: el };
          var name = input('cp-small', 'Workout name (e.g. Upper A)', { 'data-f': 'wname', maxlength: '200', style: 'flex:1;font-size:15px;font-weight:700;padding:10px 12px' });
          name.addEventListener('input', renderSchedule);
          var desc = input('cp-small', 'Workout notes (optional)', { 'data-f': 'wdesc', maxlength: '5000', style: 'width:100%;margin-top:8px' });
          var list = h('div', { className: 'cp-list', style: 'margin-top:12px' });
          el.appendChild(h('div', { style: 'display:flex;gap:8px;align-items:center' }, [
            h('span', { className: 'cp-wnum', style: 'font-size:10px;color:#ef4444;font-weight:700;letter-spacing:1px;white-space:nowrap' }),
            name,
            h('button', { type: 'button', className: 'cp-x', title: 'Remove workout', onclick: function () {
              workouts = workouts.filter(function (x) { return x.id !== id; });
              Object.keys(schedule).forEach(function (k) { if (schedule[k] === id) schedule[k] = 'rest'; });
              el.remove();
              renderWorkoutNumbers();
              renderSchedule();
            } }, ['×']),
          ]));
          el.appendChild(desc);
          el.appendChild(list);
          el.appendChild(h('div', { style: 'display:flex;gap:16px' }, [
            h('button', { type: 'button', className: 'cp-link', onclick: function () { addExercise(list); } }, ['+ Add Exercise']),
            h('button', { type: 'button', className: 'cp-link', style: 'color:rgba(255,255,255,0.6)', onclick: function () { addSection(list); } }, ['+ Add Section Header']),
          ]));
          document.getElementById('cp-workouts').appendChild(el);
          workouts.push(w);
          addExercise(list);
          name.focus();
          renderWorkoutNumbers();
          renderSchedule();
        };
        function renderWorkoutNumbers() {
          workouts.forEach(function (w, i) { w.el.querySelector('.cp-wnum').textContent = 'WORKOUT ' + (i + 1); });
        }

        // ── Schedule ──
        function weeks() {
          var n = parseInt(document.getElementById('cp-weeks').value, 10);
          return Math.min(MAX_WEEKS, Math.max(1, Number.isFinite(n) ? n : 1));
        }
        function dayLabel(d) {
          var sw = document.getElementById('cp-weekday').value;
          return sw === '' ? 'Day ' + (d + 1) : WEEKDAYS[(Number(sw) + d) % 7];
        }
        function renderSchedule() {
          var table = document.getElementById('cp-schedule');
          table.innerHTML = '';
          var head = h('tr', null, [h('th', { style: 'padding:6px;text-align:left;font-size:11px;color:rgba(255,255,255,0.4)' }, [''])]);
          for (var d = 0; d < 7; d++) head.appendChild(h('th', { style: 'padding:6px;text-align:left;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase' }, [dayLabel(d)]));
          table.appendChild(head);
          for (var wk = 0; wk < weeks(); wk++) {
            var tr = h('tr', null, [h('td', { style: 'padding:6px;font-size:12px;color:rgba(255,255,255,0.5);white-space:nowrap' }, ['Week ' + (wk + 1)])]);
            for (var day = 0; day < 7; day++) {
              (function (key) {
                var sel = h('select', { className: 'cp-sched', 'aria-label': 'Week ' + (wk + 1) + ' ' + dayLabel(day) },
                  [h('option', { value: 'rest' }, ['Rest'])].concat(workouts.map(function (w, i) { return h('option', { value: String(w.id) }, [workoutName(w, i)]); })));
                var cur = schedule[key];
                sel.value = cur && cur !== 'rest' && workouts.some(function (w) { return w.id === cur; }) ? String(cur) : 'rest';
                sel.className = 'cp-sched' + (sel.value === 'rest' ? ' rest' : '');
                sel.addEventListener('change', function () {
                  schedule[key] = sel.value === 'rest' ? 'rest' : Number(sel.value);
                  sel.className = 'cp-sched' + (sel.value === 'rest' ? ' rest' : '');
                });
                tr.appendChild(h('td', { style: 'padding:4px' }, [sel]));
              })(wk + '-' + day);
            }
            table.appendChild(tr);
          }
        }
        document.getElementById('cp-weeks').addEventListener('input', renderSchedule);
        document.getElementById('cp-weekday').addEventListener('change', renderSchedule);

        // ── Save ──
        function num(v) { var n = Number(String(v).trim()); return String(v).trim() === '' || !Number.isFinite(n) ? null : n; }
        function readWorkout(w, i) {
          var exercises = [];
          var problems = [];
          var supersetCount = {};
          Array.prototype.forEach.call(w.el.querySelectorAll('.cp-card'), function (card) {
            if (card.dataset.kind === 'section') {
              var title = card.querySelector('[data-f=title]').value.trim();
              if (!title) return;
              exercises.push({ name: title, isSectionHeader: true, sectionNotes: card.querySelector('[data-f=notes]').value.trim() });
              return;
            }
            var name = card.querySelector('[data-f=name]').value.trim();
            if (!name) return;
            var sets = [];
            Array.prototype.forEach.call(card.querySelectorAll('.cp-set'), function (row) {
              var reps = num(row.querySelector('[data-f=reps]').value);
              var weight = num(row.querySelector('[data-f=weight]').value);
              var goalText = row.querySelector('[data-f=goalText]').value.trim();
              var rest = num(row.querySelector('[data-f=rest]').value);
              var timer = num(row.querySelector('[data-f=timer]').value);
              if (reps === null && weight === null && !goalText) {
                if (rest !== null || timer !== null) problems.push(name + ': a set with a rest or time limit needs goal reps or goal text');
                return;
              }
              if (rest !== null && (!Number.isInteger(rest) || rest < 1 || rest > ${MAX_REST_SECONDS})) problems.push(name + ': rest must be from 1 to ${MAX_REST_SECONDS} seconds');
              if (timer !== null && (!Number.isInteger(timer) || timer < 1 || timer > ${MAX_TIMER_SECONDS})) problems.push(name + ': time limit must be from 1 to ${MAX_TIMER_SECONDS} seconds');
              if (reps !== null && (!Number.isInteger(reps) || reps < 0 || reps > 100)) problems.push(name + ': goal reps must be a whole number from 0 to 100');
              if (weight !== null && (weight < 0 || weight > 2000)) problems.push(name + ': goal weight must be from 0 to 2000 lbs');
              sets.push({ setType: row.querySelector('[data-f=setType]').value, plannedReps: reps === null ? 0 : reps, suggestedWeight: weight === null ? 0 : weight, repRange: row.querySelector('[data-f=range]').value.trim(), targetText: goalText, restSeconds: rest, setTimerSeconds: timer, setLabel: row.querySelector('[data-f=label]').value.trim() });
            });
            if (!sets.length) problems.push(name + ' (' + workoutName(w, i) + '): add at least one set with goal reps or goal text');
            var letter = card.querySelector('[data-f=superset]').value;
            var label = null;
            if (letter) { supersetCount[letter] = (supersetCount[letter] || 0) + 1; label = letter + supersetCount[letter]; }
            exercises.push({
              name: name,
              exerciseId: card.dataset.exerciseId ? Number(card.dataset.exerciseId) : null,
              supersetLabel: label,
              programNotes: card.querySelector('[data-f=coachNotes]').value.trim(),
              technique: card.querySelector('[data-f=technique]').value || null,
              sets: sets,
            });
          });
          return { workout: { name: workoutName(w, i), description: w.el.querySelector('[data-f=wdesc]').value.trim(), exercises: exercises }, problems: problems };
        }
        function showMsg(text, ok) {
          var box = document.getElementById('cp-msg');
          box.innerHTML = '';
          box.appendChild(h('div', { className: 'glass', style: 'padding:12px 16px;margin-bottom:20px;border-left:3px solid ' + (ok ? '#22c55e' : '#ef4444') }, [
            h('p', { style: 'font-size:13px;white-space:pre-line;color:' + (ok ? '#4ade80' : '#f87171') }, [text]),
          ]));
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        window.saveProgram = function () {
          var name = document.getElementById('cp-name').value.trim();
          if (!name) return showMsg('Give the program a name.');
          if (!workouts.length) return showMsg('Add at least one workout.');
          var read = workouts.map(readWorkout);
          var problems = [].concat.apply([], read.map(function (r) { return r.problems; }));
          if (problems.length) return showMsg(problems.slice(0, 8).join('\\n'));
          var byId = {};
          workouts.forEach(function (w, i) { byId[w.id] = read[i].workout; });
          var days = [];
          var used = 0;
          for (var wk = 0; wk < weeks(); wk++) {
            for (var d = 0; d < 7; d++) {
              var v = schedule[wk + '-' + d];
              if (v && v !== 'rest' && byId[v]) { days.push(JSON.parse(JSON.stringify(byId[v]))); used++; }
              else days.push({ name: 'Rest', isRest: true });
            }
          }
          if (!used) return showMsg('Put at least one workout on the schedule.');
          var sw = document.getElementById('cp-weekday').value;
          var btn = document.getElementById('cp-save');
          var label = btn.textContent;
          btn.disabled = true; btn.textContent = 'Creating…';
          fetch('/trainer/api/clients/' + CLIENT_ID + '/programs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              name: name,
              description: document.getElementById('cp-desc').value.trim(),
              programType: document.getElementById('cp-type').value,
              startWeekday: sw === '' ? null : Number(sw),
              workouts: days,
            }),
          }).then(function (r) { return r.json().then(function (data) { return { ok: r.ok, data: data }; }); })
            .then(function (res) {
              if (!res.ok) { showMsg(res.data.error || 'Could not create the program.'); return; }
              document.getElementById('cp-name').value = '';
              showMsg('Program "' + name + '" created. It is in the client\\'s My Workouts in the app.', true);
            })
            .catch(function () { showMsg('Could not reach RepLab. Check your connection and try again.'); })
            .finally(function () { btn.disabled = false; btn.textContent = label; });
        };

        addWorkout();
      })();
      </script>
    `, req.trainer));
  } catch (err) {
    console.error(err);
    res.status(500).send('Internal server error');
  }
});


// JSON API: search exercises for autocomplete
router.get('/api/exercises', trainerAuth, async (req, res) => {
  try {
    const exercises = await db.getExercises(req.trainer.userId, { search: req.query.q, limit: 20 });
    res.json(exercises);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch exercises' });
  }
});

// JSON API: get muscle groups
router.get('/api/muscle-groups', trainerAuth, async (req, res) => {
  try {
    const groups = await db.getMuscleGroups();
    res.json(groups);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch muscle groups' });
  }
});

// JSON API: create custom exercise
router.post('/api/exercises', trainerAuth, express.json(), validateBody(staffCreateExerciseBody), async (req, res) => {
  try {
    const { name, muscleGroup } = req.body;
    if (!name || !muscleGroup) return res.status(400).json({ error: 'Name and muscle group required' });
    const exercise = await db.createExercise(req.trainer.userId, name.trim(), muscleGroup, []);
    res.status(201).json(exercise);
  } catch (err) {
    res.status(500).json({ error: 'Failed to create exercise' });
  }
});

// JSON API: create program
router.post('/api/programs', trainerAuth, express.json(), validateBody(staffCreateProgramBody), async (req, res) => {
  try {
    const { name, description } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Program name is required' });
    const isAdmin = req.trainer.isAdmin || false;
    const userId = isAdmin ? null : req.trainer.userId;
    const { rows: [program] } = await pool.query(
      'INSERT INTO programs (user_id, name, description) VALUES ($1, $2, $3) RETURNING id, name',
      [userId, name.trim(), description?.trim() || '']
    );
    res.status(201).json(program);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'A program with that name already exists' });
    res.status(500).json({ error: 'Failed to create program' });
  }
});

// GET /trainer/create-workout — Redirect to React app with JWT bridge
router.get('/create-workout', trainerAuth, async (req, res) => {
  try {
    const user = await db.findUserById(req.trainer.userId);
    if (!user) return res.redirect('/trainer?error=User+not+found');
    const accessToken = generateAccessToken(user);
    const refreshToken = generateRefreshToken(user);
    const programId = req.query.programId;
    let target = '/clientworkouts/create?from=trainer';
    if (programId) target += '&programId=' + programId;
    return res.redirect(
      '/?authToken=' + encodeURIComponent(accessToken) +
      '&refreshToken=' + encodeURIComponent(refreshToken) +
      '&redirect=' + encodeURIComponent(target)
    );
  } catch (err) {
    console.error('Bridge error:', err);
    return res.redirect('/trainer?error=Failed+to+open+workout+builder');
  }
});

// OLD create-workout form (kept for reference, unreachable)
router.get('/create-workout-legacy', trainerAuth, async (req, res) => {
  const isAdmin = req.trainer.isAdmin || false;
  const msg = req.query.msg || '';
  const error = req.query.error || '';

  // Get programs for the dropdown
  const { rows: programs } = await pool.query(
    isAdmin
      ? 'SELECT id, name FROM programs WHERE user_id IS NULL ORDER BY name'
      : 'SELECT id, name FROM programs WHERE user_id = $1 ORDER BY name',
    isAdmin ? [] : [req.trainer.userId]
  );

  // Get muscle groups for custom exercise modal
  const muscleGroups = await db.getMuscleGroups();

  res.send(trainerPage('Create a Workout', `
    <div style="margin-bottom:20px;">
      <a href="/trainer" style="color:rgba(255,255,255,0.4);font-size:13px;text-decoration:none;font-weight:600;">
        <span style="margin-right:4px;">&larr;</span> Back to Dashboard
      </a>
    </div>
    <div class="header">
      <h1>Create a Workout</h1>
      <p>Add exercises, sets, reps, and weights. ${isAdmin ? 'This workout will be added to the Browse Workout Library.' : 'This workout will appear in your My Workouts.'}</p>
    </div>
    ${msg ? `<div class="glass" style="padding:12px 16px;border-left:3px solid #22c55e;margin-bottom:20px;"><p style="color:#4ade80;font-size:13px;">${esc(msg)}</p></div>` : ''}
    ${error ? `<div class="glass" style="padding:12px 16px;border-left:3px solid #ef4444;margin-bottom:20px;"><p style="color:#f87171;font-size:13px;">${esc(error)}</p></div>` : ''}
    <form method="POST" action="/trainer/create-workout" id="workout-form">
      <div class="glass" style="padding:24px;border-radius:16px;margin-bottom:20px;overflow:visible;">
        <div style="display:flex;gap:16px;flex-wrap:wrap;">
          <div style="flex:1;min-width:200px;">
            <label for="trainer-cw-workout-name">Workout Name</label>
            <input type="text" id="trainer-cw-workout-name" name="workoutName" placeholder="e.g. Upper Body A" required
              style="width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:15px;font-family:inherit;outline:none;box-sizing:border-box;" />
          </div>
          <div style="flex:1;min-width:200px;position:relative;">
            <label for="program-btn">Program</label>
            <input type="hidden" name="programId" id="program-value" value="" />
            <button type="button" id="program-btn" onclick="toggleProgramDropdown()"
              style="width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:rgba(255,255,255,0.5);font-size:15px;font-family:inherit;outline:none;box-sizing:border-box;text-align:left;cursor:pointer;display:flex;justify-content:space-between;align-items:center;">
              <span id="program-label">— No Program —</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="opacity:0.4;"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
            </button>
            <div id="program-dropdown" style="display:none;position:absolute;top:100%;left:0;right:0;z-index:200;margin-top:4px;background:rgba(20,20,20,0.98);border:1px solid rgba(255,255,255,0.15);border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,0.6);max-height:280px;overflow-y:auto;">
              <div style="padding:4px;">
                <button type="button" onclick="selectProgram('','— No Program —')" style="width:100%;text-align:left;padding:10px 14px;border:none;background:none;color:rgba(255,255,255,0.5);font-size:13px;cursor:pointer;font-family:inherit;border-radius:8px;transition:background 0.1s;" onmouseover="this.style.background='rgba(255,255,255,0.08)'" onmouseout="this.style.background='none'">— No Program —</button>
                ${programs.map(p => `<button type="button" onclick="selectProgram('${p.id}','${esc(p.name).replace(/'/g, "\\'")}')" style="width:100%;text-align:left;padding:10px 14px;border:none;background:none;color:#fff;font-size:13px;cursor:pointer;font-family:inherit;border-radius:8px;transition:background 0.1s;" onmouseover="this.style.background='rgba(255,255,255,0.08)'" onmouseout="this.style.background='none'">${esc(p.name)}</button>`).join('')}
                <div style="border-top:1px solid rgba(255,255,255,0.08);margin:4px 0;"></div>
                <button type="button" onclick="document.getElementById('program-dropdown').style.display='none';openNewProgramModal()" style="width:100%;text-align:left;padding:10px 14px;border:none;background:none;color:#ef4444;font-size:13px;cursor:pointer;font-family:inherit;border-radius:8px;font-weight:600;transition:background 0.1s;" onmouseover="this.style.background='rgba(239,68,68,0.08)'" onmouseout="this.style.background='none'">+ New Program</button>
              </div>
            </div>
          </div>
        </div>
        <div style="margin-top:16px;">
          <label for="trainer-cw-description">Description <span style="color:rgba(255,255,255,0.2);">(optional)</span></label>
          <input type="text" id="trainer-cw-description" name="description" placeholder="e.g. Chest, Shoulders, Triceps"
            style="width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:15px;font-family:inherit;outline:none;box-sizing:border-box;" />
        </div>
      </div>

      <div id="exercises-container"></div>

      <div style="display:flex;gap:8px;margin-bottom:20px;">
        <button type="button" onclick="addExercise()" class="btn-ghost" style="flex:1;text-align:center;padding:14px;margin:0;">
          + Add Exercise
        </button>
        <button type="button" onclick="addSectionHeader()" class="btn-ghost" style="flex:1;text-align:center;padding:14px;margin:0;border-color:rgba(255,255,255,0.15);">
          + Add Section Header
        </button>
      </div>

      <button type="submit" class="btn" style="width:100%;padding:14px;font-size:15px;margin:0;">
        Save Workout
      </button>
    </form>

    <!-- Set Type Picker Modal -->
    <div id="settype-modal" style="display:none;position:fixed;inset:0;z-index:9998;align-items:center;justify-content:center;background:rgba(0,0,0,0.6);" onclick="if(event.target===this)this.style.display='none'">
      <div style="padding:16px;max-width:300px;width:85%;border-radius:16px;background:rgba(25,25,25,0.98);border:1px solid rgba(255,255,255,0.1);box-shadow:0 20px 60px rgba(0,0,0,0.8);">
        <h3 style="font-size:14px;font-weight:700;color:#fff;margin-bottom:12px;">Set Type</h3>
        <div id="settype-options"></div>
      </div>
    </div>

    <!-- Custom Exercise Modal -->
    <div id="custom-ex-modal" style="display:none;position:fixed;inset:0;z-index:9999;align-items:center;justify-content:center;background:rgba(0,0,0,0.7);" onclick="if(event.target===this)this.style.display='none'">
      <div class="glass" style="padding:24px;max-width:400px;width:90%;border-radius:16px;">
        <h3 style="font-size:16px;font-weight:700;color:#fff;margin-bottom:16px;">Add Custom Exercise</h3>
        <div style="margin-bottom:12px;">
          <label for="custom-ex-name">Exercise Name</label>
          <input type="text" id="custom-ex-name" placeholder="e.g. Cable Lateral Raise"
            style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;box-sizing:border-box;" />
        </div>
        <div style="margin-bottom:16px;">
          <label for="custom-ex-muscle">Muscle Group</label>
          <select id="custom-ex-muscle" style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;box-sizing:border-box;-webkit-appearance:none;">
            ${muscleGroups.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join('')}
          </select>
        </div>
        <button type="button" onclick="saveCustomExercise()" class="btn" style="margin:0;width:100%;padding:12px;font-size:14px;">Add Exercise</button>
      </div>
    </div>

    <!-- New Program Modal -->
    <div id="new-program-modal" style="display:none;position:fixed;inset:0;z-index:9999;align-items:center;justify-content:center;background:rgba(0,0,0,0.7);" onclick="if(event.target===this)this.style.display='none'">
      <div class="glass" style="padding:24px;max-width:400px;width:90%;border-radius:16px;">
        <h3 style="font-size:16px;font-weight:700;color:#fff;margin-bottom:16px;">Create New Program</h3>
        <div style="margin-bottom:12px;">
          <label for="new-program-name">Program Name</label>
          <input type="text" id="new-program-name" placeholder="e.g. 4-Week Strength Program"
            style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;box-sizing:border-box;" />
        </div>
        <div style="margin-bottom:16px;">
          <label for="new-program-desc">Description <span style="color:rgba(255,255,255,0.2);">(optional)</span></label>
          <input type="text" id="new-program-desc" placeholder="e.g. Progressive overload focused"
            style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;box-sizing:border-box;" />
        </div>
        <div id="new-program-error" style="display:none;background:rgba(239,68,68,0.15);border:1px solid rgba(239,68,68,0.3);border-radius:10px;padding:10px 14px;font-size:13px;color:#f87171;margin-bottom:12px;text-align:center;"></div>
        <div style="display:flex;gap:8px;">
          <button type="button" onclick="document.getElementById('new-program-modal').style.display='none'" class="btn-ghost" style="margin:0;flex:1;text-align:center;padding:12px;font-size:14px;">Cancel</button>
          <button type="button" onclick="saveNewProgram()" class="btn" style="margin:0;flex:1;padding:12px;font-size:14px;">Create Program</button>
        </div>
      </div>
    </div>

    <script>
      function toggleProgramDropdown() {
        const dd = document.getElementById('program-dropdown');
        dd.style.display = dd.style.display === 'none' ? 'block' : 'none';
      }
      function selectProgram(id, name) {
        document.getElementById('program-value').value = id;
        document.getElementById('program-label').textContent = name;
        document.getElementById('program-btn').style.color = id ? '#fff' : 'rgba(255,255,255,0.5)';
        document.getElementById('program-dropdown').style.display = 'none';
      }
      document.addEventListener('click', function(e) {
        if (!e.target.closest('#program-btn') && !e.target.closest('#program-dropdown')) {
          document.getElementById('program-dropdown').style.display = 'none';
        }
      });

      function openNewProgramModal() {
        document.getElementById('new-program-name').value = '';
        document.getElementById('new-program-desc').value = '';
        document.getElementById('new-program-error').style.display = 'none';
        document.getElementById('new-program-modal').style.display = 'flex';
        setTimeout(() => document.getElementById('new-program-name').focus(), 100);
      }

      async function saveNewProgram() {
        const name = document.getElementById('new-program-name').value.trim();
        const desc = document.getElementById('new-program-desc').value.trim();
        const errorDiv = document.getElementById('new-program-error');
        if (!name) {
          errorDiv.textContent = 'Program name is required';
          errorDiv.style.display = 'block';
          return;
        }
        errorDiv.style.display = 'none';
        try {
          const resp = await fetch('/trainer/api/programs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, description: desc }),
          });
          const data = await resp.json();
          if (!resp.ok) {
            errorDiv.textContent = data.error || 'Failed to create program';
            errorDiv.style.display = 'block';
            return;
          }
          // Add the new program to the dropdown and select it
          const dd = document.getElementById('program-dropdown').querySelector('div');
          const separator = dd.querySelector('div[style*="border-top"]');
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.onclick = function() { selectProgram(data.id, data.name); };
          btn.style.cssText = 'width:100%;text-align:left;padding:10px 14px;border:none;background:none;color:#fff;font-size:13px;cursor:pointer;font-family:inherit;border-radius:8px;transition:background 0.1s;';
          btn.onmouseover = function() { this.style.background = 'rgba(255,255,255,0.08)'; };
          btn.onmouseout = function() { this.style.background = 'none'; };
          btn.textContent = data.name;
          dd.insertBefore(btn, separator);
          selectProgram(data.id, data.name);
          document.getElementById('new-program-modal').style.display = 'none';
        } catch (err) {
          errorDiv.textContent = 'Something went wrong';
          errorDiv.style.display = 'block';
        }
      }

      ${exerciseCardScript('/trainer/api')}

      addExercise();

      // Validate and AJAX submit — stay on page after save
      document.getElementById('workout-form').addEventListener('submit', function(e) {
        e.preventDefault();
        var form = this;
        var cards = document.querySelectorAll('[id^="exercise-"]');
        var invalid = [];
        cards.forEach(function(card) {
          var idx = card.id.replace('exercise-', '');
          var input = document.getElementById('ex-search-' + idx);
          if (input && input.value.trim() && !validatedExercises[idx]) {
            invalid.push(input.value.trim());
            input.style.borderBottom = '2px solid #ef4444';
          }
        });
        if (invalid.length > 0) {
          alert('Please select exercises from the library or add them as custom exercises:\\n\\n' + invalid.join('\\n'));
          return;
        }
        var submitBtn = form.querySelector('[type="submit"]');
        var origText = submitBtn.textContent;
        submitBtn.textContent = 'Saving...';
        submitBtn.disabled = true;
        fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)) })
          .then(function() {
            var existing = document.getElementById('save-msg');
            if (existing) existing.remove();
            var msg = document.createElement('div');
            msg.id = 'save-msg';
            msg.className = 'glass';
            msg.style.cssText = 'padding:12px 16px;border-left:3px solid #22c55e;margin-bottom:20px;';
            msg.innerHTML = '<p style="color:#4ade80;font-size:13px;">Workout saved successfully</p>';
            form.parentNode.insertBefore(msg, form);
            window.scrollTo({ top: 0, behavior: 'smooth' });
            setTimeout(function() { if (msg.parentNode) msg.remove(); }, 4000);
          })
          .catch(function() { alert('Failed to save. Please try again.'); })
          .finally(function() { submitBtn.textContent = origText; submitBtn.disabled = false; });
      });
    </script>
  `, req.trainer));
});

// GET /trainer/workouts — View current workouts
router.get('/workouts', trainerAuth, async (req, res) => {
  const isAdmin = req.trainer.isAdmin || false;
  try {
    const { rows: programs } = await pool.query(
      isAdmin
        ? 'SELECT id, name, description FROM programs WHERE user_id IS NULL ORDER BY name'
        : 'SELECT id, name, description FROM programs WHERE user_id = $1 ORDER BY name',
      isAdmin ? [] : [req.trainer.userId]
    );

    let content = '';
    if (programs.length === 0) {
      content = '<div class="glass" style="padding:40px;text-align:center;"><p style="color:rgba(255,255,255,0.4);font-size:14px;">No programs yet. <a href="/trainer/create-workout" style="color:#ef4444;text-decoration:none;font-weight:600;">Create your first workout</a></p></div>';
    } else {
      for (const program of programs) {
        const { rows: templates } = await pool.query(
          'SELECT t.id, t.name, t.description, t.is_rest, t.sort_order, ' +
          '(SELECT COUNT(*) FROM template_exercises te WHERE te.template_id = t.id) AS exercise_count ' +
          'FROM templates t WHERE t.program_id = $1 ORDER BY t.sort_order',
          [program.id]
        );

        const workoutRows = templates.map((t, i) => {
          const rowBg = i % 2 === 0 ? 'background:rgba(255,255,255,0.02);' : '';
          if (t.is_rest) {
            return '<tr style="' + rowBg + '">' +
              '<td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.3);font-style:italic;">' +
                '<span style="display:inline-flex;align-items:center;gap:6px;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="opacity:0.4;"><path stroke-linecap="round" stroke-linejoin="round" d="M21.752 15.002A9.718 9.718 0 0118 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 003 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 009.002-5.998z"/></svg>Rest Day</span>' +
              '</td><td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.2);">—</td>' +
              '<td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.2);">—</td>' +
              '<td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);"></td></tr>';
          }
          return '<tr style="' + rowBg + 'transition:background 0.15s;" onmouseover="this.style.background=\'rgba(255,255,255,0.05)\'" onmouseout="this.style.background=\'' + (i % 2 === 0 ? 'rgba(255,255,255,0.02)' : 'transparent') + '\'">' +
            '<td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);">' +
              '<div style="font-weight:700;color:#fff;font-size:14px;">' + esc(t.name) + '</div>' +
            '</td>' +
            '<td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.5);font-size:13px;">' + (t.description ? esc(t.description) : '<span style="color:rgba(255,255,255,0.2);">—</span>') + '</td>' +
            '<td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);">' +
              '<span style="display:inline-block;padding:4px 10px;border-radius:6px;background:rgba(255,255,255,0.06);font-size:12px;color:rgba(255,255,255,0.6);font-weight:600;">' + t.exercise_count + ' exercises</span>' +
            '</td>' +
            '<td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);text-align:right;white-space:nowrap;">' +
              '<a href="/trainer/edit-workout/' + t.id + '" style="color:#ef4444;text-decoration:none;font-size:11px;font-weight:600;padding:6px 10px;border-radius:7px;border:1px solid rgba(239,68,68,0.3);margin-right:4px;" onmouseover="this.style.background=\'rgba(239,68,68,0.1)\'" onmouseout="this.style.background=\'none\'">Edit</a>' +
              '<form method="POST" action="/trainer/copy-workout/' + t.id + '" style="display:inline;margin-right:4px;">' +
                '<button type="submit" style="color:rgba(255,255,255,0.5);background:none;text-decoration:none;font-size:11px;font-weight:600;padding:6px 10px;border-radius:7px;border:1px solid rgba(255,255,255,0.1);cursor:pointer;font-family:inherit;" onmouseover="this.style.color=\'#3b82f6\';this.style.borderColor=\'rgba(59,130,246,0.3)\';this.style.background=\'rgba(59,130,246,0.08)\'" onmouseout="this.style.color=\'rgba(255,255,255,0.5)\';this.style.borderColor=\'rgba(255,255,255,0.1)\';this.style.background=\'none\'">Copy</button>' +
              '</form>' +
              '<form method="POST" action="/trainer/delete-workout/' + t.id + '" style="display:inline;" onsubmit="return confirm(\'Delete this workout and all its exercises? This cannot be undone.\')">' +
                '<button type="submit" style="color:rgba(255,255,255,0.3);background:none;text-decoration:none;font-size:11px;font-weight:600;padding:6px 10px;border-radius:7px;border:1px solid rgba(255,255,255,0.08);cursor:pointer;font-family:inherit;" onmouseover="this.style.color=\'#ef4444\';this.style.borderColor=\'rgba(239,68,68,0.3)\';this.style.background=\'rgba(239,68,68,0.08)\'" onmouseout="this.style.color=\'rgba(255,255,255,0.3)\';this.style.borderColor=\'rgba(255,255,255,0.08)\';this.style.background=\'none\'">Delete</button>' +
              '</form>' +
            '</td>' +
          '</tr>';
        }).join('');

        const nonRest = templates.filter(t => !t.is_rest).length;
        const totalExercises = templates.reduce((s, t) => s + (Number(t.exercise_count) || 0), 0);
        content += '<div class="glass" style="border-radius:16px;overflow:hidden;margin-bottom:24px;">' +
          '<div style="padding:20px 24px;border-bottom:1px solid rgba(255,255,255,0.08);display:flex;align-items:center;justify-content:space-between;">' +
            '<div>' +
              '<h3 style="font-size:18px;font-weight:800;color:#fff;margin:0;letter-spacing:-0.3px;">' + esc(program.name) + '</h3>' +
              '<p style="font-size:12px;color:rgba(255,255,255,0.4);margin-top:4px;">' +
                nonRest + ' workout' + (nonRest !== 1 ? 's' : '') +
                ' &middot; ' + totalExercises + ' total exercises' +
                (program.description ? ' &middot; ' + esc(program.description) : '') +
              '</p>' +
            '</div>' +
            '<div style="display:flex;gap:6px;">' +
              '<span style="padding:5px 12px;border-radius:8px;background:rgba(239,68,68,0.1);color:#ef4444;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1px;">' + templates.length + ' days</span>' +
            '</div>' +
          '</div>' +
          (templates.length > 0
            ? '<div class="table-wrap"><table style="width:100%;border-collapse:collapse;">' +
                '<thead><tr>' +
                  '<th style="padding:12px 20px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:700;background:rgba(255,255,255,0.04);border-bottom:2px solid rgba(255,255,255,0.08);">Workout</th>' +
                  '<th style="padding:12px 20px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:700;background:rgba(255,255,255,0.04);border-bottom:2px solid rgba(255,255,255,0.08);">Description</th>' +
                  '<th style="padding:12px 20px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:700;background:rgba(255,255,255,0.04);border-bottom:2px solid rgba(255,255,255,0.08);">Exercises</th>' +
                  '<th style="padding:12px 20px;width:90px;background:rgba(255,255,255,0.04);border-bottom:2px solid rgba(255,255,255,0.08);"></th>' +
                '</tr></thead>' +
                '<tbody>' + workoutRows + '</tbody>' +
              '</table></div>'
            : '<div style="padding:24px;text-align:center;"><p style="color:rgba(255,255,255,0.3);font-size:13px;">No workouts in this program yet.</p></div>'
          ) +
        '</div>';
      }
    }

    res.send(trainerPage('View Current Workouts', '<div style="margin-bottom:20px;">' +
      '<a href="/trainer" style="color:rgba(255,255,255,0.4);font-size:13px;text-decoration:none;font-weight:600;">' +
        '<span style="margin-right:4px;">&larr;</span> Back to Dashboard' +
      '</a>' +
    '</div>' +
    '<div class="header">' +
      '<h1>Current Workouts</h1>' +
      '<p>' + programs.length + ' program' + (programs.length !== 1 ? 's' : '') + ' &middot; ' + (isAdmin ? 'Browse Workout Library' : 'My Workouts') + '</p>' +
    '</div>' +
    '<a href="/trainer/create-workout" class="btn" style="margin-bottom:24px;">+ Create New Workout</a>' +
    content, req.trainer));
  } catch (err) {
    console.error('View workouts error:', err);
    res.status(500).send(trainerPage('Error', '<p style="color:#f87171;">Failed to load workouts.</p>', req.trainer));
  }
});

// POST /trainer/create-workout — Save the workout
router.post('/create-workout', trainerAuth, express.urlencoded({ extended: true }), async (req, res) => {
  const isAdmin = req.trainer.isAdmin || false;
  const { workoutName, description, programId, exercises } = req.body;

  if (!workoutName?.trim()) {
    return res.redirect('/trainer/create-workout?error=Workout+name+is+required');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // If no program selected, find or create a default one
    let finalProgramId = programId ? Number(programId) : null;
    if (!finalProgramId) {
      const programName = isAdmin ? 'Trainer Workouts' : 'My Workouts';
      const userId = isAdmin ? null : req.trainer.userId;
      const { rows: existing } = await client.query(
        userId
          ? 'SELECT id FROM programs WHERE name = $1 AND user_id = $2'
          : 'SELECT id FROM programs WHERE name = $1 AND user_id IS NULL',
        userId ? [programName, userId] : [programName]
      );
      if (existing.length > 0) {
        finalProgramId = existing[0].id;
      } else {
        const { rows: [newProg] } = await client.query(
          'INSERT INTO programs (user_id, name, description) VALUES ($1, $2, $3) RETURNING id',
          [userId, programName, '']
        );
        finalProgramId = newProg.id;
      }
    }

    const userId = isAdmin ? null : req.trainer.userId;

    // Get current max sort_order
    const { rows: sortRows } = await client.query(
      'SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_sort FROM templates WHERE program_id = $1',
      [finalProgramId]
    );
    const sortOrder = sortRows[0].next_sort;

    // Create template
    const { rows: [tmpl] } = await client.query(
      'INSERT INTO templates (user_id, program_id, name, description, is_rest, sort_order) VALUES ($1, $2, $3, $4, FALSE, $5) RETURNING id',
      [userId, finalProgramId, workoutName.trim(), description?.trim() || '', sortOrder]
    );

    // Insert exercises and sets (including section headers)
    if (exercises && typeof exercises === 'object') {
      const exArray = Array.isArray(exercises) ? exercises : Object.values(exercises);
      let exSortOrder = 0;
      for (const ex of exArray) {
        if (!ex?.name?.trim()) continue;
        if (ex.isSectionHeader === '1') {
          await client.query(
            'INSERT INTO template_exercises (template_id, name, set_type, set_number, planned_reps, suggested_weight, sort_order, is_section_header, section_notes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
            [tmpl.id, ex.name.trim(), 'straight', 1, 0, 0, exSortOrder, true, ex.sectionNotes?.trim() || '']
          );
        } else {
          const setType = ex.setType || 'straight';
          const sets = ex.sets ? (Array.isArray(ex.sets) ? ex.sets : Object.values(ex.sets)) : [];
          let setNum = 1;
          for (const set of sets) {
            if (!set) continue;
            await client.query(
              'INSERT INTO template_exercises (template_id, name, set_type, set_number, planned_reps, suggested_weight, sort_order) VALUES ($1, $2, $3, $4, $5, $6, $7)',
              [tmpl.id, ex.name.trim(), setType, setNum++, parseInt(set.reps) || 10, parseInt(set.weight) || 0, exSortOrder]
            );
          }
        }
        exSortOrder++;
      }
    }

    await client.query('COMMIT');
    res.redirect('/trainer/create-workout?msg=Workout+"' + encodeURIComponent(workoutName.trim()) + '"+created+successfully');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('Create workout error:', err);
    res.redirect('/trainer/create-workout?error=Failed+to+create+workout');
  } finally {
    client.release();
  }
});

// GET /trainer/edit-workout/:id — Redirect to React app with JWT bridge
router.get('/edit-workout/:id', trainerAuth, async (req, res) => {
  try {
    const user = await db.findUserById(req.trainer.userId);
    if (!user) return res.redirect('/trainer?error=User+not+found');
    const accessToken = generateAccessToken(user);
    const refreshToken = generateRefreshToken(user);
    const target = '/clientworkouts/edit/' + req.params.id + '?from=trainer';
    return res.redirect(
      '/?authToken=' + encodeURIComponent(accessToken) +
      '&refreshToken=' + encodeURIComponent(refreshToken) +
      '&redirect=' + encodeURIComponent(target)
    );
  } catch (err) {
    console.error('Bridge error:', err);
    return res.redirect('/trainer?error=Failed+to+open+workout+editor');
  }
});

// OLD edit-workout form (kept for reference, unreachable)
router.get('/edit-workout-legacy/:id', trainerAuth, async (req, res) => {
  const isAdmin = req.trainer.isAdmin || false;
  const templateId = Number(req.params.id);
  const msg = req.query.msg || '';
  const error = req.query.error || '';

  try {
    // Load the template
    const { rows: tmplRows } = await pool.query(
      'SELECT t.*, p.name AS program_name FROM templates t LEFT JOIN programs p ON p.id = t.program_id WHERE t.id = $1',
      [templateId]
    );
    if (!tmplRows[0]) return res.redirect('/trainer/workouts');
    const tmpl = tmplRows[0];

    // Verify ownership
    if (!isAdmin && tmpl.user_id !== req.trainer.userId) return res.redirect('/trainer/workouts');

    // Load exercises (including section headers)
    const { rows: exercises } = await pool.query(
      'SELECT name, set_type, set_number, planned_reps, suggested_weight, sort_order, is_section_header, section_notes FROM template_exercises WHERE template_id = $1 ORDER BY sort_order, set_number',
      [templateId]
    );

    // Group by exercise
    const exerciseMap = new Map();
    for (const ex of exercises) {
      if (ex.is_section_header) {
        exerciseMap.set(ex.sort_order, { name: ex.name, isSectionHeader: true, sectionNotes: ex.section_notes || '' });
        continue;
      }
      if (!exerciseMap.has(ex.sort_order)) {
        exerciseMap.set(ex.sort_order, { name: ex.name, setType: ex.set_type || 'straight', sets: [] });
      }
      exerciseMap.get(ex.sort_order).sets.push({ reps: ex.planned_reps, weight: Number(ex.suggested_weight) });
    }
    const exerciseList = [...exerciseMap.values()];

    // Load programs for dropdown
    const { rows: programs } = await pool.query(
      isAdmin
        ? 'SELECT id, name FROM programs WHERE user_id IS NULL ORDER BY name'
        : 'SELECT id, name FROM programs WHERE user_id = $1 ORDER BY name',
      isAdmin ? [] : [req.trainer.userId]
    );
    const muscleGroups = await db.getMuscleGroups();
    const apiBase = '/trainer/api';

    res.send(trainerPage('Edit Workout', `
    <div style="margin-bottom:20px;">
      <a href="/trainer/workouts" style="color:rgba(255,255,255,0.4);font-size:13px;text-decoration:none;font-weight:600;">
        <span style="margin-right:4px;">&larr;</span> Back to Workouts
      </a>
    </div>
    <div class="header">
      <h1>Edit Workout</h1>
      <p>Editing <strong style="color:#fff;">${esc(tmpl.name)}</strong>${tmpl.program_name ? ' in ' + esc(tmpl.program_name) : ''}</p>
    </div>
    ${msg ? '<div class="glass" style="padding:12px 16px;border-left:3px solid #22c55e;margin-bottom:20px;"><p style="color:#4ade80;font-size:13px;">' + esc(msg) + '</p></div>' : ''}
    ${error ? '<div class="glass" style="padding:12px 16px;border-left:3px solid #ef4444;margin-bottom:20px;"><p style="color:#f87171;font-size:13px;">' + esc(error) + '</p></div>' : ''}
    <form method="POST" action="/trainer/edit-workout/${templateId}">
      <div class="glass" style="padding:24px;border-radius:16px;margin-bottom:20px;overflow:visible;">
        <div style="display:flex;gap:16px;flex-wrap:wrap;">
          <div style="flex:1;min-width:200px;">
            <label for="trainer-ew-workout-name">Workout Name</label>
            <input type="text" id="trainer-ew-workout-name" name="workoutName" value="${esc(tmpl.name)}" required style="width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:15px;font-family:inherit;outline:none;box-sizing:border-box;" />
          </div>
          <div style="flex:1;min-width:200px;">
            <label for="trainer-ew-program-id">Program</label>
            <select id="trainer-ew-program-id" name="programId" style="width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:15px;font-family:inherit;outline:none;box-sizing:border-box;">
              <option value="">— No Program —</option>
              ${programs.map(p => '<option value="' + p.id + '"' + (p.id === tmpl.program_id ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('')}
            </select>
          </div>
        </div>
        <div style="margin-top:16px;">
          <label for="trainer-ew-description">Description <span style="color:rgba(255,255,255,0.2);">(optional)</span></label>
          <input type="text" id="trainer-ew-description" name="description" value="${esc(tmpl.description || '')}" placeholder="e.g. Chest, Shoulders, Triceps" style="width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:15px;font-family:inherit;outline:none;box-sizing:border-box;" />
        </div>
      </div>
      <div id="exercises-container"></div>
      <div style="display:flex;gap:8px;margin-bottom:20px;">
        <button type="button" onclick="addExercise()" class="btn-ghost" style="flex:1;text-align:center;padding:14px;margin:0;">+ Add Exercise</button>
        <button type="button" onclick="addSectionHeader()" class="btn-ghost" style="flex:1;text-align:center;padding:14px;margin:0;border-color:rgba(255,255,255,0.15);">+ Add Section Header</button>
      </div>
      <div style="display:flex;gap:8px;">
        <button type="submit" class="btn" style="flex:1;padding:14px;font-size:15px;margin:0;">Save Changes</button>
        <a href="/trainer/workouts" class="btn-ghost" style="flex:none;padding:14px 24px;margin:0;text-align:center;font-size:15px;">Cancel</a>
      </div>
    </form>

    <!-- Set Type Picker Modal -->
    <div id="settype-modal" style="display:none;position:fixed;inset:0;z-index:9998;align-items:center;justify-content:center;background:rgba(0,0,0,0.6);" onclick="if(event.target===this)this.style.display='none'">
      <div style="padding:16px;max-width:300px;width:85%;border-radius:16px;background:rgba(25,25,25,0.98);border:1px solid rgba(255,255,255,0.1);box-shadow:0 20px 60px rgba(0,0,0,0.8);">
        <h3 style="font-size:14px;font-weight:700;color:#fff;margin-bottom:12px;">Set Type</h3>
        <div id="settype-options"></div>
      </div>
    </div>

    <!-- Custom Exercise Modal -->
    <div id="custom-ex-modal" style="display:none;position:fixed;inset:0;z-index:9999;align-items:center;justify-content:center;background:rgba(0,0,0,0.7);" onclick="if(event.target===this)this.style.display='none'">
      <div class="glass" style="padding:24px;max-width:400px;width:90%;border-radius:16px;">
        <h3 style="font-size:16px;font-weight:700;color:#fff;margin-bottom:16px;">Add Custom Exercise</h3>
        <div style="margin-bottom:12px;"><label for="custom-ex-name">Exercise Name</label>
          <input type="text" id="custom-ex-name" style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;box-sizing:border-box;" />
        </div>
        <div style="margin-bottom:16px;"><label for="custom-ex-muscle">Muscle Group</label>
          <select id="custom-ex-muscle" style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;box-sizing:border-box;">
            ${muscleGroups.map(g => '<option value="' + esc(g) + '">' + esc(g) + '</option>').join('')}
          </select>
        </div>
        <button type="button" onclick="saveCustomExercise()" class="btn" style="margin:0;width:100%;padding:12px;">Add Exercise</button>
      </div>
    </div>

    <script>
      var EXISTING = ${JSON.stringify(exerciseList)};

      ${exerciseCardScript(apiBase)}

      // Load existing exercises (including section headers)
      EXISTING.forEach(function(ex) {
        if (ex.isSectionHeader) { addSectionHeader(ex); }
        else { addExercise(ex); }
      });
      if (EXISTING.length === 0) addExercise();

      // AJAX form submit — stay on page after save
      document.querySelector('form').addEventListener('submit', function(e) {
        e.preventDefault();
        var form = this;
        var submitBtn = form.querySelector('[type="submit"]');
        var origText = submitBtn.textContent;
        submitBtn.textContent = 'Saving...';
        submitBtn.disabled = true;
        fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)) })
          .then(function() {
            var existing = document.getElementById('save-msg');
            if (existing) existing.remove();
            var msg = document.createElement('div');
            msg.id = 'save-msg';
            msg.className = 'glass';
            msg.style.cssText = 'padding:12px 16px;border-left:3px solid #22c55e;margin-bottom:20px;';
            msg.innerHTML = '<p style="color:#4ade80;font-size:13px;">Changes saved successfully</p>';
            form.parentNode.insertBefore(msg, form);
            window.scrollTo({ top: 0, behavior: 'smooth' });
            setTimeout(function() { if (msg.parentNode) msg.remove(); }, 4000);
          })
          .catch(function() { alert('Failed to save. Please try again.'); })
          .finally(function() { submitBtn.textContent = origText; submitBtn.disabled = false; });
      });
    </script>
    `, req.trainer));
  } catch (err) {
    console.error('Edit workout error:', err);
    res.redirect('/trainer/workouts');
  }
});

// POST /trainer/edit-workout/:id — Save edited workout
router.post('/edit-workout/:id', trainerAuth, express.urlencoded({ extended: true }), async (req, res) => {
  const isAdmin = req.trainer.isAdmin || false;
  const templateId = Number(req.params.id);
  const { workoutName, description, programId, exercises } = req.body;

  if (!workoutName?.trim()) return res.redirect('/trainer/edit-workout/' + templateId + '?error=Workout+name+is+required');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Verify ownership
    const { rows: tmplRows } = await client.query('SELECT user_id, program_id FROM templates WHERE id = $1', [templateId]);
    if (!tmplRows[0]) {
      await client.query('ROLLBACK');
      return res.redirect('/trainer/workouts');
    }
    if (!isAdmin && tmplRows[0].user_id !== req.trainer.userId) {
      await client.query('ROLLBACK');
      return res.redirect('/trainer/workouts');
    }

    // Update template
    const newProgramId = programId ? Number(programId) : tmplRows[0].program_id;
    await client.query(
      'UPDATE templates SET name = $1, description = $2, program_id = $3 WHERE id = $4',
      [workoutName.trim(), description?.trim() || '', newProgramId, templateId]
    );
    // Linked naming: the new name shows on every dated day of this workout.
    await clearDayNamesForTemplate(client, templateId);

    // Delete old exercises and insert new ones (including section headers)
    await client.query('DELETE FROM template_exercises WHERE template_id = $1', [templateId]);

    if (exercises && typeof exercises === 'object') {
      const exArray = Array.isArray(exercises) ? exercises : Object.values(exercises);
      let exSort = 0;
      for (const ex of exArray) {
        if (!ex?.name?.trim()) continue;
        if (ex.isSectionHeader === '1') {
          await client.query(
            'INSERT INTO template_exercises (template_id, name, set_type, set_number, planned_reps, suggested_weight, sort_order, is_section_header, section_notes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
            [templateId, ex.name.trim(), 'straight', 1, 0, 0, exSort, true, ex.sectionNotes?.trim() || '']
          );
        } else {
          const setType = ex.setType || 'straight';
          const sets = ex.sets ? (Array.isArray(ex.sets) ? ex.sets : Object.values(ex.sets)) : [];
          let setNum = 1;
          for (const set of sets) {
            if (!set) continue;
            await client.query(
              'INSERT INTO template_exercises (template_id, name, set_type, set_number, planned_reps, suggested_weight, sort_order) VALUES ($1, $2, $3, $4, $5, $6, $7)',
              [templateId, ex.name.trim(), setType, setNum++, parseInt(set.reps) || 10, parseInt(set.weight) || 0, exSort]
            );
          }
        }
        exSort++;
      }
    }

    await client.query('COMMIT');
    res.redirect('/trainer/edit-workout/' + templateId + '?msg=Workout+updated+successfully');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('Save edit error:', err);
    res.redirect('/trainer/edit-workout/' + templateId + '?error=Failed+to+save+changes');
  } finally {
    client.release();
  }
});

// POST /trainer/delete-workout/:id — Delete workout (POST, not GET, to prevent CSRF via &lt;img&gt; or prefetched links)
router.post('/delete-workout/:id', trainerAuth, async (req, res) => {
  const isAdmin = req.trainer.isAdmin || false;
  try {
    const { rows } = await pool.query('SELECT user_id FROM templates WHERE id = $1', [Number(req.params.id)]);
    if (rows[0] && (isAdmin || rows[0].user_id === req.trainer.userId)) {
      await pool.query('DELETE FROM templates WHERE id = $1', [Number(req.params.id)]);
    }
    res.redirect('/trainer/workouts');
  } catch (err) { console.error(err); res.redirect('/trainer/workouts'); }
});

// POST /trainer/copy-workout/:id — Duplicate workout (POST, not GET, to prevent CSRF via &lt;img&gt; or prefetched links)
router.post('/copy-workout/:id', trainerAuth, async (req, res) => {
  const isAdmin = req.trainer.isAdmin || false;
  const templateId = Number(req.params.id);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: tmplRows } = await client.query('SELECT * FROM templates WHERE id = $1', [templateId]);
    if (!tmplRows[0]) {
      await client.query('ROLLBACK');
      return res.redirect('/trainer/workouts');
    }
    const tmpl = tmplRows[0];
    if (!isAdmin && tmpl.user_id !== req.trainer.userId) {
      await client.query('ROLLBACK');
      return res.redirect('/trainer/workouts');
    }

    // Get max sort order
    const { rows: sortRows } = await client.query('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_sort FROM templates WHERE program_id = $1', [tmpl.program_id]);

    // Create copy
    const { rows: [newTmpl] } = await client.query(
      'INSERT INTO templates (user_id, program_id, name, description, is_rest, sort_order) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [tmpl.user_id, tmpl.program_id, tmpl.name + ' (Copy)', tmpl.description, tmpl.is_rest, sortRows[0].next_sort]
    );

    // Copy exercises
    const { rows: exercises } = await client.query(
      'SELECT name, set_type, set_number, planned_reps, suggested_weight, sort_order FROM template_exercises WHERE template_id = $1 ORDER BY sort_order, set_number',
      [templateId]
    );
    for (const ex of exercises) {
      await client.query(
        'INSERT INTO template_exercises (template_id, name, set_type, set_number, planned_reps, suggested_weight, sort_order) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [newTmpl.id, ex.name, ex.set_type, ex.set_number, ex.planned_reps, ex.suggested_weight, ex.sort_order]
      );
    }
    await client.query('COMMIT');
    res.redirect('/trainer/workouts');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error(err);
    res.redirect('/trainer/workouts');
  } finally {
    client.release();
  }
});

// ─── Trainer Client Management API ───

// Helper: check if trainer has Pro+ plan (required for creating/assigning programs)
function requireProPlan(session) {
  return session.plan === 'Pro' || session.plan === 'Elite';
}

// List trainer's assigned clients
router.get('/api/clients', trainerAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT u.id, u.email, u.phone, u.first_name, u.last_name, u.username, u.plan, u.created_at,
              tc.created_at as assigned_at
       FROM trainer_clients tc
       JOIN users u ON tc.client_id = u.id
       WHERE tc.trainer_id = $1
       ORDER BY u.first_name, u.last_name`,
      [req.trainer.userId]
    );
    res.json({ clients: rows.map(u => ({
      id: u.id, email: u.email, phone: u.phone, firstName: u.first_name, lastName: u.last_name,
      username: u.username, plan: u.plan, createdAt: u.created_at, assignedAt: u.assigned_at,
    })) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Search users to add as clients
router.get('/api/clients/search', trainerAuth, async (req, res) => {
  try {
    const q = (req.query.q || '').trim().toLowerCase();
    if (!q || q.length < 2) return res.json({ users: [] });
    const { rows } = await pool.query(
      `SELECT id, email, phone, first_name, last_name, username FROM users
       WHERE role = 'client' AND (
         LOWER(email) LIKE $1 OR LOWER(username) LIKE $1
         OR LOWER(first_name || ' ' || last_name) LIKE $1
       )
       AND id NOT IN (SELECT client_id FROM trainer_clients WHERE trainer_id = $2)
       LIMIT 20`,
      [`%${q}%`, req.trainer.userId]
    );
    res.json({ users: rows.map(u => ({
      id: u.id, email: u.email, phone: u.phone, firstName: u.first_name, lastName: u.last_name, username: u.username,
    })) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Assign a client to this trainer
router.post('/api/clients', trainerAuth, express.json(), validateBody(assignClientBody), async (req, res) => {
  try {
    const { clientId } = req.body;
    if (!clientId) return res.status(400).json({ error: 'clientId required' });

    // Verify client exists and is not already a trainer
    const { rows: userRows } = await pool.query("SELECT id, role FROM users WHERE id = $1", [clientId]);
    if (userRows.length === 0) return res.status(404).json({ error: 'User not found' });
    if (userRows[0].role === 'trainer') return res.status(400).json({ error: 'Cannot assign a trainer as a client' });

    await pool.query(
      'INSERT INTO trainer_clients (trainer_id, client_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [req.trainer.userId, clientId]
    );
    res.status(201).json({ message: 'Client assigned' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Remove a client from this trainer
router.delete('/api/clients/:clientId', trainerAuth, async (req, res) => {
  try {
    const clientId = urlId(req.params.clientId);
    if (clientId) await removeTrainerClient(req.trainer.userId, clientId);
    res.json({ message: 'Client removed' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// View a client's workout history (all trainers can do this)
router.get('/api/clients/:clientId/history', trainerAuth, async (req, res) => {
  try {
    const clientId = urlId(req.params.clientId);
    if (!clientId || !(await isTrainersClient(req.trainer.userId, clientId))) return res.status(403).json({ error: 'Not your client' });
    const sessions = await listClientSessions(clientId);
    res.json({ sessions });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// View a client's specific session details
router.get('/api/clients/:clientId/sessions/:sessionId', trainerAuth, async (req, res) => {
  try {
    const clientId = urlId(req.params.clientId);
    const sessionId = urlId(req.params.sessionId);
    if (!clientId || !(await isTrainersClient(req.trainer.userId, clientId))) return res.status(403).json({ error: 'Not your client' });

    const { rows: session } = await pool.query(
      `SELECT s.*, t.name as template_name FROM sessions s
       LEFT JOIN templates t ON s.template_id = t.id
       WHERE s.id = $1 AND s.user_id = $2`,
      [sessionId, clientId]
    );
    if (session.length === 0) return res.status(404).json({ error: 'Session not found' });

    const { rows: entries } = await pool.query(
      'SELECT * FROM session_entries WHERE session_id = $1 ORDER BY exercise_name, set_number',
      [sessionId]
    );

    res.json({ session: session[0], entries });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Create a program and assign it to a client (Pro+ only). Used by the
// /trainer/clients/:clientId/create-program page. Body (schemas/staff.js
// clientProgramBody) follows the trainer workout template's fields
// (docs/trainer-workout-template.md):
//   { name, description?, programType?, startWeekday? (0–6 | null),
//     workouts: [{ name, description?, isRest?, exercises?: [
//       { name, isSectionHeader: true, sectionNotes? }
//     | { name, exerciseId?, supersetLabel?, programNotes?, repRange?, setType?, technique?,
//         sets: [{ setType?, setNumber?, plannedReps?, suggestedWeight?, repRange?,
//                  targetText?, restSeconds?, setTimerSeconds?, setLabel? }] }
//     ] }] }
// workouts are the program's days in order (rest days = isRest); a partial
// last week is filled with rest days, since programs are whole weeks.
router.post('/api/clients/:clientId/programs', trainerAuth, express.json(), validateBody(clientProgramBody), async (req, res) => {
  try {
    if (!requireProPlan(req.trainer)) {
      return res.status(403).json({ error: 'Pro or Elite plan required to create programs for clients' });
    }

    const clientId = urlId(req.params.clientId);
    if (!clientId || !(await isTrainersClient(req.trainer.userId, clientId))) return res.status(403).json({ error: 'Not your client' });

    const { name, description, workouts, programType, startWeekday } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Program name required' });

    const days = Array.isArray(workouts) ? workouts.filter(Boolean) : [];
    if (days.length > MAX_PROGRAM_WEEKS * 7) return res.status(400).json({ error: `Programs can be at most ${MAX_PROGRAM_WEEKS} weeks` });
    while (days.length % 7) days.push({ name: REST_TEMPLATE_NAME, isRest: true });

    // Library ids that really exist; anything else is kept as a custom name.
    const askedIds = [...new Set(days.flatMap((w) => (w.exercises || []).map((ex) => ex?.exerciseId).filter(Boolean)))];
    const knownIds = new Set();
    if (askedIds.length) {
      const { rows } = await pool.query('SELECT id FROM exercises WHERE id = ANY($1::int[])', [askedIds]);
      rows.forEach((r) => knownIds.add(r.id));
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const details = Number.isInteger(startWeekday) && startWeekday >= 0 && startWeekday <= 6 ? { startWeekday } : null;
      const { rows: [program] } = await client.query(
        'INSERT INTO programs (user_id, name, description, program_type, program_details) VALUES ($1, $2, $3, $4, $5) RETURNING id, name',
        [clientId, name.trim(), description?.trim() || '', programTypeKey(programType), details ? JSON.stringify(details) : null]
      );

      for (let wi = 0; wi < days.length; wi++) {
        const w = days[wi];
        const isRest = !!w.isRest;
        const { rows: [tmpl] } = await client.query(
          'INSERT INTO templates (user_id, program_id, name, description, is_rest, sort_order) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
          [clientId, program.id, (isRest ? (w.name || REST_TEMPLATE_NAME) : (w.name || `Workout ${wi + 1}`)).trim(), w.description?.trim() || '', isRest, wi]
        );
        if (isRest || !Array.isArray(w.exercises)) continue;

        let sortOrder = 0;
        for (const ex of w.exercises) {
          const exName = ex?.name?.trim();
          if (!exName) continue;
          if (ex.isSectionHeader) {
            await client.query(
              `INSERT INTO template_exercises (template_id, name, set_type, set_number, planned_reps, suggested_weight, sort_order, is_section_header, section_notes)
               VALUES ($1, $2, 'straight', 1, 0, 0, $3, TRUE, $4)`,
              [tmpl.id, exName, sortOrder++, ex.sectionNotes?.trim() || '']
            );
            continue;
          }
          const exerciseId = knownIds.has(ex.exerciseId) ? ex.exerciseId : null;
          const sets = Array.isArray(ex.sets) ? ex.sets.filter(Boolean) : [];
          for (let si = 0; si < sets.length; si++) {
            const s = sets[si];
            await client.query(
              `INSERT INTO template_exercises
                 (template_id, exercise_id, name, set_type, set_number, planned_reps, suggested_weight, sort_order,
                  rep_range, program_notes, superset_label, technique, target_text, rest_seconds, set_timer_seconds, set_label)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
              [
                tmpl.id, exerciseId, exName, setTypeKey(s.setType || ex.setType), si + 1,
                Math.max(0, Math.round(s.plannedReps ?? (s.targetText?.trim() ? 0 : 10))), Math.max(0, s.suggestedWeight ?? 0), sortOrder,
                (s.repRange ?? ex.repRange ?? '').trim(), ex.programNotes?.trim() || '', ex.supersetLabel?.trim() || null,
                techniqueKey(ex.technique), s.targetText?.trim() || null, s.restSeconds || null, s.setTimerSeconds || null, s.setLabel?.trim() || null,
              ]
            );
          }
          sortOrder++;
        }
      }

      await client.query('COMMIT');
      res.status(201).json({ program: { id: program.id, name: program.name }, days: days.length });
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch (_) {}
      if (err.code === '23505') return res.status(409).json({ error: 'This client already has a program with that name' });
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
