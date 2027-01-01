import express, { Router } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import db, { clearDayNamesForTemplate } from '../db.js';
import { Resend } from 'resend';
import { sendDailySummaryEmail } from '../email.js';
import pool from '../dbPool.js';
import config from '../config.js';
import { syncFromWger } from '../syncExercises.js';
import { exerciseCardScript } from '../exerciseCardBuilder.js';
import { rowsToXlsxBuffer } from '../xlsxExport.js';
import { DASHBOARD_CSS, ICONS, PASSWORD_TOGGLE_JS } from '../dashboardCSS.js';
import { evaluateAndMaybeNotify as evaluateStreakReminder } from '../streakReminderScheduler.js';
import { validateBody } from '../validation.js';
import { platformLabel } from '../signupPlatform.js';
import { TRAINER_TYPES, cleanTrainerTypes } from '../trainerTypes.js';
import { REPORT_REASONS } from '../communityItems.js';
import { listReports, countOpenReports, reviewReport, REPORT_ACTIONS } from '../communityModeration.js';
import {
  staffCreateExerciseBody, staffCreateProgramBody, adminResetPasswordBody, exerciseVideoBody,
  exerciseAddBody, exerciseRenameBody, codeErrorUpdateBody,
} from '../schemas/staff.js';

const router = Router();

// Startup guard: if ADMIN_PASS is set but is NOT a bcrypt hash ($2... prefix),
// the login flow silently rejects it forever. Surface the misconfiguration
// loudly so it isn't a "why can't I log in?" mystery later. ADMIN_KEY is a
// separate query-string auth token (intentionally non-bcrypt random hex) and
// is not checked here.
(() => {
  const env = process.env.ADMIN_PASS;
  if (env && !env.startsWith('$2')) {
    console.error(
      '[admin] WARNING: ADMIN_PASS is set but is not a bcrypt hash ' +
      "(must start with '$2'). Plaintext env passwords are rejected. " +
      "Generate a hash with: node -e \"console.log(require('bcryptjs').hashSync('yourPassword', 10))\""
    );
  }
})();

// CSRF defense-in-depth: reject state-changing requests whose Origin/Referer
// doesn't match the host. SameSite=strict on the session cookie is the
// primary defense; this catches edge cases (cookie-less browsers, relaxed
// cross-origin setups) and gives clear logs if someone is probing.
function adminCsrfCheck(req, res, next) {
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
router.use(adminCsrfCheck);

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

// Generate a session token
const activeSessions = new Set();

function adminAuth(req, res, next) {
  // Check cookie first
  const sessionToken = req.cookies?.admin_session;
  if (sessionToken && activeSessions.has(sessionToken)) {
    req.adminKey = process.env.ADMIN_KEY;
    return next();
  }
  // Not authenticated — redirect to login for HTML requests, 401 for API
  if (req.headers.accept?.includes('text/html') || req.query.format === 'html') {
    return res.redirect('/admin/login');
  }
  return res.status(401).json({ error: 'Unauthorized' });
}

// GET /admin/login — Login page
router.get('/login', (req, res) => {
  const error = req.query.error || '';
  res.send(adminLoginPage(error));
});

// POST /admin/login — Handle login
router.post('/login', express.urlencoded({ extended: false }), async (req, res) => {
  const { username, password } = req.body;
  const validUser = process.env.ADMIN_USER || 'admin';

  // Check DB password first, fall back to env var
  const dbHash = await db.getAdminSetting('admin_password_hash');
  let valid = false;
  if (dbHash) {
    valid = username === validUser && bcrypt.compareSync(password, dbHash);
  } else {
    // Env fallback requires a bcrypt hash (not plaintext). To migrate: generate
    // a hash via `bcrypt.hashSync('yourPassword', 10)` and set ADMIN_PASS to the
    // resulting "$2..." string. Plaintext env passwords are rejected.
    const envHash = process.env.ADMIN_PASS || process.env.ADMIN_KEY;
    if (envHash && envHash.startsWith('$2')) {
      valid = username === validUser && bcrypt.compareSync(password, envHash);
    }
  }

  if (valid) {
    const token = crypto.randomBytes(32).toString('hex');
    activeSessions.add(token);
    res.cookie('admin_session', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      // 'strict' blocks the cookie on cross-site requests (primary CSRF
      // defense). Pair this with the Origin check below so a compromised
      // subdomain can't forge requests either.
      sameSite: 'strict',
      maxAge: 24 * 60 * 60 * 1000,
    });
    return res.redirect('/admin');
  }
  return res.redirect('/admin/login?error=Invalid+credentials');
});

// POST /admin/change-password — Change admin password (requires login)
router.post('/change-password', express.urlencoded({ extended: false }), adminAuth, async (req, res) => {
  const { newPassword, confirmPassword } = req.body;
  if (!newPassword || newPassword.length < 6) {
    return res.redirect('/admin?msg=Password+must+be+at+least+6+characters');
  }
  if (newPassword !== confirmPassword) {
    return res.redirect('/admin?msg=Passwords+do+not+match');
  }
  const hash = bcrypt.hashSync(newPassword, 10);
  await db.setAdminSetting('admin_password_hash', hash);
  return res.redirect('/admin?msg=Password+updated+successfully');
});

// GET /admin/forgot-password — Forgot password page
router.get('/forgot-password', (req, res) => {
  const msg = req.query.msg || '';
  res.send(adminLoginPage('', `
    <div style="text-align:center;margin-bottom:16px;">
      <p style="color:rgba(255,255,255,0.5);font-size:13px;">Enter your admin email to receive a password reset link.</p>
    </div>
    ${msg ? '<div class="error" style="background:rgba(34,197,94,0.15);border-color:rgba(34,197,94,0.3);color:#4ade80;">' + msg + '</div>' : ''}
    <form method="POST" action="/admin/forgot-password">
      <div class="field">
        <label for="admin-forgot-email">Admin Email</label>
        <input type="email" id="admin-forgot-email" name="email" placeholder="Enter admin email" required />
      </div>
      <button type="submit" class="btn-login">Send Reset Link</button>
    </form>
    <div style="text-align:center;margin-top:16px;">
      <a href="/admin/login" style="color:rgba(255,255,255,0.4);font-size:13px;text-decoration:none;">Back to Login</a>
    </div>
  `));
});

// POST /admin/forgot-password — Send reset email
router.post('/forgot-password', express.urlencoded({ extended: false }), async (req, res) => {
  const { email } = req.body;
  const adminEmail = process.env.ADMIN_EMAIL;

  // Always show success to prevent email enumeration
  if (email === adminEmail && process.env.RESEND_API_KEY) {
    const token = crypto.randomBytes(32).toString('hex');
    await db.setAdminSetting('admin_reset_token', token);
    await db.setAdminSetting('admin_reset_expires', new Date(Date.now() + 3600000).toISOString());

    const resetUrl = `${config.APP_URL}/admin/reset-password?token=${token}`;
    try {
      const resend = new Resend(process.env.RESEND_API_KEY);
      await resend.emails.send({
        from: config.EMAIL_FROM_ADMIN,
        to: adminEmail,
        subject: 'Admin Dashboard Password Reset',
        html: `
          <div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:32px;">
            <h1 style="color:#111;font-size:24px;">Reset Admin Password</h1>
            <p style="color:#444;font-size:16px;line-height:1.6;">Click the button below to reset your admin dashboard password. This link expires in 1 hour.</p>
            <a href="${resetUrl}" style="display:inline-block;margin-top:20px;padding:14px 28px;background:#111;color:#fff;text-decoration:none;border-radius:8px;font-size:16px;font-weight:600;">Reset Password</a>
            <p style="color:#999;font-size:13px;margin-top:32px;">If you didn't request this, ignore this email.</p>
          </div>
        `,
      });
    } catch (err) {
      console.error('Failed to send admin reset email:', err.message);
    }
  }
  return res.redirect('/admin/forgot-password?msg=If+that+email+is+registered,+a+reset+link+has+been+sent.');
});

// GET /admin/reset-password — Reset password page
router.get('/reset-password', async (req, res) => {
  const { token } = req.query;
  const storedToken = await db.getAdminSetting('admin_reset_token');
  const expires = await db.getAdminSetting('admin_reset_expires');

  if (!token || token !== storedToken || !expires || new Date(expires) < new Date()) {
    return res.redirect('/admin/login?error=Invalid+or+expired+reset+link');
  }

  res.send(adminLoginPage('', `
    <form method="POST" action="/admin/reset-password">
      <input type="hidden" name="token" value="${token}" />
      <div class="field">
        <label for="admin-reset-new-password">New Password</label>
        <input type="password" id="admin-reset-new-password" name="newPassword" placeholder="Enter new password" required minlength="6" />
      </div>
      <div class="field">
        <label for="admin-reset-confirm-password">Confirm Password</label>
        <input type="password" id="admin-reset-confirm-password" name="confirmPassword" placeholder="Confirm new password" required />
      </div>
      <button type="submit" class="btn-login">Reset Password</button>
    </form>
    <div style="text-align:center;margin-top:16px;">
      <a href="/admin/login" style="color:rgba(255,255,255,0.4);font-size:13px;text-decoration:none;">Back to Login</a>
    </div>
  `));
});

// POST /admin/reset-password — Process password reset
router.post('/reset-password', express.urlencoded({ extended: false }), async (req, res) => {
  const { token, newPassword, confirmPassword } = req.body;
  const storedToken = await db.getAdminSetting('admin_reset_token');
  const expires = await db.getAdminSetting('admin_reset_expires');

  if (!token || token !== storedToken || !expires || new Date(expires) < new Date()) {
    return res.redirect('/admin/login?error=Invalid+or+expired+reset+link');
  }
  if (!newPassword || newPassword.length < 6) {
    return res.redirect(`/admin/reset-password?token=${token}&error=Password+must+be+at+least+6+characters`);
  }
  if (newPassword !== confirmPassword) {
    return res.redirect(`/admin/reset-password?token=${token}&error=Passwords+do+not+match`);
  }

  const hash = bcrypt.hashSync(newPassword, 10);
  await db.setAdminSetting('admin_password_hash', hash);
  // Clear reset token
  await db.setAdminSetting('admin_reset_token', '');
  await db.setAdminSetting('admin_reset_expires', '');
  // Clear all sessions so old login is invalidated
  activeSessions.clear();

  return res.redirect('/admin/login?error=Password+reset+successfully.+Please+log+in.');
});

// GET /admin/logout
router.get('/logout', (req, res) => {
  const sessionToken = req.cookies?.admin_session;
  if (sessionToken) activeSessions.delete(sessionToken);
  res.clearCookie('admin_session');
  res.redirect('/admin/login');
});

function adminLoginPage(error, customContent) {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" type="image/jpeg" href="/RepLabLogo4.jpg">
  <link rel="apple-touch-icon" href="/RepLabLogo4.jpg">
  <title>RepLab Admin — Login</title>
  <link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">
  <style>
    ${DASHBOARD_CSS}
    /* Login page overrides */
    body { padding: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; }
    .login-card .logo { font-size: 36px; text-align: center; margin-bottom: 8px; }
    .login-card .glass { padding: 28px; border-radius: 20px; }
  </style>
</head>
<body>
  <div class="login-card">
    <div class="logo">REP<span>LAB</span></div>
    <div class="eyebrow" style="display:block;text-align:center;margin-bottom:24px;">Admin / Dashboard</div>
    <div class="glass">
      ${error ? `<div class="error">${escapeHtml(error)}</div>` : ''}
      ${customContent || `
      <form method="POST" action="/admin/login">
        <div class="field">
          <label for="admin-login-username">Username</label>
          <input type="text" id="admin-login-username" name="username" placeholder="Enter username" required autocomplete="username" />
        </div>
        <div class="field">
          <label for="admin-login-password">Password</label>
          <input type="password" id="admin-login-password" name="password" placeholder="Enter password" required autocomplete="current-password" />
        </div>
        <button type="submit" class="btn-login">Sign In</button>
      </form>
      <div style="text-align:center;margin-top:16px;">
        <a href="/admin/forgot-password" style="color:rgba(255,255,255,0.4);font-size:13px;text-decoration:none;">Forgot password?</a>
      </div>
      `}
    </div>
  </div>
<script>${PASSWORD_TOGGLE_JS}</script>
</body>
</html>`;
}

function adminPage(title, body) {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" type="image/jpeg" href="/RepLabLogo4.jpg">
  <link rel="apple-touch-icon" href="/RepLabLogo4.jpg">
  <title>RepLab Admin — ${title}</title>
  <link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">
  <style>${DASHBOARD_CSS}</style>
</head>
<body>
<nav style="position:fixed;top:0;left:0;right:0;z-index:100;display:flex;align-items:center;justify-content:space-between;padding:12px 32px;background:linear-gradient(135deg,rgba(20,0,0,0.92),rgba(30,5,5,0.92),rgba(20,0,0,0.92));backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);border-bottom:1px solid rgba(239,68,68,0.2);box-shadow:0 2px 20px rgba(239,68,68,0.08),inset 0 -1px 0 rgba(239,68,68,0.1);">
  <a href="/admin" style="text-decoration:none;"><div class="logo" style="margin:0;color:#fff;">REP<span style="color:#ef4444;">LAB</span></div></a>
  <div style="flex:1;max-width:360px;margin:0 24px;position:relative;">
    <svg style="position:absolute;left:12px;top:50%;transform:translateY(-50%);pointer-events:none;" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.35)" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3" stroke-linecap="round"/></svg>
    <input id="admin-search" type="text" placeholder="Search dashboard..." aria-label="Search dashboard" style="width:100%;padding:8px 12px 8px 36px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:13px;font-family:inherit;outline:none;transition:border-color 0.2s;" onfocus="this.style.borderColor='rgba(239,68,68,0.6)';this.style.boxShadow='0 0 0 2px rgba(239,68,68,0.15)'" onblur="this.style.borderColor='rgba(255,255,255,0.1)';this.style.boxShadow='none'" />
  </div>
  <div style="display:flex;align-items:center;gap:8px;">
    <a href="/admin" style="color:rgba(255,255,255,0.5);font-size:12px;font-weight:600;text-decoration:none;padding:8px 14px;border-radius:8px;transition:all 0.2s;" onmouseover="this.style.color='#fff';this.style.background='rgba(255,255,255,0.08)'" onmouseout="this.style.color='rgba(255,255,255,0.5)';this.style.background='none'">Home</a>
    <div style="position:relative;">
      <button onclick="var d=document.getElementById('settings-dropdown');d.style.display=d.style.display==='block'?'none':'block'" style="color:rgba(255,255,255,0.5);font-size:12px;font-weight:600;background:none;border:none;cursor:pointer;padding:8px 14px;border-radius:8px;font-family:inherit;transition:all 0.2s;display:flex;align-items:center;gap:4px;" onmouseover="this.style.color='#fff';this.style.background='rgba(255,255,255,0.08)'" onmouseout="this.style.color='rgba(255,255,255,0.5)';this.style.background='none'">
        Settings
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
      </button>
      <div id="settings-dropdown" style="display:none;position:absolute;right:0;top:100%;margin-top:4px;background:rgba(20,20,20,0.95);backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);border:1px solid rgba(255,255,255,0.12);border-radius:10px;padding:4px;min-width:180px;box-shadow:0 8px 32px rgba(0,0,0,0.4);">
        <button onclick="document.getElementById('settings-dropdown').style.display='none';document.getElementById('pw-modal').style.display='flex'" style="width:100%;text-align:left;padding:10px 14px;border:none;background:none;color:rgba(255,255,255,0.7);font-size:12px;font-weight:600;cursor:pointer;border-radius:8px;font-family:inherit;" onmouseover="this.style.background='rgba(255,255,255,0.08)';this.style.color='#fff'" onmouseout="this.style.background='none';this.style.color='rgba(255,255,255,0.7)'">Change Password</button>
        <button onclick="document.getElementById('settings-dropdown').style.display='none';window.location.href='/admin/forgot-password'" style="width:100%;text-align:left;padding:10px 14px;border:none;background:none;color:rgba(255,255,255,0.7);font-size:12px;font-weight:600;cursor:pointer;border-radius:8px;font-family:inherit;" onmouseover="this.style.background='rgba(255,255,255,0.08)';this.style.color='#fff'" onmouseout="this.style.background='none';this.style.color='rgba(255,255,255,0.7)'">Reset Password</button>
      </div>
    </div>
    <a href="/admin/logout" style="color:rgba(255,255,255,0.5);font-size:12px;font-weight:600;text-decoration:none;padding:8px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.12);transition:all 0.2s;" onmouseover="this.style.color='#fff';this.style.background='rgba(255,255,255,0.08)';this.style.borderColor='rgba(255,255,255,0.25)'" onmouseout="this.style.color='rgba(255,255,255,0.5)';this.style.background='none';this.style.borderColor='rgba(255,255,255,0.12)'">Logout</a>
  </div>
</nav>
<script>document.addEventListener('click',function(e){var d=document.getElementById('settings-dropdown');if(d&&d.style.display==='block'&&!e.target.closest('[onclick*="settings-dropdown"]')&&!d.contains(e.target))d.style.display='none';});</script>
<script>
(function(){
  var input = document.getElementById('admin-search');
  if (!input) return;
  input.addEventListener('input', function() {
    var q = this.value.toLowerCase().trim();
    // Filter cards in card-grid
    var cards = document.querySelectorAll('.card-grid .card');
    cards.forEach(function(card) {
      var title = (card.querySelector('.card-title') || {}).textContent || '';
      var desc = (card.querySelector('.card-desc') || {}).textContent || '';
      var match = !q || title.toLowerCase().includes(q) || desc.toLowerCase().includes(q);
      card.style.display = match ? '' : 'none';
    });
    // Filter table rows if present
    var rows = document.querySelectorAll('table tbody tr');
    rows.forEach(function(row) {
      var text = row.textContent.toLowerCase();
      row.style.display = (!q || text.includes(q)) ? '' : 'none';
    });
    // Filter sidebar links
    var links = document.querySelectorAll('.sidebar a:not(.sidebar-toggle button)');
    links.forEach(function(link) {
      var text = link.textContent.toLowerCase();
      link.style.display = (!q || text.includes(q)) ? '' : 'none';
    });
  });
})();
</script>
<div style="height:56px;"></div>
<!-- Sidebar -->
<div class="sidebar" id="admin-sidebar">
  <div class="sidebar-toggle">
    <button id="sidebar-toggle-btn" onclick="toggleSidebar()" title="Toggle sidebar">
      <svg id="sidebar-toggle-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="transition:transform 0.2s;"><path stroke-linecap="round" stroke-linejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5"/></svg>
    </button>
  </div>
  <div class="sidebar-section" onclick="toggleSection('overview')">
    <span>Overview</span>
    <svg class="chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
  </div>
  <div class="sidebar-links" id="section-overview">
    <a href="/admin"${title === 'Dashboard' ? ' class="active"' : ''}>Dashboard</a>
    <a href="/admin/projects"${title === 'Ongoing Projects' ? ' class="active"' : ''}>Ongoing Projects</a>
    <a href="/admin/users?format=html"${title === 'Users' ? ' class="active"' : ''}>User Sign Ups</a>
    <a href="/admin/analytics"${title === 'Analytics' ? ' class="active"' : ''}>Session Analytics</a>
    <a href="/admin/builds"${title === 'Builds' ? ' class="active"' : ''}>Pending Builds</a>
    <a href="/admin/ai-usage"${title === 'AI Usage' ? ' class="active"' : ''}>AI Usage</a>
  </div>
  <div class="sidebar-section" onclick="toggleSection('users')">
    <span>Users</span>
    <svg class="chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
  </div>
  <div class="sidebar-links" id="section-users">
    <a href="/admin/trainers"${title === 'Trainer Central' ? ' class="active"' : ''}>Trainer Central</a>
    <a href="/admin/correspondence"${title === 'User Correspondence' ? ' class="active"' : ''}>Correspondence</a>
    <a href="/admin/feedback"${title === 'Feedback' ? ' class="active"' : ''}>Feedback</a>
    <a href="/admin/community-reports"${title === 'Community Reports' ? ' class="active"' : ''}>Community Reports</a>
    <a href="/admin/retention"${title === 'Retention' ? ' class="active"' : ''}>Retention</a>
    <a href="/admin/active"${title === 'Active Users' ? ' class="active"' : ''}>Active Users</a>
    <a href="/admin/referrals"${title === 'Referrals' ? ' class="active"' : ''}>Referrals</a>
    <a href="/admin/devices"${title === 'Devices' ? ' class="active"' : ''}>Devices</a>
    <a href="/admin/installs"${title === 'App Installs' ? ' class="active"' : ''}>App Installs</a>
  </div>
  <div class="sidebar-section" onclick="toggleSection('content')">
    <span>Content</span>
    <svg class="chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
  </div>
  <div class="sidebar-links" id="section-content">
    <a href="/admin/workouts"${title === 'Workouts' ? ' class="active"' : ''}>Workout Library</a>
    <a href="/admin/announcements"${title === 'Announcements' ? ' class="active"' : ''}>Announcements</a>
    <a href="/admin/flags"${title === 'Feature Flags' ? ' class="active"' : ''}>Feature Flags</a>
    <a href="/admin/custom-exercises"${title === 'Custom Exercises' ? ' class="active"' : ''}>Custom Exercises</a>
    <a href="/admin/exercise-library"${title === 'Exercise Library' ? ' class="active"' : ''}>Exercise Library</a>
  </div>
  <div class="sidebar-section" onclick="toggleSection('system')">
    <span>System</span>
    <svg class="chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
  </div>
  <div class="sidebar-links" id="section-system">
    <a href="/admin/health"${title === 'Health' ? ' class="active"' : ''}>Health Check</a>
    <a href="/admin/code-errors"${title === 'Coding Errors' ? ' class="active"' : ''}>Coding Errors</a>
    <a href="/admin/errors"${title === 'Errors' ? ' class="active"' : ''}>Error Log</a>
    <a href="/admin/monthly-costs"${title === 'Monthly Costs' ? ' class="active"' : ''}>Monthly Costs</a>
    <a href="/admin/revenue"${title === 'Revenue' ? ' class="active"' : ''}>Revenue</a>
    <a href="/admin/subscriptions"${title === 'Subscriptions' ? ' class="active"' : ''}>Subscriptions</a>
    <a href="/admin/workout-manager"${title === 'Workout Manager' || title === 'Create a Workout' || title === 'View Current Workouts' ? ' class="active"' : ''}>Workout Manager</a>
    <a href="/admin/trainer-logins"${title === 'Trainer Login History' ? ' class="active"' : ''}>Trainer Logins</a>
    <a href="/admin/user-logins"${title === 'User Login History' ? ' class="active"' : ''}>User Logins</a>
    <a href="/admin/page-visits"${title === 'Page Visits' ? ' class="active"' : ''}>Page Visits</a>
    <a href="/admin/backup"${title === 'Database Backup' ? ' class="active"' : ''}>Database Backup</a>
    <a href="/admin/audit"${title === 'Audit Reports' ? ' class="active"' : ''}>Audit Reports</a>
    <a href="/admin/url-conversion"${title === 'URL Conversion' ? ' class="active"' : ''}>URL Conversion</a>
  </div>
</div>
<script>
function toggleSidebar() {
  const sb = document.getElementById('admin-sidebar');
  const main = document.querySelector('.main-with-sidebar');
  const icon = document.getElementById('sidebar-toggle-icon');
  const collapsed = sb.classList.toggle('collapsed');
  main.classList.toggle('expanded', collapsed);
  icon.style.transform = collapsed ? 'rotate(180deg)' : '';
  try { localStorage.setItem('admin_sidebar', collapsed ? 'collapsed' : 'open'); } catch {}
}
function toggleSection(name) {
  const links = document.getElementById('section-' + name);
  const section = links.previousElementSibling;
  links.classList.toggle('hidden');
  section.classList.toggle('collapsed-section');
  try {
    const state = JSON.parse(localStorage.getItem('admin_sections') || '{}');
    state[name] = links.classList.contains('hidden');
    localStorage.setItem('admin_sections', JSON.stringify(state));
  } catch {}
}
// Restore state
try {
  if (localStorage.getItem('admin_sidebar') === 'collapsed') {
    document.getElementById('admin-sidebar').classList.add('collapsed');
    document.querySelector('.main-with-sidebar').classList.add('expanded');
    var ic = document.getElementById('sidebar-toggle-icon');
    if (ic) ic.style.transform = 'rotate(180deg)';
  }
  const sections = JSON.parse(localStorage.getItem('admin_sections') || '{}');
  for (const [name, hidden] of Object.entries(sections)) {
    if (hidden) {
      const el = document.getElementById('section-' + name);
      if (el) { el.classList.add('hidden'); el.previousElementSibling.classList.add('collapsed-section'); }
    }
  }
} catch {}
</script>
<div class="main-with-sidebar">
<div class="container">
<!-- Change Password Modal -->
<div id="pw-modal" style="display:none;position:fixed;inset:0;z-index:9999;align-items:center;justify-content:center;background:rgba(0,0,0,0.6);" onclick="if(event.target===this)this.style.display='none'">
  <div class="glass" style="padding:28px;max-width:400px;width:90%;border-radius:16px;">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;">
      <h3 style="font-size:16px;font-weight:700;color:#fff;">Change Password</h3>
      <button onclick="document.getElementById('pw-modal').style.display='none'" style="background:none;border:none;color:rgba(255,255,255,0.4);cursor:pointer;padding:4px;">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
      </button>
    </div>
    <form method="POST" action="/admin/change-password">
      <div style="margin-bottom:12px;">
        <label for="admin-change-pw-new" style="display:block;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);margin-bottom:4px;font-weight:600;">New Password</label>
        <input type="password" id="admin-change-pw-new" name="newPassword" placeholder="Min 6 characters" required minlength="6"
          style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;box-sizing:border-box;" />
      </div>
      <div style="margin-bottom:16px;">
        <label for="admin-change-pw-confirm" style="display:block;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);margin-bottom:4px;font-weight:600;">Confirm Password</label>
        <input type="password" id="admin-change-pw-confirm" name="confirmPassword" placeholder="Confirm password" required
          style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;box-sizing:border-box;" />
      </div>
      <button type="submit" class="btn" style="margin:0;width:100%;padding:12px;font-size:14px;">Update Password</button>
    </form>
  </div>
</div>
<div class="eyebrow" style="display:block;margin-bottom:14px;">Admin / ${title}</div>
${body}
</div>
</div>
<script>${PASSWORD_TOGGLE_JS}</script>
</body>
</html>`;
}

// Escape HTML entities to prevent XSS in admin dashboard output
function esc(str) {
  if (!str) return '';
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function helpBlock(text) {
  const id = 'help-' + Math.random().toString(36).slice(2, 8);
  return `<div style="margin-top:32px;padding:20px 24px;border-top:1px solid rgba(255,255,255,0.06);cursor:pointer;" onclick="document.getElementById('${id}').style.display='flex'">
    <p style="font-size:11px;color:rgba(255,255,255,0.25);line-height:1.8;">${text}</p>
    <p style="font-size:10px;color:rgba(255,255,255,0.15);margin-top:8px;text-align:center;">Click to expand</p>
  </div>
  <div id="${id}" style="display:none;position:fixed;inset:0;z-index:9998;background:#fff;overflow-y:auto;padding:0;" onclick="if(event.target===this||event.target.id==='${id}-close')this.style.display='none'">
    <div style="max-width:700px;margin:0 auto;padding:48px 32px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:32px;">
        <div>
          <h1 style="font-size:24px;font-weight:800;color:#111;margin:0;">Page Guide</h1>
          <p style="font-size:13px;color:#888;margin-top:4px;">How this page works</p>
        </div>
        <button id="${id}-close" onclick="document.getElementById('${id}').style.display='none'" style="background:#f5f5f5;border:none;width:36px;height:36px;border-radius:10px;cursor:pointer;display:flex;align-items:center;justify-content:center;">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#333" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
        </button>
      </div>
      <p style="font-size:15px;color:#333;line-height:2;">${text}</p>
    </div>
  </div>`;
}

// GET /admin — Admin Dashboard Home
router.get('/', adminAuth, async (req, res) => {
  const key = req.adminKey;

  let totalUsers = 0, activeUsers7d = 0;
  try {
    const users = await db.getAllUsers();
    totalUsers = users.length;
    const active = await db.getActiveUsers();
    activeUsers7d = active.last7d;
  } catch {}

  // DB storage usage. Render free Postgres = 1 GB; override with
  // DB_SIZE_LIMIT_GB if you upgrade the plan so the gauge stays accurate.
  let dbPctStr = '—', dbPctValue = 0, dbUsedStr = '—', dbLimitStr = '1 GB', dbColor = 'rgba(255,255,255,0.7)';
  let dbBarPct = 0, dbBarColor = 'linear-gradient(90deg,#16a34a,#4ade80)', dbHasData = false;
  try {
    const limitBytes = (Number(process.env.DB_SIZE_LIMIT_GB) || 1) * 1024 * 1024 * 1024;
    const { rows } = await pool.query('SELECT pg_database_size(current_database())::bigint AS bytes');
    const used = Number(rows[0].bytes);
    dbPctValue = (used / limitBytes) * 100;
    dbPctStr = dbPctValue.toFixed(1) + '%';
    dbUsedStr = used > 1024 * 1024 ? (used / 1024 / 1024).toFixed(1) + ' MB' : (used / 1024).toFixed(0) + ' KB';
    dbLimitStr = (limitBytes / 1024 / 1024 / 1024).toFixed(0) + ' GB';
    dbColor = dbPctValue > 90 ? '#f87171' : dbPctValue > 70 ? '#fbbf24' : '#4ade80';
    dbBarColor = dbPctValue > 90 ? 'linear-gradient(90deg,#dc2626,#f87171)' : dbPctValue > 70 ? 'linear-gradient(90deg,#d97706,#fbbf24)' : 'linear-gradient(90deg,#16a34a,#4ade80)';
    dbBarPct = Math.min(dbPctValue, 100);
    dbHasData = true;
  } catch {}

  // DB connections. Render free Postgres caps at 97; bump DB_CONN_LIMIT
  // env var if you upgrade. Spike here = connection leak = downtime.
  let dbConnStr = '—', dbConnSubStr = '', dbConnColor = 'rgba(255,255,255,0.7)';
  try {
    const connLimit = Number(process.env.DB_CONN_LIMIT) || 97;
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()");
    const used = rows[0].n;
    const pct = (used / connLimit) * 100;
    dbConnStr = String(used);
    dbConnSubStr = `of ${connLimit}`;
    dbConnColor = pct > 90 ? '#f87171' : pct > 70 ? '#fbbf24' : '#4ade80';
  } catch {}

  // Errors in last 24h (rolling in-memory log; resets on deploy).
  let errors24hStr = '—', errorsColor = '#4ade80';
  try {
    const { errorLog } = await import('../index.js');
    const cutoff = Date.now() - 86400000;
    const n = (errorLog || []).filter(e => e.timestamp && new Date(e.timestamp).getTime() >= cutoff).length;
    errors24hStr = String(n);
    errorsColor = n > 10 ? '#f87171' : n > 0 ? '#fbbf24' : '#4ade80';
  } catch {}

  // Server uptime — proxy for "did we crash recently."
  const uptime = process.uptime();
  const upH = Math.floor(uptime / 3600);
  const upM = Math.floor((uptime % 3600) / 60);
  const uptimeStr = upH >= 24 ? `${Math.floor(upH / 24)}d ${upH % 24}h` : upH > 0 ? `${upH}h ${upM}m` : `${upM}m`;
  const uptimeColor = uptime < 300 ? '#fbbf24' : 'rgba(255,255,255,0.9)'; // yellow if just restarted

  // Heap memory.
  const mem = process.memoryUsage();
  const heapStr = (mem.heapUsed / 1024 / 1024).toFixed(0) + ' MB';
  const heapPct = mem.heapTotal > 0 ? (mem.heapUsed / mem.heapTotal) * 100 : 0;
  const heapColor = heapPct > 85 ? '#f87171' : heapPct > 70 ? '#fbbf24' : 'rgba(255,255,255,0.9)';

  // AI spend month-to-date (Claude/AI usage table).
  let aiMtdStr = '—';
  try {
    const { rows } = await pool.query(`
      SELECT COALESCE(SUM(cost_cents), 0)::int AS cents
      FROM ai_usage
      WHERE created_at >= date_trunc('month', NOW())
    `);
    aiMtdStr = '$' + (Number(rows[0].cents) / 100).toFixed(2);
  } catch {}

  // Last deploy SHA. Render injects RENDER_GIT_COMMIT; falls back to "—" locally.
  const deploySha = (process.env.RENDER_GIT_COMMIT || '').slice(0, 7) || '—';
  const deployAgo = uptimeStr; // process restarted on deploy, so uptime ≈ time since deploy

  // Read version from client
  let appVersion = '—';
  try {
    const fs = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');
    const __dir = path.dirname(fileURLToPath(import.meta.url));
    const versionPath = path.join(__dir, '..', '..', 'client', 'src', 'version.js');
    const content = fs.readFileSync(versionPath, 'utf-8');
    const match = content.match(/APP_VERSION\s*=\s*['"](.+?)['"]/);
    if (match) appVersion = match[1];
  } catch {}

  // Get app size (client dist folder)
  let appSize = '—';
  try {
    const fs = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');
    const __dir = path.dirname(fileURLToPath(import.meta.url));
    const distPath = path.join(__dir, '..', '..', 'client', 'dist');
    function dirSize(dirPath) {
      let size = 0;
      for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const full = path.join(dirPath, entry.name);
        if (entry.isDirectory()) size += dirSize(full);
        else size += fs.statSync(full).size;
      }
      return size;
    }
    const bytes = dirSize(distPath);
    if (bytes > 1024 * 1024) appSize = (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    else appSize = (bytes / 1024).toFixed(0) + ' KB';
  } catch {}

  res.send(adminPage('Dashboard', `
  <div class="header" style="display:flex;justify-content:space-between;align-items:flex-start;">
    <div>
      <h1>Admin Dashboard</h1>
      <p>RepLab administration panel</p>
    </div>
    <div style="text-align:right;">
      <div style="font-size:14px;font-weight:700;color:#fff;">v${appVersion}</div>
      <div style="font-size:11px;color:#6b7280;margin-top:2px;">App size: ${appSize}</div>
    </div>
  </div>
  <style>
    .stats-grid-3x3 {
      display: grid !important;
      grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
      gap: 16px;
      margin: 8px 0 28px 0;
    }
    .stats-grid-3x3 .stat { min-width: 0; }
    @media (max-width: 768px) {
      .stats-grid-3x3 { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
    }
    @media (max-width: 480px) {
      .stats-grid-3x3 { grid-template-columns: 1fr !important; }
    }
  </style>
  <div class="stats stats-grid-3x3">
    <!-- Row 1 — Users -->
    <a href="/admin/users?format=html" class="stat glass" style="text-decoration:none;display:block;">
      <div class="value">${totalUsers}</div>
      <div class="label">Total Users</div>
    </a>
    <div class="stat glass">
      <div class="value">${activeUsers7d}</div>
      <div class="label">Active (7 Days)</div>
    </div>
    <a href="/admin/health" class="stat glass" style="text-decoration:none;display:block;">
      <div class="value" style="color:${dbColor};-webkit-text-fill-color:${dbColor};">${dbPctStr}</div>
      <div class="label">DB Storage <span style="opacity:0.55;font-weight:500;">(${dbUsedStr} / ${dbLimitStr})</span></div>
      ${dbHasData ? `
      <div style="height:6px;border-radius:3px;background:rgba(255,255,255,0.06);overflow:hidden;border:1px solid rgba(255,255,255,0.06);margin-top:10px;">
        <div style="height:100%;width:${dbBarPct.toFixed(2)}%;background:${dbBarColor};border-radius:3px;transition:width 0.3s;"></div>
      </div>
      ` : ''}
    </a>

    <!-- Row 2 — Operational health -->
    <a href="/admin/health" class="stat glass" style="text-decoration:none;display:block;">
      <div class="value" style="color:${dbConnColor};-webkit-text-fill-color:${dbConnColor};">${dbConnStr}</div>
      <div class="label">DB Connections <span style="opacity:0.55;font-weight:500;">${dbConnSubStr}</span></div>
    </a>
    <a href="/admin/errors" class="stat glass" style="text-decoration:none;display:block;">
      <div class="value" style="color:${errorsColor};-webkit-text-fill-color:${errorsColor};">${errors24hStr}</div>
      <div class="label">Errors (24h) <span style="opacity:0.55;font-weight:500;">in-memory</span></div>
    </a>
    <div class="stat glass">
      <div class="value" style="color:${uptimeColor};-webkit-text-fill-color:${uptimeColor};font-size:32px;">${uptimeStr}</div>
      <div class="label">Server Uptime</div>
    </div>

    <!-- Row 3 — Resources & cost -->
    <div class="stat glass">
      <div class="value" style="color:${heapColor};-webkit-text-fill-color:${heapColor};font-size:32px;">${heapStr}</div>
      <div class="label">Heap Used <span style="opacity:0.55;font-weight:500;">(${heapPct.toFixed(0)}%)</span></div>
    </div>
    <a href="/admin/ai-usage" class="stat glass" style="text-decoration:none;display:block;">
      <div class="value" style="font-size:32px;">${aiMtdStr}</div>
      <div class="label">AI Spend <span style="opacity:0.55;font-weight:500;">month-to-date</span></div>
    </a>
    <div class="stat glass">
      <div class="value" style="font-size:24px;font-family:ui-monospace,Menlo,monospace;">${deploySha}</div>
      <div class="label">Last Deploy <span style="opacity:0.55;font-weight:500;">${deployAgo} ago</span></div>
    </div>
  </div>
  <div class="card-grid">
    <a class="card glass" href="/admin/projects" style="border-color:rgba(255,255,255,0.55);box-shadow:0 0 22px rgba(255,255,255,0.28), 0 0 2px rgba(255,255,255,0.6);">
      <div class="card-icon">${ICONS.flag}</div>
      <div class="card-title">Ongoing Projects</div>
      <div class="card-desc">Features in the works: AI Trainer, Trainer Central, programs, Challenges and more.</div>
    </a>
    <a class="card glass" href="/admin/users?format=html">
      <div class="card-icon">${ICONS.users}</div>
      <div class="card-title">User Sign Ups</div>
      <div class="card-desc">View all registered users, contact info, referral sources, and export data.</div>
    </a>
    <a class="card glass" href="/admin/daily-summary" style="border-color:rgba(34,197,94,0.25);">
      <div class="card-icon">${ICONS.clipboardList}</div>
      <div class="card-title">Daily Summary</div>
      <div class="card-desc">Today's stats, signups, workouts, active users, and day-over-day comparisons.</div>
    </a>
    <a class="card glass" href="/admin/trainers" style="border-color:rgba(168,85,247,0.25);">
      <div class="card-icon">${ICONS.identification}</div>
      <div class="card-title">Trainer Central</div>
      <div class="card-desc">Manage trainers, review applications, and view trainer details.</div>
    </a>
    <a class="card glass" href="/admin/analytics">
      <div class="card-icon">${ICONS.chartBar}</div>
      <div class="card-title">Session Analytics</div>
      <div class="card-desc">Workout completions, most active users, and recent activity across all users.</div>
    </a>
    <a class="card glass" href="/admin/builds" style="border-color:rgba(239,68,68,0.25);">
      <div class="card-icon">${ICONS.wrench}</div>
      <div class="card-title">Pending Builds</div>
      <div class="card-desc">Track progress on features, integrations, and requirements needed for launch.</div>
    </a>
    <a class="card glass" href="/admin/ai-usage">
      <div class="card-icon">${ICONS.cpuChip}</div>
      <div class="card-title">AI Usage</div>
      <div class="card-desc">Track Claude API usage, costs, and request history.</div>
    </a>
    <a class="card glass" href="/admin/feedback">
      <div class="card-icon">${ICONS.chat}</div>
      <div class="card-title">Feedback</div>
      <div class="card-desc">View bug reports and improvement ideas submitted by users.</div>
    </a>
    <a class="card glass" href="/admin/community-reports">
      <div class="card-icon">${ICONS.chat}</div>
      <div class="card-title">Community Reports</div>
      <div class="card-desc">Review activity users reported in the RepLab Community.</div>
    </a>
    <a class="card glass" href="/admin/pro-waiting-list">
      <div class="card-icon">${ICONS.clipboard}</div>
      <div class="card-title">RepLab Pro Waiting List</div>
      <div class="card-desc">Pre-launch interest list. Shows whether each entry is an existing member.</div>
    </a>
    <a class="card glass" href="/admin/retention">
      <div class="card-icon">${ICONS.trendingUp}</div>
      <div class="card-title">Retention Dashboard</div>
      <div class="card-desc">Day 1, 7, and 30 retention rates across your user base.</div>
    </a>
    <a class="card glass" href="/admin/active">
      <div class="card-icon">${ICONS.pulse}</div>
      <div class="card-title">Active Users</div>
      <div class="card-desc">Users who logged a session in the last 24 hours, 7 days, and 30 days.</div>
    </a>
    <a class="card glass" href="/admin/referrals">
      <div class="card-icon">${ICONS.link}</div>
      <div class="card-title">Referral Breakdown</div>
      <div class="card-desc">See where your users are coming from by referral source.</div>
    </a>
    <a class="card glass" href="/admin/devices">
      <div class="card-icon">${ICONS.phone}</div>
      <div class="card-title">Device Breakdown</div>
      <div class="card-desc">Signup platform (iOS app / Android app / website) and device distribution across your user base.</div>
    </a>
    <a class="card glass" href="/admin/installs" style="border-color:rgba(59,130,246,0.25);">
      <div class="card-icon">${ICONS.download}</div>
      <div class="card-title">App Installs</div>
      <div class="card-desc">Native iOS/Android installs, daily trend, and install-to-account conversion.</div>
    </a>
    <a class="card glass" href="/admin/workouts">
      <div class="card-icon">${ICONS.barbell}</div>
      <div class="card-title">Workout Library</div>
      <div class="card-desc">Browse all programs and templates in the workout library.</div>
    </a>
    <a class="card glass" href="/admin/announcements">
      <div class="card-icon">${ICONS.megaphone}</div>
      <div class="card-title">Announcements</div>
      <div class="card-desc">Create and manage announcements shown to users in the app.</div>
    </a>
    <a class="card glass" href="/admin/flags">
      <div class="card-icon">${ICONS.flag}</div>
      <div class="card-title">Feature Flags</div>
      <div class="card-desc">Toggle features on and off without deploying code.</div>
    </a>
    <a class="card glass" href="/admin/health">
      <div class="card-icon">${ICONS.heartbeat}</div>
      <div class="card-title">Health Check</div>
      <div class="card-desc">Server status, database connection, memory usage, and uptime.</div>
    </a>
    <a class="card glass" href="/admin/code-errors">
      <div class="card-icon">${ICONS.wrench}</div>
      <div class="card-title">Coding Errors</div>
      <div class="card-desc">Bugs in RepLab's own code, server and app, grouped with counts — for routine audits.</div>
    </a>
    <a class="card glass" href="/admin/errors">
      <div class="card-icon">${ICONS.alert}</div>
      <div class="card-title">Error Log</div>
      <div class="card-desc">View the last 50 server errors captured in memory.</div>
    </a>
    <a class="card glass" href="/admin/correspondence">
      <div class="card-icon">${ICONS.envelope}</div>
      <div class="card-title">User Correspondence</div>
      <div class="card-desc">Edit welcome emails, notification templates, and text message content.</div>
    </a>
    <a class="card glass" href="/admin/custom-exercises">
      <div class="card-icon">${ICONS.sparkles}</div>
      <div class="card-title">Custom Exercises</div>
      <div class="card-desc">User-created exercises to review and add to the official library.</div>
    </a>
    <a class="card glass" href="/admin/exercise-library" style="border-color:rgba(168,85,247,0.25);">
      <div class="card-icon">${ICONS.film}</div>
      <div class="card-title">Exercise Library</div>
      <div class="card-desc">View all exercises and their video mappings.</div>
    </a>
    <a class="card glass" href="/admin/monthly-costs" style="border-color:rgba(59,130,246,0.25);">
      <div class="card-icon">${ICONS.receipt}</div>
      <div class="card-title">Monthly Costs</div>
      <div class="card-desc">Full breakdown of hosting, App Store, and infrastructure costs.</div>
    </a>
    <a class="card glass" href="/admin/revenue">
      <div class="card-icon">${ICONS.currency}</div>
      <div class="card-title">Revenue Dashboard</div>
      <div class="card-desc">Track revenue when paid plans are launched.</div>
    </a>
    <a class="card glass" href="/admin/subscriptions">
      <div class="card-icon">${ICONS.creditCard}</div>
      <div class="card-title">Subscription Manager</div>
      <div class="card-desc">Manage user subscriptions when paid plans are launched.</div>
    </a>
    <a class="card glass" href="/admin/workout-manager" style="border-color:rgba(239,68,68,0.25);">
      <div class="card-icon">${ICONS.cog}</div>
      <div class="card-title">Workout Manager</div>
      <div class="card-desc">Create and manage workouts in the browse library. Workouts show up for all users.</div>
    </a>
    <a class="card glass" href="/admin/trainer-logins">
      <div class="card-icon">${ICONS.lock}</div>
      <div class="card-title">Trainer Login History</div>
      <div class="card-desc">View login activity on the trainer dashboard.</div>
    </a>
    <a class="card glass" href="/admin/user-logins">
      <div class="card-icon">${ICONS.user}</div>
      <div class="card-title">User Login History</div>
      <div class="card-desc">View user login activity with date range filtering.</div>
    </a>
    <a class="card glass" href="/admin/page-visits">
      <div class="card-icon">${ICONS.eye}</div>
      <div class="card-title">Page Visits</div>
      <div class="card-desc">Track which pages users visit and when.</div>
    </a>
    <a class="card glass" href="/admin/backup" style="border-color:rgba(34,197,94,0.25);">
      <div class="card-icon">${ICONS.database}</div>
      <div class="card-title">Database Backup</div>
      <div class="card-desc">Export all user data as a JSON backup file.</div>
    </a>
    <a class="card glass" href="/admin/audit" style="border-color:rgba(251,191,36,0.25);">
      <div class="card-icon">${ICONS.magnifier}</div>
      <div class="card-title">Audit Reports</div>
      <div class="card-desc">UX audit findings, bugs, and fix priorities.</div>
    </a>
    <a class="card glass" href="/admin/url-conversion" style="border-color:rgba(239,68,68,0.25);">
      <div class="card-icon">${ICONS.arrowPath}</div>
      <div class="card-title">URL Conversion</div>
      <div class="card-desc">Migration checklist: will-fit.shop &rarr; replab-fitness.com.</div>
    </a>
  </div>

  ${req.query.msg ? `<div class="glass" style="margin-top:24px;padding:14px 20px;border-left:3px solid #22c55e;"><p style="color:#4ade80;font-size:13px;">${req.query.msg}</p></div>` : ''}
  `));
});

// GET /admin/users?key=YOUR_ADMIN_KEY
// Returns all real users (excludes demo accounts)
router.get('/users', adminAuth, async (req, res) => {
  try {
    const users = await db.getAllUsers();
    const key = req.adminKey;

    // If ?format=html, return a styled HTML page
    if (req.query.format === 'html') {
      // Dynamic columns from user object keys (skip id and passwordHash)
      const skipKeys = new Set(['id', 'passwordHash']);
      const rawKeys = users.length > 0
        ? Object.keys(users[0]).filter((k) => !skipKeys.has(k))
        : [];
      // Move username to first position, email to second, role after username
      const allKeys = rawKeys.filter(k => k !== 'username' && k !== 'email' && k !== 'role');
      if (rawKeys.includes('email')) allKeys.unshift('email');
      if (rawKeys.includes('username')) allKeys.unshift('username');
      // Insert role right after username (index 1)
      if (rawKeys.includes('role')) {
        const insertIdx = allKeys.indexOf('username') + 1;
        allKeys.splice(insertIdx, 0, 'role');
      }

      // Pretty labels: camelCase → Title Case
      const label = (k) => k.replace(/([A-Z])/g, ' $1').replace(/^./, (s) => s.toUpperCase());

      const headerCells = `<th class="sticky-col sticky-col-0" style="cursor:pointer;user-select:none;" onclick="sortTable(0)" title="Sort by #"># <span style="opacity:0.3;font-size:9px;">⇅</span></th>` + allKeys.map((k, i) => {
        const stickyClass = i <= 1 ? ` class="sticky-col sticky-col-${i + 1}"` : '';
        return `<th${stickyClass} style="cursor:pointer;user-select:none;" onclick="sortTable(${i + 1})" title="Sort by ${label(k)}">${label(k)} <span style="opacity:0.3;font-size:9px;">⇅</span></th>`;
      }).join('') + `<th style="text-align:center;">Actions</th>`;

      const rows = users.map((u, i) => {
        const cells = allKeys.map((k, ci) => {
          const stickyClass = ci <= 1 ? ` class="sticky-col sticky-col-${ci + 1}"` : '';
          const val = u[k];
          if (val == null) return `<td${stickyClass}>—</td>`;
          if (k === 'createdAt' || k.endsWith('At')) return `<td${stickyClass}>${new Date(val).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' })} <span style="color:#888;">${new Date(val).toLocaleTimeString('en-US', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' })} UTC</span></td>`;
          return `<td${stickyClass}>${esc(val)}</td>`;
        }).join('');
        const deleteBtn = `<td style="text-align:center;white-space:nowrap;">
          <button onclick="resetPassword(${u.id}, '${esc((u.email || u.phone || 'User #' + u.id)).replace(/'/g, "\\'")}')" class="reset-btn" title="Reset password">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z"/></svg>
          </button>
          <button onclick="deleteUser(${u.id}, '${(u.email || u.phone || 'User #' + u.id).replace(/'/g, "\\'")}')" class="delete-btn" title="Delete user">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
          </button>
        </td>`;
        return `<tr><td class="sticky-col sticky-col-0">${i + 1}</td>${cells}${deleteBtn}</tr>`;
      }).join('');

      return res.send(adminPage('User Sign Ups', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / User Sign Ups</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>User Sign Ups</h2>
    <p>Generated ${new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
  </div>
  <a class="btn" onclick="window.print()" href="javascript:void(0)">Print / Save as PDF</a>
  <a class="btn-ghost" onclick="exportExcel()" href="javascript:void(0)">Export to Excel</a>
  <a class="btn-ghost" onclick="toggleFullscreen()" href="javascript:void(0)" id="fs-btn">Fullscreen Table</a>
  <script>
    let sortCol = -1;
    let sortAsc = true;
    function sortTable(colIdx) {
      const table = document.querySelector('table');
      const tbody = table.querySelector('tbody');
      const rows = Array.from(tbody.querySelectorAll('tr'));

      if (sortCol === colIdx) {
        sortAsc = !sortAsc;
      } else {
        sortCol = colIdx;
        sortAsc = true;
      }

      rows.sort((a, b) => {
        const aCell = a.cells[colIdx];
        const bCell = b.cells[colIdx];
        if (!aCell || !bCell) return 0;
        let aVal = aCell.textContent.trim();
        let bVal = bCell.textContent.trim();

        // Numbers only: a date or an email with digits in it is not a number
        const isNum = (v) => /^-?[0-9][0-9,]*([.][0-9]+)?( days?)?$/.test(v);
        if (isNum(aVal) && isNum(bVal)) {
          const diff = parseFloat(aVal.replace(/,/g, '')) - parseFloat(bVal.replace(/,/g, ''));
          return sortAsc ? diff : -diff;
        }

        // Try date sort
        const aDate = new Date(aVal);
        const bDate = new Date(bVal);
        if (!isNaN(aDate) && !isNaN(bDate) && aVal.length > 5) {
          return sortAsc ? aDate - bDate : bDate - aDate;
        }

        // Treat dashes as empty (sort to end)
        if (aVal === '—') aVal = '';
        if (bVal === '—') bVal = '';

        // String sort
        return sortAsc ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
      });

      // Each user keeps their # so the list can be sorted back by it
      rows.forEach((row) => tbody.appendChild(row));

      // Update header arrows
      table.querySelectorAll('th span').forEach((s, i) => {
        if (i === colIdx) {
          s.textContent = sortAsc ? '▲' : '▼';
          s.style.opacity = '1';
        } else {
          s.textContent = '⇅';
          s.style.opacity = '0.3';
        }
      });
    }

    function exportExcel() {
      const table = document.querySelector('table');
      let csv = '';
      for (const row of table.rows) {
        const cells = [];
        for (const cell of row.cells) {
          let val = cell.textContent.replace(/"/g, '""');
          cells.push('"' + val + '"');
        }
        csv += cells.join(',') + '\\n';
      }
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'replab_users_' + new Date().toISOString().slice(0,10) + '.csv';
      link.click();
    }
    function deleteUser(id, name) {
      // Create modal overlay
      const overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;';
      const modal = document.createElement('div');
      modal.style.cssText = 'background:#fff;border-radius:16px;padding:28px;max-width:400px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,0.2);';
      modal.innerHTML = '<h3 style="font-size:18px;font-weight:800;margin-bottom:6px;">Delete User</h3>'
        + '<p style="font-size:14px;color:#555;margin-bottom:16px;">This will permanently delete <strong>' + name + '</strong> and all their data. This cannot be undone.</p>'
        + '<p style="font-size:13px;color:#888;margin-bottom:8px;">Type <strong style="color:#ef4444;">delete</strong> to confirm:</p>'
        + '<input id="delete-confirm-input" type="text" placeholder="Type delete" aria-label="Type the word delete to confirm" style="width:100%;padding:10px 14px;border:2px solid #ddd;border-radius:8px;font-size:15px;outline:none;margin-bottom:16px;box-sizing:border-box;" />'
        + '<div style="display:flex;gap:10px;">'
        + '<button id="delete-cancel-btn" style="flex:1;padding:10px;border-radius:8px;border:1px solid #ddd;background:#fff;font-size:14px;font-weight:600;cursor:pointer;">Cancel</button>'
        + '<button id="delete-confirm-btn" style="flex:1;padding:10px;border-radius:8px;border:none;background:#ddd;color:#888;font-size:14px;font-weight:600;cursor:not-allowed;" disabled>Delete</button>'
        + '</div>';
      overlay.appendChild(modal);
      document.body.appendChild(overlay);

      const input = document.getElementById('delete-confirm-input');
      const confirmBtn = document.getElementById('delete-confirm-btn');
      const cancelBtn = document.getElementById('delete-cancel-btn');

      input.focus();
      input.addEventListener('input', () => {
        if (input.value.toLowerCase().trim() === 'delete') {
          confirmBtn.disabled = false;
          confirmBtn.style.cssText = 'flex:1;padding:10px;border-radius:8px;border:none;background:#ef4444;color:#fff;font-size:14px;font-weight:600;cursor:pointer;';
        } else {
          confirmBtn.disabled = true;
          confirmBtn.style.cssText = 'flex:1;padding:10px;border-radius:8px;border:none;background:#ddd;color:#888;font-size:14px;font-weight:600;cursor:not-allowed;';
        }
      });

      cancelBtn.addEventListener('click', () => document.body.removeChild(overlay));
      overlay.addEventListener('click', (e) => { if (e.target === overlay) document.body.removeChild(overlay); });

      confirmBtn.addEventListener('click', async () => {
        confirmBtn.textContent = 'Deleting...';
        confirmBtn.disabled = true;
        try {
          const res = await fetch('/admin/users/' + id + '?key=${key}', { method: 'DELETE' });
          const data = await res.json();
          if (res.ok) {
            document.body.removeChild(overlay);
            location.reload();
          } else {
            alert('Failed: ' + (data.error || 'Unknown error'));
            document.body.removeChild(overlay);
          }
        } catch (err) {
          alert('Failed: ' + err.message);
          document.body.removeChild(overlay);
        }
      });
    }
    function resetPassword(id, name) {
      const overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;';
      const modal = document.createElement('div');
      modal.style.cssText = 'background:#fff;border-radius:16px;padding:28px;max-width:400px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,0.2);';
      modal.innerHTML = '<h3 style="font-size:18px;font-weight:800;margin-bottom:6px;color:#000;">Reset Password</h3>'
        + '<p style="font-size:14px;color:#555;margin-bottom:16px;">Set a new password for <strong>' + name + '</strong></p>'
        + '<input id="reset-pw-input" type="text" placeholder="New password" aria-label="New password" style="width:100%;padding:10px 14px;border:2px solid #ddd;border-radius:8px;font-size:15px;outline:none;margin-bottom:8px;box-sizing:border-box;color:#000;" />'
        + '<p id="reset-pw-error" style="font-size:12px;color:#ef4444;margin-bottom:12px;min-height:16px;"></p>'
        + '<div style="display:flex;gap:10px;">'
        + '<button id="reset-cancel-btn" style="flex:1;padding:10px;border-radius:8px;border:1px solid #ddd;background:#fff;font-size:14px;font-weight:600;cursor:pointer;color:#000;">Cancel</button>'
        + '<button id="reset-confirm-btn" style="flex:1;padding:10px;border-radius:8px;border:none;background:#3b82f6;color:#fff;font-size:14px;font-weight:600;cursor:pointer;">Reset Password</button>'
        + '</div>';
      overlay.appendChild(modal);
      document.body.appendChild(overlay);

      const input = document.getElementById('reset-pw-input');
      const confirmBtn = document.getElementById('reset-confirm-btn');
      const cancelBtn = document.getElementById('reset-cancel-btn');
      const errorEl = document.getElementById('reset-pw-error');
      input.focus();

      cancelBtn.addEventListener('click', () => document.body.removeChild(overlay));
      overlay.addEventListener('click', (e) => { if (e.target === overlay) document.body.removeChild(overlay); });

      confirmBtn.addEventListener('click', async () => {
        const pw = input.value;
        if (pw.length < 8) { errorEl.textContent = 'Must be at least 8 characters'; return; }
        if (!/[A-Z]/.test(pw)) { errorEl.textContent = 'Must contain an uppercase letter'; return; }
        if (!/[0-9]/.test(pw)) { errorEl.textContent = 'Must contain a number'; return; }
        if (/\\s/.test(pw)) { errorEl.textContent = 'Must not contain spaces'; return; }
        errorEl.textContent = '';
        confirmBtn.textContent = 'Resetting...';
        confirmBtn.disabled = true;
        try {
          const res = await fetch('/admin/users/' + id + '/reset-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: pw })
          });
          const data = await res.json();
          if (res.ok) {
            document.body.removeChild(overlay);
            const banner = document.createElement('div');
            banner.style.cssText = 'position:fixed;top:20px;left:50%;transform:translateX(-50%);background:#22c55e;color:#fff;padding:12px 24px;border-radius:10px;font-weight:600;font-size:14px;z-index:10000;box-shadow:0 4px 12px rgba(0,0,0,0.2);';
            banner.textContent = 'Password reset for ' + name;
            document.body.appendChild(banner);
            setTimeout(() => banner.remove(), 3000);
          } else {
            errorEl.textContent = data.error || 'Failed to reset password';
            confirmBtn.textContent = 'Reset Password';
            confirmBtn.disabled = false;
          }
        } catch (err) {
          errorEl.textContent = 'Failed: ' + err.message;
          confirmBtn.textContent = 'Reset Password';
          confirmBtn.disabled = false;
        }
      });
    }
  </script>
  <style>
    .delete-btn, .reset-btn { background: none; border: none; cursor: pointer; color: #999; padding: 4px 8px; border-radius: 6px; transition: all 0.15s; }
    .delete-btn:hover { color: #ef4444; background: rgba(239,68,68,0.1); }
    .reset-btn:hover { color: #60a5fa; background: rgba(96,165,250,0.1); }
    .table-fullscreen {
      position: fixed !important; inset: 0 !important; z-index: 9998 !important;
      border-radius: 0 !important; max-height: 100vh !important;
      background: #000 !important; margin: 0 !important;
    }
    .table-fullscreen table { min-width: auto !important; }
    .table-fullscreen th { position: sticky; top: 0; z-index: 1; background: rgba(30,30,30,0.98) !important; }
    .fs-close {
      position: fixed; top: 12px; right: 12px; z-index: 9999;
      background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.2);
      color: #fff; border-radius: 10px; padding: 8px 16px; font-size: 13px;
      font-weight: 600; cursor: pointer; font-family: inherit; display: none;
    }
    .fs-close:hover { background: rgba(255,255,255,0.2); }
    @media print { .delete-btn, #fs-btn, .fs-close { display: none !important; } }
    /* Users page: use the full screen width instead of the shared 1200px container */
    .container { max-width: none; }
    /* Table scrolls inside its own box so the header row stays visible */
    #users-table-wrap { max-height: calc(100vh - 140px); overflow: auto; }
    #users-table-wrap th { background: #1f1f1f; }
    /* Horizontal scrollbar copy above the table */
    #users-top-scroll { overflow-x: auto; overflow-y: hidden; height: 14px; margin-bottom: 6px; }
    #users-top-scroll > div { height: 1px; }
    .table-fullscreen#users-table-wrap { max-height: 100vh !important; }
    @media print { #users-top-scroll { display: none !important; } #users-table-wrap { max-height: none; overflow: visible; } }
  </style>
  <button class="fs-close" id="fs-close-btn" onclick="toggleFullscreen()">Exit Fullscreen</button>
  <script>
    function toggleFullscreen() {
      const wrap = document.querySelector('.table-wrap');
      const closeBtn = document.getElementById('fs-close-btn');
      const fsBtn = document.getElementById('fs-btn');
      if (wrap.classList.contains('table-fullscreen')) {
        wrap.classList.remove('table-fullscreen');
        closeBtn.style.display = 'none';
        fsBtn.textContent = 'Fullscreen Table';
        document.body.style.overflow = '';
      } else {
        wrap.classList.add('table-fullscreen');
        closeBtn.style.display = 'block';
        fsBtn.textContent = 'Exit Fullscreen';
        document.body.style.overflow = 'hidden';
      }
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const wrap = document.querySelector('.table-wrap');
        if (wrap && wrap.classList.contains('table-fullscreen')) toggleFullscreen();
      }
    });
  </script>
  <div class="stats" style="margin-top:8px;">
    <div class="stat glass" style="min-width:180px;">
      <div class="value">${users.length}</div>
      <div class="label">Total Users</div>
      <div style="margin-top:12px;border-top:1px solid rgba(255,255,255,0.08);padding-top:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <span style="font-size:11px;color:rgba(255,255,255,0.4);">Free</span>
          <span style="font-size:14px;font-weight:700;color:#4ade80;">${users.filter(u => (u.plan || 'Free') === 'Free').length}</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <span style="font-size:11px;color:rgba(255,255,255,0.4);">Pro</span>
          <span style="font-size:14px;font-weight:700;color:#60a5fa;">${users.filter(u => u.plan === 'Pro').length}</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="font-size:11px;color:rgba(255,255,255,0.4);">Elite</span>
          <span style="font-size:14px;font-weight:700;color:#c084fc;">${users.filter(u => u.plan === 'Elite').length}</span>
        </div>
      </div>
    </div>
    <div class="stat glass" style="min-width:180px;">
      <div class="label">Signup Platform</div>
      <div style="margin-top:12px;border-top:1px solid rgba(255,255,255,0.08);padding-top:10px;">
        ${['iOS app', 'Android app', 'Website', 'Unknown'].map((l, i, all) => `<div style="display:flex;justify-content:space-between;align-items:center;${i < all.length - 1 ? 'margin-bottom:6px;' : ''}">
          <span style="font-size:11px;color:rgba(255,255,255,0.4);">${l}</span>
          <span style="font-size:14px;font-weight:700;color:#fff;">${users.filter(u => u.signupPlatform === l).length}</span>
        </div>`).join('')}
      </div>
    </div>
    <div class="stat glass">
      <div class="value" style="-webkit-text-fill-color:#4ade80;">$0.00</div>
      <div class="label">Revenue Today</div>
    </div>
    <div class="stat glass">
      <div class="value" style="-webkit-text-fill-color:#4ade80;">$0.00</div>
      <div class="label">Revenue This Month</div>
    </div>
    <div class="stat glass">
      <div class="value" style="-webkit-text-fill-color:#4ade80;">$0.00</div>
      <div class="label">Revenue YTD</div>
    </div>
  </div>
  <div id="users-top-scroll"><div></div></div>
  <div id="users-table-wrap" class="glass table-wrap" style="border-radius:16px;">
  <table style="min-width:800px;">
    <thead>
      <tr>${headerCells}</tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>
  </div>
  <script>
    (function () {
      const top = document.getElementById('users-top-scroll');
      const wrap = document.getElementById('users-table-wrap');
      if (!top || !wrap) return;
      const inner = top.firstElementChild;
      function size() {
        inner.style.width = wrap.scrollWidth + 'px';
        top.style.display = wrap.scrollWidth > wrap.clientWidth ? '' : 'none';
      }
      top.addEventListener('scroll', () => { if (wrap.scrollLeft !== top.scrollLeft) wrap.scrollLeft = top.scrollLeft; });
      wrap.addEventListener('scroll', () => { if (top.scrollLeft !== wrap.scrollLeft) top.scrollLeft = wrap.scrollLeft; });
      window.addEventListener('resize', size);
      size();
    })();
  </script>
  ${helpBlock('This page shows every registered user on RepLab, excluding demo accounts. Each row displays the information the user provided during signup, including their name, email or phone, username, zip code, gender, referral source, referral code, UTM marketing parameters (captured from ad links), their signup device and browser, the city and state of their zip code, and the exact date and time they created their account. You can delete a user by clicking the X icon in the Actions column — this permanently removes their account and all associated data including programs, workouts, sessions, and personal records. Use the Print button to save a PDF snapshot, Export to Excel to download a CSV file, or Fullscreen Table to expand the table for easier viewing on smaller screens. The table scrolls horizontally on mobile devices. All timestamps are shown in Central Time (CT).')}`));
    }

    res.json({ count: users.length, users });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /admin/users/:id?key=YOUR_ADMIN_KEY — Delete a user
router.delete('/users/:id', adminAuth, async (req, res) => {
  try {
    const userId = Number(req.params.id);
    if (!userId) return res.status(400).json({ error: 'Invalid user ID' });

    const user = await db.findUserById(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    await db.deleteUser(userId);
    res.json({ message: 'User deleted' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /admin/users/:id/reset-password — Admin resets a user's password
router.post('/users/:id/reset-password', adminAuth, express.json(), validateBody(adminResetPasswordBody), async (req, res) => {
  try {
    const userId = Number(req.params.id);
    if (!userId) return res.status(400).json({ error: 'Invalid user ID' });

    const { password } = req.body;
    if (!password) return res.status(400).json({ error: 'Password is required' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    if (!/[A-Z]/.test(password)) return res.status(400).json({ error: 'Password must contain an uppercase letter' });
    if (!/[0-9]/.test(password)) return res.status(400).json({ error: 'Password must contain a number' });
    if (/\s/.test(password)) return res.status(400).json({ error: 'Password must not contain spaces' });

    const user = await db.findUserById(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const hash = bcrypt.hashSync(password, 10);
    await db.updatePassword(userId, hash);
    res.json({ message: 'Password reset successfully' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /admin/analytics?key=YOUR_ADMIN_KEY — Session Analytics
router.get('/analytics', adminAuth, async (req, res) => {
  try {
    const sessions = await db.getSessionAnalytics();
    const key = req.adminKey;

    const now = new Date();
    const weekAgo = new Date(now); weekAgo.setDate(weekAgo.getDate() - 7);
    const monthAgo = new Date(now); monthAgo.setMonth(monthAgo.getMonth() - 1);

    const completed = sessions.filter((s) => s.completed);
    const completedThisWeek = completed.filter((s) => new Date(s.createdAt) >= weekAgo);
    const completedThisMonth = completed.filter((s) => new Date(s.createdAt) >= monthAgo);
    const uniqueUsers = new Set(completed.map((s) => s.userId));

    // Most active users — count completed sessions per user
    const userCounts = {};
    for (const s of completed) {
      const name = [s.firstName, s.lastName].filter(Boolean).join(' ') || s.email || s.username || `User #${s.userId}`;
      if (!userCounts[s.userId]) userCounts[s.userId] = { name, email: s.email, count: 0, lastWorkout: s.createdAt };
      userCounts[s.userId].count++;
      if (new Date(s.createdAt) > new Date(userCounts[s.userId].lastWorkout)) {
        userCounts[s.userId].lastWorkout = s.createdAt;
      }
    }
    const topUsers = Object.values(userCounts).sort((a, b) => b.count - a.count).slice(0, 20);

    const topUserRows = topUsers.map((u, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${esc(u.name)}</td>
        <td>${u.email ? esc(u.email) : '—'}</td>
        <td>${u.count}</td>
        <td>${new Date(u.lastWorkout).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</td>
      </tr>`).join('');

    // Most popular workouts
    const workoutCounts = {};
    for (const s of completed) {
      const name = s.templateName || 'Unknown';
      workoutCounts[name] = (workoutCounts[name] || 0) + 1;
    }
    const topWorkouts = Object.entries(workoutCounts).sort((a, b) => b[1] - a[1]).slice(0, 10);
    const topWorkoutRows = topWorkouts.map(([name, count], i) => `
      <tr><td>${i + 1}</td><td>${esc(name)}</td><td>${count}</td></tr>`).join('');

    // Recent activity (last 20 sessions)
    const recentRows = sessions.slice(0, 20).map((s) => {
      const name = [s.firstName, s.lastName].filter(Boolean).join(' ') || s.email || s.username || `User #${s.userId}`;
      return `
      <tr>
        <td>${esc(name)}</td>
        <td>${s.templateName ? esc(s.templateName) : '—'}</td>
        <td>${s.completed ? '<span style="color: #22c55e; font-weight: 600;">Completed</span>' : '<span style="color: #888;">In Progress</span>'}</td>
        <td>${new Date(s.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</td>
      </tr>`;
    }).join('');

    res.send(adminPage('Session Analytics', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Session Analytics</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Session Analytics</h2>
    <p>Generated ${new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
  </div>
  <div class="stats" style="margin-top:8px;">
    <div class="stat glass">
      <div class="value">${completed.length}</div>
      <div class="label">Total Workouts</div>
    </div>
    <div class="stat glass">
      <div class="value">${uniqueUsers.size}</div>
      <div class="label">Active Users</div>
    </div>
    <div class="stat glass">
      <div class="value">${completedThisWeek.length}</div>
      <div class="label">This Week</div>
    </div>
    <div class="stat glass">
      <div class="value">${completedThisMonth.length}</div>
      <div class="label">This Month</div>
    </div>
  </div>

  <h3 style="font-size: 16px; font-weight: 700; margin-bottom: 12px; color: rgba(255,255,255,0.7);">Most Active Users</h3>
  <div class="glass table-wrap" style="border-radius:16px;overflow:hidden;margin-bottom:32px;">
  <table>
    <thead>
      <tr><th>#</th><th>Name</th><th>Email</th><th>Workouts</th><th>Last Workout</th></tr>
    </thead>
    <tbody>${topUserRows || '<tr><td colspan="5" style="text-align:center; color:rgba(255,255,255,0.3);">No completed workouts yet</td></tr>'}</tbody>
  </table>
  </div>

  <h3 style="font-size: 16px; font-weight: 700; margin-bottom: 12px; color: rgba(255,255,255,0.7);">Most Popular Workouts</h3>
  <div class="glass table-wrap" style="border-radius:16px;overflow:hidden;margin-bottom:32px;">
  <table>
    <thead>
      <tr><th>#</th><th>Workout</th><th>Times Completed</th></tr>
    </thead>
    <tbody>${topWorkoutRows || '<tr><td colspan="3" style="text-align:center; color:rgba(255,255,255,0.3);">No completed workouts yet</td></tr>'}</tbody>
  </table>
  </div>

  <h3 style="font-size: 16px; font-weight: 700; margin-bottom: 12px; color: rgba(255,255,255,0.7);">Recent Activity</h3>
  <div class="glass table-wrap" style="border-radius:16px;">
  <table>
    <thead>
      <tr><th>User</th><th>Workout</th><th>Status</th><th>Date</th></tr>
    </thead>
    <tbody>${recentRows || '<tr><td colspan="4" style="text-align:center; color:rgba(255,255,255,0.3);">No sessions yet</td></tr>'}</tbody>
  </table>
  </div>
  ${helpBlock('Session Analytics gives you a high-level view of how your users are engaging with RepLab. Total Workouts counts every completed workout session across all users. Active Users shows unique users who have completed at least one workout. This Week and This Month filter those counts to recent time periods so you can spot trends. The Most Active Users table ranks users by how many workouts they have completed, helping you identify your power users. Most Popular Workouts shows which workout templates are being used most frequently, which can inform which types of programs to create more of. Recent Activity is a live feed of the last 20 workout sessions logged, showing who worked out, what they did, whether they completed it, and when. Demo accounts are excluded from all calculations.')}
    `));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// 1. Feedback Viewer
// ============================================================
router.get('/feedback', adminAuth, async (req, res) => {
  try {
    const feedback = await db.getAllFeedback();
    const rows = feedback.map((f, i) => {
      const name = [f.first_name, f.last_name].filter(Boolean).join(' ') || f.email || 'Unknown';
      const date = new Date(f.created_at).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
      const time = new Date(f.created_at).toLocaleTimeString('en-US', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
      const typeBadge = f.type === 'Bug Report'
        ? '<span style="background:rgba(239,68,68,0.15);color:#f87171;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;">Bug</span>'
        : '<span style="background:rgba(59,130,246,0.15);color:#60a5fa;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;">Idea</span>';
      return `<tr>
        <td>${i + 1}</td>
        <td>${esc(name)}</td>
        <td>${typeBadge}</td>
        <td style="max-width:400px;word-wrap:break-word;">${esc(f.message)}</td>
        <td>${date} <span style="color:#888;">${time} UTC</span></td>
      </tr>`;
    }).join('');

    res.send(adminPage('Feedback', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Feedback</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Feedback</h2>
    <p>Generated ${new Date().toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
  </div>
  <div class="stats">
    <div class="stat glass">
      <div class="value">${feedback.length}</div>
      <div class="label">Total Submissions</div>
    </div>
    <div class="stat glass">
      <div class="value">${feedback.filter(f => f.type === 'Bug Report').length}</div>
      <div class="label">Bug Reports</div>
    </div>
    <div class="stat glass">
      <div class="value">${feedback.filter(f => f.type !== 'Bug Report').length}</div>
      <div class="label">Ideas</div>
    </div>
  </div>
  <div class="glass table-wrap" style="border-radius:16px;">
  <table>
    <thead><tr><th>#</th><th>User</th><th>Type</th><th>Message</th><th>Date</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="5" style="text-align:center;color:rgba(255,255,255,0.3);">No feedback yet</td></tr>'}</tbody>
  </table>
  </div>
  ${helpBlock('The Feedback page displays every bug report and improvement idea submitted by users through the Send Feedback form in their Profile tab. Each submission is saved to your database with the user\'s name, the type of feedback (Bug Report or Improvement Idea), their full message, and the date and time it was submitted. Feedback is not visible to other users — only you can see it here. Use this page to prioritize which bugs to fix and which features to build next based on real user input. The stats at the top give you a quick breakdown of total submissions, bug reports, and ideas. This replaced the old FormSubmit integration, so all feedback is now stored internally and never leaves your server.')}`));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// Community reports — what users reported in the RepLab Community, and the
// buttons that act on it (see communityModeration.js for what each one does).
// ============================================================
router.get('/community-reports', adminAuth, async (req, res) => {
  try {
    const status = req.query.status === 'reviewed' ? 'reviewed' : 'open';
    const [reports, openCount] = await Promise.all([listReports(status), countOpenReports()]);
    const button = (r, action, label, color) => `<form method="POST" action="/admin/community-reports/${r.id}/${action}" style="display:inline-block;margin:2px;"><button type="submit" style="padding:6px 12px;border-radius:6px;border:1px solid ${color};background:transparent;color:${color};font-size:12px;font-weight:700;cursor:pointer;font-family:inherit;">${label}</button></form>`;
    const OUTCOME = { removed: 'Activity removed', suspended: 'Person removed', dismissed: 'Left up' };
    const rows = reports.map((r) => `<tr>
        <td>${r.owner_photo ? `<img src="${esc(r.owner_photo)}" alt="" style="width:36px;height:36px;border-radius:50%;object-fit:cover;vertical-align:middle;margin-right:8px;">` : ''}${esc(r.owner_name)}${r.current_name !== r.owner_name ? `<br><span style="color:#888;">now ${esc(r.current_name)}</span>` : ''}</td>
        <td>${esc(r.summary)}</td>
        <td>${esc(REPORT_REASONS[r.reason] || r.reason)}${r.details ? `<br><span style="color:#888;">${esc(r.details)}</span>` : ''}</td>
        <td>${esc(r.reporter_name)}</td>
        <td>${new Date(r.created_at).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
        <td>${r.status === 'open'
          ? button(r, 'remove', 'Remove activity', '#f87171') + button(r, 'suspend', 'Remove person from Community', '#ef4444') + button(r, 'dismiss', 'Leave it up', '#9ca3af')
          : `${OUTCOME[r.status]}${r.status === 'dismissed' ? '' : button(r, 'restore', 'Undo', '#9ca3af')}`}</td>
      </tr>`).join('');
    const tab = (key, label) => `<a href="?status=${key}" style="margin-right:16px;${status === key ? 'color:#ef4444;font-weight:700;' : 'color:#888;'}">${label}</a>`;
    res.send(adminPage('Community Reports', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Community Reports</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Community Reports</h2>
  </div>
  <p style="margin-bottom:16px;">${tab('open', `To review (${openCount})`)}${tab('reviewed', 'Reviewed')}</p>
  <div class="glass table-wrap" style="border-radius:16px;">
  <table>
    <thead><tr><th>Person</th><th>Activity</th><th>Reason</th><th>Reported by</th><th>When (Central)</th><th>Action</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6" style="text-align:center;color:rgba(255,255,255,0.3);">Nothing here</td></tr>'}</tbody>
  </table>
  </div>
  ${helpBlock('Users report activity from the menu on each item in the RepLab Community. A reported item disappears for the person who reported it right away, and stays visible to everyone else until you act on it here. Remove activity takes that one item out of the feed for everyone. Remove person from Community hides everything that person shares and closes the Community to them; the rest of their account is untouched. Leave it up closes the report with no change. Undo, on the Reviewed tab, puts the activity (and the person) back. You get an email for each new report. Apple expects reports to be reviewed within 24 hours.')}`));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/community-reports/:id/:action', adminAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0 || id > 2147483647 || !REPORT_ACTIONS.has(req.params.action)) {
      return res.status(400).json({ error: 'Invalid request' });
    }
    if (!(await reviewReport(id, req.params.action))) return res.status(404).json({ error: 'Report not found' });
    res.redirect('/admin/community-reports');
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// RepLab Pro waiting list — pre-launch interest capture. Joins to users so
// each row shows whether the email belongs to an existing account, what plan
// they're on, and whether they joined while logged in vs. anonymous.
router.get('/pro-waiting-list', adminAuth, async (req, res) => {
  try {
    const { rows: entries } = await pool.query(
      `SELECT w.id,
              w.email,
              w.user_id,
              w.source,
              w.created_at,
              u.first_name,
              u.last_name,
              u.username,
              u.plan,
              u.created_at AS user_created_at
         FROM pro_waiting_list w
         LEFT JOIN users u ON u.id = w.user_id
         ORDER BY w.created_at DESC`
    );

    const memberCount = entries.filter((e) => e.user_id != null).length;
    const proCount = entries.filter((e) => e.plan === 'Pro' || e.plan === 'Elite').length;
    const guestCount = entries.length - memberCount;

    const tableRows = entries.map((e, i) => {
      const date = new Date(e.created_at).toLocaleDateString('en-US', {
        timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric',
      });
      const time = new Date(e.created_at).toLocaleTimeString('en-US', {
        timeZone: 'UTC', hour: 'numeric', minute: '2-digit',
      });

      let memberBadge;
      if (e.user_id == null) {
        memberBadge = '<span style="background:rgba(148,163,184,0.15);color:#94a3b8;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;">No Account</span>';
      } else if (e.plan === 'Pro' || e.plan === 'Elite') {
        memberBadge = `<span style="background:rgba(239,68,68,0.18);color:#fca5a5;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:700;">${esc(e.plan)}</span>`;
      } else {
        memberBadge = `<span style="background:rgba(34,197,94,0.15);color:#86efac;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;">${esc(e.plan || 'Free')}</span>`;
      }

      const sourceBadge = e.source === 'logged_in'
        ? '<span style="background:rgba(59,130,246,0.15);color:#60a5fa;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;">Signed In</span>'
        : '<span style="background:rgba(168,85,247,0.15);color:#c4b5fd;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;">Email Only</span>';

      const name = [e.first_name, e.last_name].filter(Boolean).join(' ')
        || e.username
        || '<span style="color:rgba(255,255,255,0.3);">—</span>';

      return `<tr>
        <td>${i + 1}</td>
        <td>${esc(e.email)}</td>
        <td>${name}</td>
        <td>${memberBadge}</td>
        <td>${sourceBadge}</td>
        <td>${date} <span style="color:#888;">${time} UTC</span></td>
      </tr>`;
    }).join('');

    res.send(adminPage('RepLab Pro Waiting List', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / RepLab Pro Waiting List</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>RepLab Pro Waiting List</h2>
    <p>Generated ${new Date().toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
  </div>
  <div class="stats">
    <div class="stat glass"><div class="value">${entries.length}</div><div class="label">Total on List</div></div>
    <div class="stat glass"><div class="value">${memberCount}</div><div class="label">Existing Accounts</div></div>
    <div class="stat glass"><div class="value">${proCount}</div><div class="label">Already Pro</div></div>
    <div class="stat glass"><div class="value">${guestCount}</div><div class="label">Email Only</div></div>
  </div>
  <div class="glass table-wrap" style="border-radius:16px;">
  <table>
    <thead><tr><th>#</th><th>Email</th><th>Name</th><th>Plan</th><th>Source</th><th>Joined</th></tr></thead>
    <tbody>${tableRows || '<tr><td colspan="6" style="text-align:center;color:rgba(255,255,255,0.3);">No one on the list yet</td></tr>'}</tbody>
  </table>
  </div>
  ${helpBlock('Every email submitted via the public /waiting-list page lands here. The Plan column resolves automatically: if the email matches an existing account we join to users.plan and show Free / Pro / Elite. If the email isn\'t tied to an account it shows "No Account" — those are leads who signed up email-only and have not yet created a RepLab account. Source distinguishes "Signed In" (joined while authenticated) from "Email Only" (anonymous). Re-submitting from the same email is idempotent — it never creates duplicates.')}`));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// 2. Retention Dashboard
// ============================================================
router.get('/retention', adminAuth, async (req, res) => {
  try {
    const stats = await db.getRetentionStats();
    const pct = (val) => stats.totalUsers > 0 ? ((val / stats.totalUsers) * 100).toFixed(1) : '0.0';

    res.send(adminPage('Retention', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Retention Dashboard</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Retention Dashboard</h2>
    <p>Generated ${new Date().toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
  </div>
  <div class="stats">
    <div class="stat glass">
      <div class="value">${stats.totalUsers}</div>
      <div class="label">Total Users</div>
    </div>
    <div class="stat glass">
      <div class="value">${stats.day1}</div>
      <div class="label">Day 1 Retained (${pct(stats.day1)}%)</div>
    </div>
    <div class="stat glass">
      <div class="value">${stats.day7}</div>
      <div class="label">Day 7 Retained (${pct(stats.day7)}%)</div>
    </div>
    <div class="stat glass">
      <div class="value">${stats.day30}</div>
      <div class="label">Day 30 Retained (${pct(stats.day30)}%)</div>
    </div>
  </div>
  <div class="glass" style="padding:24px;">
    <h3 style="font-size:16px;font-weight:700;margin-bottom:12px;color:rgba(255,255,255,0.7);">How Retention is Measured</h3>
    <div style="color:rgba(255,255,255,0.5);font-size:13px;line-height:1.8;">
      <p><strong style="color:#fff;">Day 1:</strong> Users who logged a workout exactly 1 day after signing up.</p>
      <p><strong style="color:#fff;">Day 7:</strong> Users who logged a workout between 6-8 days after signing up.</p>
      <p><strong style="color:#fff;">Day 30:</strong> Users who logged a workout between 29-31 days after signing up.</p>
      <p style="margin-top:12px;">Demo accounts are excluded from all calculations.</p>
    </div>
  </div>
  ${helpBlock('Retention measures how many users come back to the app after signing up. Day 1 Retention counts users who logged at least one workout exactly one day after creating their account — this tells you whether users find value on their first real day. Day 7 Retention counts users who returned between 6-8 days after signup, indicating whether the app has enough stickiness to keep them through the first week. Day 30 Retention measures users who came back around a month later, which is the strongest signal of long-term product-market fit. Industry benchmarks for fitness apps: Day 1 is typically 20-30%, Day 7 is 10-15%, and Day 30 is 5-10%. If your numbers are below these, focus on improving the onboarding experience and adding engagement features like push notifications and streak tracking. Percentages are calculated against total registered users (excluding demo accounts).')}`));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// 3. Referral Breakdown
// ============================================================
router.get('/referrals', adminAuth, async (req, res) => {
  try {
    const data = await db.getReferralBreakdown();
    const total = data.reduce((sum, d) => sum + parseInt(d.count), 0);
    const maxCount = data.length > 0 ? parseInt(data[0].count) : 1;
    const bars = data.map(d => {
      const count = parseInt(d.count);
      const pct = total > 0 ? ((count / total) * 100).toFixed(1) : '0.0';
      const width = ((count / maxCount) * 100).toFixed(0);
      return `<div style="margin-bottom:12px;">
        <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
          <span style="font-size:13px;color:#fff;font-weight:600;">${d.source}</span>
          <span style="font-size:13px;color:rgba(255,255,255,0.5);">${count} (${pct}%)</span>
        </div>
        <div style="background:rgba(255,255,255,0.08);border-radius:6px;height:24px;overflow:hidden;">
          <div style="background:linear-gradient(135deg,#ef4444,#f97316);height:100%;width:${width}%;border-radius:6px;transition:width 0.3s;"></div>
        </div>
      </div>`;
    }).join('');

    res.send(adminPage('Referral Breakdown', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Referral Breakdown</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Referral Breakdown</h2>
    <p>Generated ${new Date().toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
  </div>
  <div class="stats">
    <div class="stat glass">
      <div class="value">${total}</div>
      <div class="label">Total Users</div>
    </div>
    <div class="stat glass">
      <div class="value">${data.length}</div>
      <div class="label">Referral Sources</div>
    </div>
  </div>
  <div class="glass" style="padding:24px;">
    ${bars || '<p style="color:rgba(255,255,255,0.3);text-align:center;">No referral data yet</p>'}
  </div>
  ${helpBlock('Referral Breakdown shows where your users discovered RepLab. This data comes from the "How did you hear about us?" dropdown on the signup form. Each bar represents a referral source with its user count and percentage of total signups. Sources include Facebook/Instagram Ad, YouTube Ad, TikTok, Google Search, Friend/Word of Mouth (which also captures who referred them), and Other (with a custom text field). Users who selected "Friend" will show as "Friend: [name]" if they provided a referral name. Use this data to understand which marketing channels are driving the most signups and allocate your ad spend accordingly. If "Unknown" has a high count, those are users who signed up before the referral field was added or skipped it. UTM parameters from ad links are tracked separately in the User Sign Ups table for more granular campaign-level attribution.')}`));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// 4. Device Breakdown
// ============================================================
router.get('/devices', adminAuth, async (req, res) => {
  try {
    const data = await db.getDeviceBreakdown();
    const platforms = await db.getPlatformBreakdown();
    const platformTotal = platforms.reduce((sum, p) => sum + p.count, 0);
    const platformMax = Math.max(1, ...platforms.map(p => p.count));
    const platformBars = platforms.map(p => {
      const pct = platformTotal > 0 ? ((p.count / platformTotal) * 100).toFixed(1) : '0.0';
      const width = ((p.count / platformMax) * 100).toFixed(0);
      return `<div style="margin-bottom:12px;">
        <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
          <span style="font-size:13px;color:#fff;font-weight:600;">${p.label}</span>
          <span style="font-size:13px;color:rgba(255,255,255,0.5);">${p.count} (${pct}%)</span>
        </div>
        <div style="background:rgba(255,255,255,0.08);border-radius:6px;height:24px;overflow:hidden;">
          <div style="background:linear-gradient(135deg,#22c55e,#3b82f6);height:100%;width:${width}%;border-radius:6px;transition:width 0.3s;"></div>
        </div>
      </div>`;
    }).join('');
    const total = data.reduce((sum, d) => sum + parseInt(d.count), 0);
    const maxCount = data.length > 0 ? parseInt(data[0].count) : 1;
    const bars = data.map(d => {
      const count = parseInt(d.count);
      const pct = total > 0 ? ((count / total) * 100).toFixed(1) : '0.0';
      const width = ((count / maxCount) * 100).toFixed(0);
      return `<div style="margin-bottom:12px;">
        <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
          <span style="font-size:13px;color:#fff;font-weight:600;">${d.device}</span>
          <span style="font-size:13px;color:rgba(255,255,255,0.5);">${count} (${pct}%)</span>
        </div>
        <div style="background:rgba(255,255,255,0.08);border-radius:6px;height:24px;overflow:hidden;">
          <div style="background:linear-gradient(135deg,#3b82f6,#8b5cf6);height:100%;width:${width}%;border-radius:6px;transition:width 0.3s;"></div>
        </div>
      </div>`;
    }).join('');

    res.send(adminPage('Device Breakdown', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Device Breakdown</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Device Breakdown</h2>
    <p>Generated ${new Date().toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
  </div>
  <div class="stats">
    <div class="stat glass">
      <div class="value">${total}</div>
      <div class="label">Total Users</div>
    </div>
    <div class="stat glass">
      <div class="value">${data.length}</div>
      <div class="label">Device Types</div>
    </div>
  </div>
  <div class="glass" style="padding:24px;margin-bottom:24px;">
    <h3 style="font-size:14px;font-weight:700;margin-bottom:16px;color:rgba(255,255,255,0.6);text-transform:uppercase;letter-spacing:1px;">Signup Platform</h3>
    ${platformBars}
    <p style="color:rgba(255,255,255,0.35);font-size:11px;margin-top:4px;">Where each user created their account: the iOS app, the Android app, or the website (replab-fitness.com). Unknown = signed up before platform tracking started (Nov 27, 2026) and couldn't be identified from their device, or from an app version that doesn't report it.</p>
  </div>
  <div class="glass" style="padding:24px;">
    <h3 style="font-size:14px;font-weight:700;margin-bottom:16px;color:rgba(255,255,255,0.6);text-transform:uppercase;letter-spacing:1px;">Signup Device</h3>
    ${bars || '<p style="color:rgba(255,255,255,0.3);text-align:center;">No device data yet</p>'}
  </div>
  ${helpBlock('Device Breakdown shows what devices and browsers your users are signing up from. On the web, this is detected automatically from the browser\'s User-Agent header and shows results like "iPhone (Safari)", "Windows (Chrome)", or "Mac (Safari)". When the app is converted to a native iOS app via Capacitor, it will capture richer device information including the exact model (e.g. "iPhone 15 Pro") and OS version (e.g. "iOS 18.2"). This data helps you prioritize which platforms to test on and optimize for. If most of your users are on iPhone Safari, that\'s your primary testing target. If you see a lot of Android users, you may want to consider building an Android version as well. "Unknown" entries are from users who signed up before device tracking was added.')}`));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// 4b. App Installs (native iOS/Android first launches)
// ============================================================
// Rows come from POST /installs (client reports on first native launch) and
// POST /installs/link (attaches user_id after sign-in). Days are UTC.
async function getInstallStats() {
  const [totalsRes, dailyRes, recentRes] = await Promise.all([
    pool.query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE platform = 'ios')::int AS ios,
        COUNT(*) FILTER (WHERE platform = 'android')::int AS android,
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS last7d,
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days')::int AS last30d,
        COUNT(*) FILTER (WHERE user_id IS NOT NULL)::int AS linked
      FROM app_installs
    `),
    pool.query(`
      SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
        COUNT(i.id) FILTER (WHERE i.platform = 'ios')::int AS ios,
        COUNT(i.id) FILTER (WHERE i.platform = 'android')::int AS android,
        COUNT(i.id)::int AS total
      FROM generate_series(
        (NOW() AT TIME ZONE 'UTC')::date - 29,
        (NOW() AT TIME ZONE 'UTC')::date,
        INTERVAL '1 day'
      ) AS d(day)
      LEFT JOIN app_installs i
        ON (i.created_at AT TIME ZONE 'UTC')::date = d.day::date
      GROUP BY d.day
      ORDER BY d.day
    `),
    pool.query(`
      SELECT i.install_id, i.platform, i.app_version, i.created_at, i.linked_at,
        u.id AS user_id, u.first_name, u.last_name, u.email, u.username
      FROM app_installs i
      LEFT JOIN users u ON u.id = i.user_id
      ORDER BY i.created_at DESC
      LIMIT 50
    `),
  ]);
  const t = totalsRes.rows[0];
  return {
    total: t.total,
    ios: t.ios,
    android: t.android,
    last7d: t.last7d,
    last30d: t.last30d,
    linked: t.linked,
    conversionPct: t.total > 0 ? Number(((t.linked / t.total) * 100).toFixed(1)) : 0,
    daily: dailyRes.rows,
    recent: recentRes.rows.map(r => ({
      installId: r.install_id,
      platform: r.platform,
      appVersion: r.app_version,
      createdAt: r.created_at,
      linkedAt: r.linked_at,
      user: r.user_id ? {
        id: r.user_id,
        name: [r.first_name, r.last_name].filter(Boolean).join(' ') || r.username || null,
        email: r.email || null,
      } : null,
    })),
  };
}

// GET /admin/installs/data — JSON for the App Installs view.
router.get('/installs/data', adminAuth, async (req, res) => {
  try {
    res.json(await getInstallStats());
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /admin/installs — App Installs page.
router.get('/installs', adminAuth, async (req, res) => {
  try {
    const s = await getInstallStats();
    const maxDay = Math.max(1, ...s.daily.map(d => d.total));
    const bars = s.daily.map(d => {
      const iosH = ((d.ios / maxDay) * 100).toFixed(1);
      const andH = ((d.android / maxDay) * 100).toFixed(1);
      const label = new Date(d.day + 'T00:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
      return `<div title="${label}: ${d.total} (iOS ${d.ios} / Android ${d.android})" style="flex:1;min-width:0;display:flex;flex-direction:column;justify-content:flex-end;height:100%;">
        ${d.total > 0 ? `<div style="font-size:9px;color:rgba(255,255,255,0.5);text-align:center;margin-bottom:2px;">${d.total}</div>` : ''}
        <div style="height:${andH}%;background:#4ade80;border-radius:3px 3px 0 0;"></div>
        <div style="height:${iosH}%;background:#60a5fa;border-radius:${d.android > 0 ? '0' : '3px 3px 0 0'};"></div>
      </div>`;
    }).join('');
    const firstLabel = s.daily.length ? new Date(s.daily[0].day + 'T00:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }) : '';
    const lastLabel = s.daily.length ? new Date(s.daily[s.daily.length - 1].day + 'T00:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }) : '';

    const platformBadge = (p) => p === 'ios'
      ? '<span style="background:rgba(59,130,246,0.15);color:#60a5fa;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;">iOS</span>'
      : '<span style="background:rgba(34,197,94,0.15);color:#4ade80;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;">Android</span>';

    const rows = s.recent.map(r => `
      <tr>
        <td>${new Date(r.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
        <td>${platformBadge(r.platform)}</td>
        <td>${r.appVersion ? esc(r.appVersion) : '—'}</td>
        <td>${r.user
          ? `${esc(r.user.name || '—')}${r.user.email ? `<div style="font-size:11px;color:rgba(255,255,255,0.4);">${esc(r.user.email)}</div>` : ''}`
          : '<span style="color:rgba(255,255,255,0.3);">No account yet</span>'}</td>
      </tr>`).join('');

    res.send(adminPage('App Installs', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / App Installs</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>App Installs</h2>
    <p>Generated ${new Date().toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
  </div>
  <div class="stats">
    <div class="stat glass">
      <div class="value">${s.total}</div>
      <div class="label">Total Installs</div>
    </div>
    <div class="stat glass">
      <div class="value">${s.ios}</div>
      <div class="label">iOS</div>
    </div>
    <div class="stat glass">
      <div class="value">${s.android}</div>
      <div class="label">Android</div>
    </div>
    <div class="stat glass">
      <div class="value">${s.last7d}</div>
      <div class="label">Last 7 Days</div>
    </div>
    <div class="stat glass">
      <div class="value">${s.last30d}</div>
      <div class="label">Last 30 Days</div>
    </div>
    <div class="stat glass">
      <div class="value">${s.conversionPct}%</div>
      <div class="label">Install &rarr; Account <span style="opacity:0.55;font-weight:500;">(${s.linked} linked)</span></div>
    </div>
  </div>

  <h3 style="font-size: 16px; font-weight: 700; margin-bottom: 12px; color: rgba(255,255,255,0.7);">Installs per Day (last 30 days, UTC)</h3>
  <div class="glass" style="padding:20px 24px;margin-bottom:32px;">
    <div style="display:flex;gap:12px;font-size:11px;color:rgba(255,255,255,0.5);margin-bottom:12px;">
      <span><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#60a5fa;margin-right:4px;vertical-align:middle;"></span>iOS</span>
      <span><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#4ade80;margin-right:4px;vertical-align:middle;"></span>Android</span>
    </div>
    <div style="display:flex;align-items:flex-end;gap:3px;height:140px;border-bottom:1px solid rgba(255,255,255,0.1);">
      ${bars}
    </div>
    <div style="display:flex;justify-content:space-between;font-size:10px;color:rgba(255,255,255,0.35);margin-top:6px;">
      <span>${firstLabel}</span><span>${lastLabel}</span>
    </div>
  </div>

  <h3 style="font-size: 16px; font-weight: 700; margin-bottom: 12px; color: rgba(255,255,255,0.7);">Recent Installs</h3>
  <div class="glass table-wrap" style="border-radius:16px;">
  <table>
    <thead>
      <tr><th>Date</th><th>Platform</th><th>App Version</th><th>Account</th></tr>
    </thead>
    <tbody>${rows || '<tr><td colspan="4" style="text-align:center; color:rgba(255,255,255,0.3);">No installs recorded yet</td></tr>'}</tbody>
  </table>
  </div>
  ${helpBlock('App Installs counts first launches of the native RepLab app on iOS and Android. On the very first open, the app generates a random install ID, sends a first_app_open event to PostHog, and reports the install to the server. Web visitors are not counted. When someone signs in or creates an account on that device, the install is linked to their account, which drives the Install &rarr; Account conversion rate. Installs that happened before this tracking shipped are not counted, and reinstalling the app (or clearing its data) produces a new install ID. The per-day chart and the 7/30 day counts use UTC days. The Recent Installs table shows the latest 50 installs. The same data is available as JSON at /admin/installs/data.')}`));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// 5. Workout Library Manager
// ============================================================
router.get('/workouts', adminAuth, async (req, res) => {
  try {
    const programs = await db.getWorkoutLibrary();
    const rows = programs.map((p, i) => {
      const isGlobal = p.user_id === null;
      const badge = isGlobal
        ? '<span style="background:rgba(34,197,94,0.15);color:#4ade80;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;">Global</span>'
        : '<span style="background:rgba(59,130,246,0.15);color:#60a5fa;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;">User</span>';
      return `<tr>
        <td>${i + 1}</td>
        <td>${p.name}</td>
        <td>${p.description || '—'}</td>
        <td>${badge}</td>
        <td>${p.template_count}</td>
        <td>${new Date(p.created_at).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' })}</td>
      </tr>`;
    }).join('');

    res.send(adminPage('Workout Library', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Workout Library</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Workout Library</h2>
    <p>Generated ${new Date().toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
  </div>
  <div class="stats">
    <div class="stat glass">
      <div class="value">${programs.length}</div>
      <div class="label">Total Programs</div>
    </div>
    <div class="stat glass">
      <div class="value">${programs.filter(p => p.user_id === null).length}</div>
      <div class="label">Global Programs</div>
    </div>
    <div class="stat glass">
      <div class="value">${programs.reduce((sum, p) => sum + parseInt(p.template_count), 0)}</div>
      <div class="label">Total Templates</div>
    </div>
  </div>
  <div class="glass" style="padding:14px 20px;margin-bottom:24px;border-left:3px solid #f59e0b;">
    <p style="color:#fbbf24;font-size:13px;">Read-only view. Editing coming soon.</p>
  </div>
  <div class="glass table-wrap" style="border-radius:16px;">
  <table>
    <thead><tr><th>#</th><th>Name</th><th>Description</th><th>Type</th><th>Templates</th><th>Created</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6" style="text-align:center;color:rgba(255,255,255,0.3);">No programs yet</td></tr>'}</tbody>
  </table>
  </div>
  ${helpBlock('The Workout Library shows every program in the RepLab database. Programs labeled "Global" are the pre-built workout programs that ship with the app (like Push Pull Legs, Upper/Lower, Bro Split, etc.) and are visible to all users. Programs labeled "User" are custom programs created by individual users — each user can only see their own custom programs. The Templates column shows how many individual workouts exist within each program. This page is currently read-only, meaning you can browse but not edit programs from the dashboard. In the future, this will be expanded to allow creating, editing, and deleting programs directly from here without needing to modify the code. To add new global programs today, they need to be added as seed data in the server\'s initDb.js file.')}`));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// 6. Announcement Manager
// ============================================================
router.get('/announcements', adminAuth, async (req, res) => {
  try {
    const announcements = await db.getAnnouncements();
    const rows = announcements.map((a) => {
      const statusBadge = a.active
        ? '<span style="background:rgba(34,197,94,0.15);color:#4ade80;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;">Active</span>'
        : '<span style="background:rgba(255,255,255,0.08);color:rgba(255,255,255,0.4);padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;">Inactive</span>';
      const date = new Date(a.created_at).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
      return `<tr>
        <td>${a.id}</td>
        <td style="max-width:400px;word-wrap:break-word;">${esc(a.message)}</td>
        <td>${statusBadge}</td>
        <td>${date}</td>
        <td>
          <form method="POST" action="/admin/announcements/toggle" style="display:inline;">
            <input type="hidden" name="id" value="${a.id}" />
            <input type="hidden" name="active" value="${a.active ? 'false' : 'true'}" />
            <button type="submit" class="btn-ghost" style="margin:0;padding:6px 12px;font-size:11px;">${a.active ? 'Deactivate' : 'Activate'}</button>
          </form>
          <form method="POST" action="/admin/announcements/delete" style="display:inline;margin-left:4px;">
            <input type="hidden" name="id" value="${a.id}" />
            <button type="submit" class="delete-btn" title="Delete">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
            </button>
          </form>
        </td>
      </tr>`;
    }).join('');

    res.send(adminPage('Announcements', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Announcements</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Announcement Manager</h2>
    <p>Generated ${new Date().toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
  </div>
  <div class="glass" style="padding:24px;margin-bottom:24px;">
    <h3 style="font-size:16px;font-weight:700;margin-bottom:16px;color:rgba(255,255,255,0.7);">Create New Announcement</h3>
    <form method="POST" action="/admin/announcements/create" style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;">
      <div style="flex:1;min-width:300px;">
        <label for="admin-announcement-message" style="display:block;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);margin-bottom:4px;font-weight:600;">Message</label>
        <input type="text" id="admin-announcement-message" name="message" placeholder="Enter announcement message..." required
          style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;" />
      </div>
      <button type="submit" class="btn" style="margin:0;padding:10px 20px;font-size:13px;">Publish</button>
    </form>
    <p style="color:rgba(255,255,255,0.3);font-size:12px;margin-top:8px;">Publishing a new announcement will deactivate all previous ones.</p>
  </div>
  <div class="glass table-wrap" style="border-radius:16px;">
  <table>
    <thead><tr><th>ID</th><th>Message</th><th>Status</th><th>Created</th><th>Actions</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="5" style="text-align:center;color:rgba(255,255,255,0.3);">No announcements yet</td></tr>'}</tbody>
  </table>
  </div>
  ${helpBlock('Announcements let you broadcast a message to all RepLab users. When you publish an announcement, it becomes the active announcement and any previously active announcement is automatically deactivated — only one announcement can be active at a time. Active announcements can be displayed as a banner in the app (via the /feedback/announcement API endpoint). Announcements are not permanent — you can deactivate them at any time by clicking the Deactivate button, which hides them from users without deleting them. You can also reactivate old announcements or delete them entirely. Common uses: maintenance notices ("The app will be down for maintenance tonight at 10pm"), new feature announcements ("We just launched the 1RM Estimator!"), or community messages ("Join our March fitness challenge!"). Deleted announcements cannot be recovered.')}`));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/announcements/create', express.urlencoded({ extended: false }), adminAuth, async (req, res) => {
  try {
    await db.createAnnouncement(req.body.message);
    res.redirect('/admin/announcements');
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/announcements/toggle', express.urlencoded({ extended: false }), adminAuth, async (req, res) => {
  try {
    await db.toggleAnnouncement(Number(req.body.id), req.body.active === 'true');
    res.redirect('/admin/announcements');
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/announcements/delete', express.urlencoded({ extended: false }), adminAuth, async (req, res) => {
  try {
    await db.deleteAnnouncement(Number(req.body.id));
    res.redirect('/admin/announcements');
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// 7. Feature Flags
// ============================================================
router.get('/flags', adminAuth, async (req, res) => {
  try {
    const flags = await db.getFeatureFlags();
    const rows = flags.map((f) => {
      const statusBadge = f.enabled
        ? '<span style="background:rgba(34,197,94,0.15);color:#4ade80;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;">ON</span>'
        : '<span style="background:rgba(255,255,255,0.08);color:rgba(255,255,255,0.4);padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;">OFF</span>';
      return `<tr>
        <td style="font-family:monospace;font-size:13px;color:#f97316;">${f.key}</td>
        <td>${f.description || '—'}</td>
        <td>${statusBadge}</td>
        <td>
          <form method="POST" action="/admin/flags/toggle" style="display:inline;">
            <input type="hidden" name="key" value="${f.key}" />
            <input type="hidden" name="enabled" value="${f.enabled ? 'false' : 'true'}" />
            <button type="submit" class="btn-ghost" style="margin:0;padding:6px 12px;font-size:11px;">${f.enabled ? 'Disable' : 'Enable'}</button>
          </form>
          <form method="POST" action="/admin/flags/delete" style="display:inline;margin-left:4px;">
            <input type="hidden" name="key" value="${f.key}" />
            <button type="submit" class="delete-btn" title="Delete">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
            </button>
          </form>
        </td>
      </tr>`;
    }).join('');

    res.send(adminPage('Feature Flags', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Feature Flags</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Feature Flags</h2>
    <p>Generated ${new Date().toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
  </div>
  <div class="glass" style="padding:24px;margin-bottom:24px;">
    <h3 style="font-size:16px;font-weight:700;margin-bottom:16px;color:rgba(255,255,255,0.7);">Add New Flag</h3>
    <form method="POST" action="/admin/flags/create" style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;">
      <div style="flex:1;min-width:160px;">
        <label for="admin-flag-key" style="display:block;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);margin-bottom:4px;font-weight:600;">Key</label>
        <input type="text" id="admin-flag-key" name="key" placeholder="e.g. dark_mode_v2" required
          style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;" />
      </div>
      <div style="flex:1;min-width:200px;">
        <label for="admin-flag-description" style="display:block;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);margin-bottom:4px;font-weight:600;">Description</label>
        <input type="text" id="admin-flag-description" name="description" placeholder="What does this flag do?"
          style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;" />
      </div>
      <button type="submit" class="btn" style="margin:0;padding:10px 20px;font-size:13px;">Add Flag</button>
    </form>
  </div>
  <div class="glass table-wrap" style="border-radius:16px;">
  <table>
    <thead><tr><th>Key</th><th>Description</th><th>Status</th><th>Actions</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="4" style="text-align:center;color:rgba(255,255,255,0.3);">No feature flags yet</td></tr>'}</tbody>
  </table>
  </div>
  ${helpBlock('Feature Flags allow you to turn features on or off in the app without deploying new code. Each flag has a unique key (like "ai_workout_generator" or "premium_analytics"), a description of what it controls, and an on/off toggle. When you add a flag, it starts as OFF. The app can check these flags via the API to decide whether to show or hide certain features. This is useful for: gradually rolling out new features to test them before a full launch, quickly disabling a broken feature without a code deploy, enabling premium features for specific conditions, or running A/B tests. Flags persist in the database, so they survive server restarts. To use a flag in the app code, query the /feedback/flags endpoint (or add a dedicated endpoint) and conditionally render UI based on the flag\'s enabled state. Deleting a flag removes it permanently — if the app code references it, the feature will fall back to its default behavior.')}`));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/flags/create', express.urlencoded({ extended: false }), adminAuth, async (req, res) => {
  try {
    await db.setFeatureFlag(req.body.key, false, req.body.description || '');
    res.redirect('/admin/flags');
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/flags/toggle', express.urlencoded({ extended: false }), adminAuth, async (req, res) => {
  try {
    const flags = await db.getFeatureFlags();
    const existing = flags.find(f => f.key === req.body.key);
    await db.setFeatureFlag(req.body.key, req.body.enabled === 'true', existing?.description || '');
    res.redirect('/admin/flags');
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/flags/delete', express.urlencoded({ extended: false }), adminAuth, async (req, res) => {
  try {
    await db.deleteFeatureFlag(req.body.key);
    res.redirect('/admin/flags');
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// 8. Error Log
// ============================================================
router.get('/errors', adminAuth, async (req, res) => {
  try {
    // Import errorLog from index.js
    let errors = [];
    try {
      const { errorLog } = await import('../index.js');
      errors = errorLog || [];
    } catch (_) {
      // errorLog may not be available if imported differently
    }

    const rows = errors.map((e, i) => {
      const date = new Date(e.timestamp).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
      const time = new Date(e.timestamp).toLocaleTimeString('en-US', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit', second: '2-digit' });
      return `<tr>
        <td>${i + 1}</td>
        <td><span style="font-family:monospace;font-size:12px;color:#f97316;">${e.method}</span> ${e.url}</td>
        <td style="max-width:400px;word-wrap:break-word;color:#f87171;">${e.message}</td>
        <td>${date} <span style="color:#888;">${time} UTC</span></td>
      </tr>`;
    }).join('');

    res.send(adminPage('Error Log', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Error Log</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Error Log</h2>
    <p>Showing last ${errors.length} errors (in-memory, resets on server restart)</p>
  </div>
  <div class="stats">
    <div class="stat glass">
      <div class="value">${errors.length}</div>
      <div class="label">Errors Captured</div>
    </div>
  </div>
  <div class="glass table-wrap" style="border-radius:16px;">
  <table>
    <thead><tr><th>#</th><th>Endpoint</th><th>Error</th><th>Time</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="4" style="text-align:center;color:rgba(255,255,255,0.3);">No errors captured. That\'s a good thing!</td></tr>'}</tbody>
  </table>
  </div>
  ${helpBlock('The Error Log captures the last 50 server errors that occurred while the app is running. Each entry shows the HTTP method and URL that triggered the error, the error message, and the timestamp. This log is stored in memory (RAM), not in the database, which means it resets every time the server restarts or Render redeploys. This is intentional — it keeps the database clean and only captures recent, relevant errors. If the table is empty, that means no unhandled errors have occurred since the last server restart, which is a good sign. Common errors you might see: database connection timeouts, failed API calls to external services (like Resend for emails), or malformed request data from the client. For persistent error logging, consider integrating a service like Sentry or LogRocket in the future.')}`));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// 9. Health Check
// ============================================================
router.get('/health', adminAuth, async (req, res) => {
  try {
    let dbStatus = 'Connected';
    let dbLatency = '—';
    try {
      const start = Date.now();
      await pool.query('SELECT 1');
      dbLatency = `${Date.now() - start}ms`;
    } catch (_) {
      dbStatus = 'Disconnected';
    }

    // DB storage usage + per-table breakdown. Limit defaults to 1 GB
    // (Render free tier); override via DB_SIZE_LIMIT_GB env var.
    const limitBytes = (Number(process.env.DB_SIZE_LIMIT_GB) || 1) * 1024 * 1024 * 1024;
    let dbBytes = 0, dbPct = 0, tableBreakdown = [];
    try {
      const sizeRes = await pool.query('SELECT pg_database_size(current_database())::bigint AS bytes');
      dbBytes = Number(sizeRes.rows[0].bytes);
      dbPct = (dbBytes / limitBytes) * 100;
      const breakdownRes = await pool.query(`
        SELECT tablename,
               pg_total_relation_size(quote_ident(schemaname) || '.' || quote_ident(tablename))::bigint AS bytes
        FROM pg_tables
        WHERE schemaname = 'public'
        ORDER BY bytes DESC
        LIMIT 12
      `);
      tableBreakdown = breakdownRes.rows.map(r => ({ name: r.tablename, bytes: Number(r.bytes) }));
    } catch {}

    const formatBytes = (n) => {
      if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
      if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
      if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
      return n + ' B';
    };
    const dbColor = dbPct > 90 ? '#f87171' : dbPct > 70 ? '#fbbf24' : '#4ade80';
    const dbBarColor = dbPct > 90 ? 'linear-gradient(90deg,#dc2626,#f87171)' : dbPct > 70 ? 'linear-gradient(90deg,#d97706,#fbbf24)' : 'linear-gradient(90deg,#16a34a,#4ade80)';
    const limitStr = (limitBytes / 1024 / 1024 / 1024).toFixed(0) + ' GB';

    const uptime = process.uptime();
    const hours = Math.floor(uptime / 3600);
    const mins = Math.floor((uptime % 3600) / 60);
    const secs = Math.floor(uptime % 60);
    const uptimeStr = `${hours}h ${mins}m ${secs}s`;

    const mem = process.memoryUsage();
    const formatMB = (bytes) => (bytes / 1024 / 1024).toFixed(1) + ' MB';

    res.send(adminPage('Health Check', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Health Check</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Health Check</h2>
    <p>Generated ${new Date().toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
  </div>
  <div class="stats">
    <div class="stat glass">
      <div class="value" style="font-size:24px;">${dbStatus === 'Connected' ? '<span style="-webkit-text-fill-color:#4ade80;">Connected</span>' : '<span style="-webkit-text-fill-color:#f87171;">Down</span>'}</div>
      <div class="label">Database</div>
    </div>
    <div class="stat glass">
      <div class="value" style="font-size:24px;">${dbLatency}</div>
      <div class="label">DB Latency</div>
    </div>
    <div class="stat glass">
      <div class="value" style="font-size:24px;">${uptimeStr}</div>
      <div class="label">Server Uptime</div>
    </div>
    <div class="stat glass">
      <div class="value" style="font-size:24px;color:${dbColor};-webkit-text-fill-color:${dbColor};">${dbPct.toFixed(1)}%</div>
      <div class="label">DB Storage</div>
    </div>
  </div>
  <div class="glass" style="padding:24px;margin-bottom:24px;">
    <div style="display:flex;align-items:flex-end;justify-content:space-between;margin-bottom:14px;flex-wrap:wrap;gap:8px;">
      <h3 style="font-size:16px;font-weight:700;margin:0;color:rgba(255,255,255,0.7);">Database Storage</h3>
      <div style="font-size:13px;color:rgba(255,255,255,0.5);">${formatBytes(dbBytes)} of <strong style="color:#fff;">${limitStr}</strong> used &middot; <span style="color:${dbColor};font-weight:700;">${dbPct.toFixed(2)}%</span></div>
    </div>
    <div style="height:14px;border-radius:7px;background:rgba(255,255,255,0.05);overflow:hidden;border:1px solid rgba(255,255,255,0.08);">
      <div style="height:100%;width:${Math.min(dbPct, 100).toFixed(2)}%;background:${dbBarColor};transition:width 0.3s;border-radius:7px;"></div>
    </div>
    ${dbPct > 90 ? `<p style="color:#f87171;font-size:12px;margin:14px 0 0 0;">⚠️ Approaching limit — consider upgrading the Render Postgres plan.</p>` : dbPct > 70 ? `<p style="color:#fbbf24;font-size:12px;margin:14px 0 0 0;">⚠️ Storage usage is climbing — start planning for an upgrade or a cleanup pass.</p>` : ''}
    ${tableBreakdown.length > 0 ? `
      <h4 style="font-size:12px;text-transform:uppercase;letter-spacing:0.1em;color:rgba(255,255,255,0.4);margin:24px 0 10px 0;font-weight:600;">Top Tables by Size</h4>
      <div style="display:flex;flex-direction:column;gap:6px;">
        ${tableBreakdown.map(t => {
          const tablePct = dbBytes > 0 ? (t.bytes / dbBytes) * 100 : 0;
          return `
          <div style="display:grid;grid-template-columns:1fr 100px 70px;gap:12px;align-items:center;font-size:12.5px;padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.04);">
            <span style="color:#fff;font-family:ui-monospace,Menlo,monospace;">${esc(t.name)}</span>
            <span style="color:rgba(255,255,255,0.5);text-align:right;">${formatBytes(t.bytes)}</span>
            <span style="color:rgba(255,255,255,0.4);text-align:right;font-variant-numeric:tabular-nums;">${tablePct.toFixed(1)}%</span>
          </div>
        `;}).join('')}
      </div>
    ` : ''}
    <p style="font-size:11px;color:rgba(255,255,255,0.3);margin-top:18px;line-height:1.5;">
      Limit is set from <code>DB_SIZE_LIMIT_GB</code> env var (default 1 GB for Render free tier). Bump that env var in the Render dashboard if you upgrade the Postgres plan.
    </p>
  </div>
  <div class="glass" style="padding:24px;">
    <h3 style="font-size:16px;font-weight:700;margin-bottom:16px;color:rgba(255,255,255,0.7);">System Info</h3>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:16px;">
      <div>
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);margin-bottom:4px;">Node Version</div>
        <div style="font-size:14px;color:#fff;font-weight:600;">${process.version}</div>
      </div>
      <div>
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);margin-bottom:4px;">Heap Used</div>
        <div style="font-size:14px;color:#fff;font-weight:600;">${formatMB(mem.heapUsed)}</div>
      </div>
      <div>
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);margin-bottom:4px;">Heap Total</div>
        <div style="font-size:14px;color:#fff;font-weight:600;">${formatMB(mem.heapTotal)}</div>
      </div>
      <div>
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);margin-bottom:4px;">RSS</div>
        <div style="font-size:14px;color:#fff;font-weight:600;">${formatMB(mem.rss)}</div>
      </div>
      <div>
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);margin-bottom:4px;">External</div>
        <div style="font-size:14px;color:#fff;font-weight:600;">${formatMB(mem.external)}</div>
      </div>
      <div>
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);margin-bottom:4px;">Platform</div>
        <div style="font-size:14px;color:#fff;font-weight:600;">${process.platform} ${process.arch}</div>
      </div>
    </div>
  </div>
  ${helpBlock('Health Check gives you a real-time snapshot of the server and database status. The Database indicator shows whether PostgreSQL is reachable — "Connected" in green means everything is working, "Down" in red means the database is unreachable. DB Latency shows how long it takes to ping the database in milliseconds — under 50ms is excellent, 50-200ms is normal for a cloud database, over 500ms may indicate issues. Server Uptime shows how long the current server process has been running since the last deploy or restart. Under System Info: Node Version shows the JavaScript runtime version, Heap Used and Heap Total show how much memory the application is consuming (if Heap Used approaches Heap Total, the app may need more memory), RSS (Resident Set Size) is the total memory allocated by the OS, External is memory used by C++ objects bound to JavaScript, and Platform shows the operating system. On Render, this will typically show "linux x64".')}
  `));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// 10. Active Users
// ============================================================
router.get('/active', adminAuth, async (req, res) => {
  try {
    const data = await db.getActiveUsers();
    const rows = data.recentUsers.map((u, i) => {
      const name = [u.first_name, u.last_name].filter(Boolean).join(' ') || u.email || `User #${u.user_id}`;
      const date = new Date(u.last_session).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
      const time = new Date(u.last_session).toLocaleTimeString('en-US', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
      return `<tr>
        <td>${i + 1}</td>
        <td>${esc(name)}</td>
        <td>${u.email ? esc(u.email) : '—'}</td>
        <td>${date} <span style="color:#888;">${time} UTC</span></td>
      </tr>`;
    }).join('');

    res.send(adminPage('Active Users', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Active Users</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Active Users</h2>
    <p>Generated ${new Date().toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
  </div>
  <div class="stats">
    <div class="stat glass">
      <div class="value">${data.last24h}</div>
      <div class="label">Last 24 Hours</div>
    </div>
    <div class="stat glass">
      <div class="value">${data.last7d}</div>
      <div class="label">Last 7 Days</div>
    </div>
    <div class="stat glass">
      <div class="value">${data.last30d}</div>
      <div class="label">Last 30 Days</div>
    </div>
  </div>
  <h3 style="font-size:16px;font-weight:700;margin-bottom:12px;color:rgba(255,255,255,0.7);">Users Active in Last 7 Days</h3>
  <div class="glass table-wrap" style="border-radius:16px;">
  <table>
    <thead><tr><th>#</th><th>Name</th><th>Email</th><th>Last Session</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="4" style="text-align:center;color:rgba(255,255,255,0.3);">No active users in this period</td></tr>'}</tbody>
  </table>
  </div>
  ${helpBlock('Active Users shows how many unique users have logged at least one workout session within different time windows. Last 24 Hours is your daily active user (DAU) count — this is the most important engagement metric. Last 7 Days gives you a weekly active user (WAU) count, smoothing out day-to-day fluctuations. Last 30 Days is your monthly active user (MAU) count, the standard metric investors and app stores look at. The table below lists every user who was active in the last 7 days, sorted by their most recent session. A healthy ratio is DAU/MAU above 20% — this means at least 1 in 5 monthly users comes back every day. If this ratio is low, consider adding engagement features like push notification reminders, streak tracking, or social features. Demo accounts are excluded from all counts.')}`));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// Monthly Costs Breakdown
// ============================================================
router.get('/monthly-costs', adminAuth, (req, res) => {
  res.send(adminPage('Monthly Costs', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Monthly Costs</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Monthly Costs</h2>
  </div>

  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px;margin-bottom:24px;">
    <div class="glass" style="padding:20px;border-left:3px solid #22c55e;">
      <div style="font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1.5px;font-weight:600;margin-bottom:8px;">Bare Minimum</div>
      <div style="font-size:28px;font-weight:800;color:#22c55e;">$22<span style="font-size:14px;color:rgba(255,255,255,0.4);">/mo</span></div>
      <div style="font-size:11px;color:rgba(255,255,255,0.3);margin-top:4px;">Hosting + Apple Developer</div>
    </div>
    <div class="glass" style="padding:20px;border-left:3px solid #3b82f6;">
      <div style="font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1.5px;font-weight:600;margin-bottom:8px;">Comfortable Production</div>
      <div style="font-size:28px;font-weight:800;color:#3b82f6;">$23<span style="font-size:14px;color:rgba(255,255,255,0.4);">/mo</span></div>
      <div style="font-size:11px;color:rgba(255,255,255,0.3);margin-top:4px;">+ Email + Push Notifications (free tiers)</div>
    </div>
    <div class="glass" style="padding:20px;border-left:3px solid #a855f7;">
      <div style="font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1.5px;font-weight:600;margin-bottom:8px;">Scaled (1,000+ Users)</div>
      <div style="font-size:28px;font-weight:800;color:#a855f7;">$113<span style="font-size:14px;color:rgba(255,255,255,0.4);">/mo</span></div>
      <div style="font-size:11px;color:rgba(255,255,255,0.3);margin-top:4px;">Standard hosting + all paid services</div>
    </div>
  </div>

  <div class="glass" style="padding:24px;margin-bottom:24px;">
    <h3 style="font-size:16px;font-weight:700;margin-bottom:16px;color:#fff;">One-Time Costs</h3>
    <table style="width:100%;border-collapse:collapse;">
      <thead>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.1);">
          <th style="text-align:left;padding:8px 12px;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1px;">Item</th>
          <th style="text-align:right;padding:8px 12px;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1px;">Cost</th>
        </tr>
      </thead>
      <tbody>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;font-size:13px;color:#fff;">Apple Developer Account</td>
          <td style="padding:10px 12px;font-size:13px;color:#fff;text-align:right;">$99/year ($8.25/mo)</td>
        </tr>
        <tr>
          <td style="padding:10px 12px;font-size:13px;color:#fff;">Google Play Developer Account</td>
          <td style="padding:10px 12px;font-size:13px;color:#fff;text-align:right;">$25 one-time</td>
        </tr>
      </tbody>
    </table>
  </div>

  <div class="glass" style="padding:24px;margin-bottom:24px;">
    <h3 style="font-size:16px;font-weight:700;margin-bottom:16px;color:#fff;">Hosting &amp; Infrastructure</h3>
    <table style="width:100%;border-collapse:collapse;">
      <thead>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.1);">
          <th style="text-align:left;padding:8px 12px;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1px;">Item</th>
          <th style="text-align:center;padding:8px 12px;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1px;">Current</th>
          <th style="text-align:center;padding:8px 12px;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1px;">Production</th>
          <th style="text-align:center;padding:8px 12px;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1px;">Scaled</th>
        </tr>
      </thead>
      <tbody>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;font-size:13px;color:#fff;">Render Web Service</td>
          <td style="padding:10px 12px;font-size:13px;color:#22c55e;text-align:center;">Free (sleeps)</td>
          <td style="padding:10px 12px;font-size:13px;color:#fff;text-align:center;">$7/mo</td>
          <td style="padding:10px 12px;font-size:13px;color:#fff;text-align:center;">$25/mo</td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;font-size:13px;color:#fff;">Render PostgreSQL</td>
          <td style="padding:10px 12px;font-size:13px;color:#f59e0b;text-align:center;">Free (90-day expiry)</td>
          <td style="padding:10px 12px;font-size:13px;color:#fff;text-align:center;">$7/mo</td>
          <td style="padding:10px 12px;font-size:13px;color:#fff;text-align:center;">$25/mo</td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;font-size:13px;color:#fff;">Custom Domain</td>
          <td style="padding:10px 12px;font-size:13px;color:#fff;text-align:center;" colspan="3">~$10-15/year</td>
        </tr>
        <tr>
          <td style="padding:10px 12px;font-size:13px;color:#fff;">SSL Certificate</td>
          <td style="padding:10px 12px;font-size:13px;color:#22c55e;text-align:center;" colspan="3">Free (included by Render)</td>
        </tr>
      </tbody>
    </table>
  </div>

  <div class="glass" style="padding:24px;margin-bottom:24px;">
    <h3 style="font-size:16px;font-weight:700;margin-bottom:16px;color:#fff;">Apple &amp; Google Fees</h3>
    <table style="width:100%;border-collapse:collapse;">
      <thead>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.1);">
          <th style="text-align:left;padding:8px 12px;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1px;">Item</th>
          <th style="text-align:right;padding:8px 12px;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1px;">Cost</th>
        </tr>
      </thead>
      <tbody>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;font-size:13px;color:#fff;">Apple Developer Program</td>
          <td style="padding:10px 12px;font-size:13px;color:#fff;text-align:right;">$99/year ($8.25/mo)</td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;font-size:13px;color:#fff;">Apple In-App Purchase Cut</td>
          <td style="padding:10px 12px;font-size:13px;color:#fff;text-align:right;">30% of revenue (15% if &lt;$1M/yr)</td>
        </tr>
        <tr>
          <td style="padding:10px 12px;font-size:13px;color:#fff;">Google Play</td>
          <td style="padding:10px 12px;font-size:13px;color:#fff;text-align:right;">$25 one-time, then 15% of first $1M</td>
        </tr>
      </tbody>
    </table>
  </div>

  <div class="glass" style="padding:24px;margin-bottom:24px;">
    <h3 style="font-size:16px;font-weight:700;margin-bottom:16px;color:#fff;">Optional Services</h3>
    <table style="width:100%;border-collapse:collapse;">
      <thead>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.1);">
          <th style="text-align:left;padding:8px 12px;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1px;">Service</th>
          <th style="text-align:center;padding:8px 12px;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1px;">Free Tier</th>
          <th style="text-align:center;padding:8px 12px;font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1px;">Paid Tier</th>
        </tr>
      </thead>
      <tbody>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;font-size:13px;color:#fff;">Email (Resend/SendGrid)</td>
          <td style="padding:10px 12px;font-size:13px;color:#22c55e;text-align:center;">100/day free</td>
          <td style="padding:10px 12px;font-size:13px;color:#fff;text-align:center;">$20/mo</td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;font-size:13px;color:#fff;">Error Monitoring (Sentry)</td>
          <td style="padding:10px 12px;font-size:13px;color:#22c55e;text-align:center;">Free tier</td>
          <td style="padding:10px 12px;font-size:13px;color:#fff;text-align:center;">$26/mo</td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;font-size:13px;color:#fff;">Push Notifications (OneSignal)</td>
          <td style="padding:10px 12px;font-size:13px;color:#22c55e;text-align:center;">10K users free</td>
          <td style="padding:10px 12px;font-size:13px;color:#fff;text-align:center;">$9/mo+</td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;font-size:13px;color:#fff;">Analytics (PostHog/Mixpanel)</td>
          <td style="padding:10px 12px;font-size:13px;color:#22c55e;text-align:center;">Free tier</td>
          <td style="padding:10px 12px;font-size:13px;color:#fff;text-align:center;">Varies</td>
        </tr>
        <tr>
          <td style="padding:10px 12px;font-size:13px;color:#fff;">CDN/Images (Cloudflare)</td>
          <td style="padding:10px 12px;font-size:13px;color:#22c55e;text-align:center;">Free tier</td>
          <td style="padding:10px 12px;font-size:13px;color:#fff;text-align:center;">$5/mo+</td>
        </tr>
      </tbody>
    </table>
  </div>

  <div class="glass" style="padding:24px;margin-bottom:24px;">
    <h3 style="font-size:16px;font-weight:700;margin-bottom:16px;color:#fff;">Revenue Break-Even</h3>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;">
      <div style="background:rgba(255,255,255,0.03);border-radius:12px;padding:16px;border:1px solid rgba(255,255,255,0.06);">
        <div style="font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">Pro Plan ($9.99/mo)</div>
        <div style="font-size:13px;color:#fff;line-height:1.8;">
          10 subscribers = <span style="color:#22c55e;font-weight:700;">$70/mo</span> after Apple cut<br>
          25 subscribers = <span style="color:#22c55e;font-weight:700;">$175/mo</span> after Apple cut
        </div>
      </div>
      <div style="background:rgba(255,255,255,0.03);border-radius:12px;padding:16px;border:1px solid rgba(255,255,255,0.06);">
        <div style="font-size:11px;color:rgba(255,255,255,0.4);text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">Break-Even Point</div>
        <div style="font-size:13px;color:#fff;line-height:1.8;">
          <span style="color:#f59e0b;font-weight:700;">3-4 Pro subscribers</span> covers bare minimum<br>
          <span style="color:#22c55e;font-weight:700;">12 Pro subscribers</span> covers scaled setup
        </div>
      </div>
    </div>
  </div>
  `));
});

// 11. Revenue Dashboard (Placeholder)
// ============================================================
router.get('/revenue', adminAuth, (req, res) => {
  res.send(adminPage('Revenue Dashboard', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Revenue Dashboard</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Revenue Dashboard</h2>
  </div>
  <div class="glass" style="padding:48px;text-align:center;">
    <div style="font-size:48px;margin-bottom:20px;">💰</div>
    <h3 style="font-size:20px;font-weight:700;margin-bottom:12px;">Coming Soon</h3>
    <p style="color:rgba(255,255,255,0.4);font-size:14px;max-width:400px;margin:0 auto;line-height:1.8;">Revenue tracking will appear here when paid plans are launched. This will include MRR, total revenue, plan distribution, and growth charts.</p>
  </div>
  ${helpBlock('The Revenue Dashboard will become active once paid subscription plans are integrated into RepLab using Stripe. When launched, this page will display: Monthly Recurring Revenue (MRR) — the total amount of subscription income per month; Total Revenue — cumulative lifetime revenue; Plan Distribution — a breakdown of how many users are on each plan tier (Free, Pro, Lifetime); Growth Charts — visual trends of revenue over time showing month-over-month growth; Churn Rate — the percentage of paying users who cancel each month; and Average Revenue Per User (ARPU). To set up revenue tracking, you will need to create a Stripe account, configure subscription products, add Stripe webhooks to the server, and store subscription status on each user record. See the monetization plan for detailed implementation steps.')}`));
});

// ============================================================
// 12. Subscription Manager (Placeholder)
// ============================================================
router.get('/subscriptions', adminAuth, (req, res) => {
  res.send(adminPage('Subscription Manager', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Subscription Manager</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Subscription Manager</h2>
  </div>
  <div class="glass" style="padding:48px;text-align:center;">
    <div style="font-size:48px;margin-bottom:20px;">💳</div>
    <h3 style="font-size:20px;font-weight:700;margin-bottom:12px;">Coming Soon</h3>
    <p style="color:rgba(255,255,255,0.4);font-size:14px;max-width:400px;margin:0 auto;line-height:1.8;">Subscription management will appear here when paid plans are launched. This will include user plan management, cancellations, and billing history.</p>
  </div>
  ${helpBlock('The Subscription Manager will allow you to view and manage individual user subscriptions once paid plans are live. Features will include: viewing each user\'s current plan (Free, Pro, or Elite); manually upgrading or downgrading a user\'s plan for customer support situations; issuing refunds or credits through Stripe; viewing payment history and invoice details for each user; canceling subscriptions on behalf of users who request it; and identifying users whose payments have failed so you can send them a reminder. This page integrates with Stripe\'s customer and subscription APIs. Until paid plans are configured, this page serves as a placeholder. To begin accepting payments, set up Stripe Connect, create subscription products, and add the billing routes to the server.')}`));
});

// ============================================================
// Pending Builds
// ============================================================
const PENDING_BUILDS = [
  // Payments & Monetization
  { category: 'Payments & Monetization', name: 'Stripe Integration', desc: 'Subscription billing, one-time purchases, webhooks for payment events', status: 'not_started' },
  { category: 'Payments & Monetization', name: 'Subscription Tiers (Free/Pro/Elite)', desc: 'Feature gating based on user plan — Free (basic), Pro (advanced features), Elite (everything + priority)', status: 'not_started' },
  { category: 'Payments & Monetization', name: 'Web-to-App Pro Upgrade Flow', desc: 'In-app screen directing users to replab-fitness.com to subscribe via Stripe — avoids Apple\'s 15-30% cut', status: 'not_started' },

  // AI Features
  { category: 'AI Features (Claude API)', name: 'AI Workout Generator', desc: 'Generate personalized workouts based on user goals, experience, equipment, and PR history using Claude API', status: 'not_started' },
  { category: 'AI Features (Claude API)', name: 'AI Help Chatbot', desc: 'In-app chatbot that answers questions about how to use the app, exercise form, and workout advice', status: 'not_started' },

  // Legal & Compliance
  { category: 'Legal & Compliance', name: 'Terms of Service', desc: 'Required by app stores and payment processors', status: 'not_started' },
  { category: 'Legal & Compliance', name: 'Privacy Policy', desc: 'Required by law (GDPR, CCPA) — must explain all data collection', status: 'not_started' },
  { category: 'Legal & Compliance', name: 'Cookie Consent Banner', desc: 'Required in EU for any tracking/analytics', status: 'not_started' },
  { category: 'Legal & Compliance', name: 'Account Deletion', desc: 'Required by Apple App Store — let users delete their own account', status: 'not_started' },
  { category: 'Legal & Compliance', name: 'Data Export', desc: 'Let users download their data (GDPR right to portability)', status: 'not_started' },

  // Security
  { category: 'Security', name: 'Rate Limiting', desc: 'Prevent brute force login attempts and API abuse', status: 'not_started' },
  { category: 'Security', name: 'Input Sanitization', desc: 'Protect against XSS in admin dashboard and user-submitted content', status: 'not_started' },
  { category: 'Security', name: 'Password Strength Requirements', desc: 'Enforce minimum length, complexity on signup', status: 'not_started' },

  // App Store
  { category: 'App Store Submission', name: 'App Store Screenshots', desc: 'Required screenshots for App Store listing', status: 'not_started' },
  { category: 'App Store Submission', name: 'App Icon (1024x1024)', desc: 'High-res icon for App Store', status: 'not_started' },
  { category: 'App Store Submission', name: 'App Store Description & Keywords', desc: 'ASO (App Store Optimization) for discoverability', status: 'not_started' },
  { category: 'App Store Submission', name: 'Age Rating Declaration', desc: 'Self-declare content rating for App Store', status: 'not_started' },
  { category: 'App Store Submission', name: 'App Review Guidelines Compliance', desc: 'Ensure app meets all Apple review requirements', status: 'not_started' },

  // Infrastructure
  { category: 'Infrastructure & Scale', name: 'Database Backups', desc: 'Render free tier has no auto-backup — need paid or manual backups', status: 'not_started' },
  { category: 'Infrastructure & Scale', name: 'Paid Render Tier', desc: 'Free tier sleeps after inactivity — paid stays up 24/7', status: 'not_started' },
  { category: 'Infrastructure & Scale', name: 'CDN for Static Assets', desc: 'Faster load times globally via CloudFront or similar', status: 'not_started' },
  { category: 'Infrastructure & Scale', name: 'Error Monitoring (Sentry)', desc: 'Production error tracking with alerts and stack traces', status: 'not_started' },

  // User Experience
  { category: 'User Experience', name: 'Push Notifications', desc: 'Workout reminders, streak warnings, rest day suggestions', status: 'not_started' },
  { category: 'User Experience', name: 'Email Flows', desc: 'Workout summaries, weekly reports, re-engagement emails for inactive users', status: 'not_started' },
  { category: 'User Experience', name: 'Onboarding Tutorial', desc: 'Guide new users through creating their first workout', status: 'not_started' },
  { category: 'User Experience', name: 'App Rating Prompt', desc: 'Ask happy users to rate on App Store after completing workouts', status: 'not_started' },

  // Analytics & Growth
  { category: 'Analytics & Growth', name: 'Google Analytics / Mixpanel', desc: 'Detailed user behavior tracking beyond the admin dashboard', status: 'not_started' },
  { category: 'Analytics & Growth', name: 'A/B Testing Framework', desc: 'Test different onboarding flows, pricing pages, and UI variants', status: 'not_started' },
  { category: 'Analytics & Growth', name: 'Referral Program', desc: 'Reward users for inviting friends with credits or free months', status: 'not_started' },

  // Optional
  { category: 'Optional', name: 'Apple In-App Purchases', desc: 'Native iOS IAP for in-app subscriptions — Apple takes 15-30%. Optional if using web-only Stripe payments and directing users to replab-fitness.com', status: 'not_started' },
  { category: 'Optional', name: 'Receipt Validation', desc: 'Verify App Store receipts server-side to prevent fraud — only needed if using Apple IAP', status: 'not_started' },
  { category: 'Optional', name: 'Google Play Billing', desc: 'Native Android IAP if an Android app is built — Google takes 15-30%', status: 'not_started' },
];

router.get('/builds', adminAuth, async (req, res) => {
  // Load statuses from DB (override defaults)
  let savedStatuses = {};
  try {
    const saved = await db.getAdminSetting('build_statuses');
    if (saved) savedStatuses = JSON.parse(saved);
  } catch {}

  const builds = PENDING_BUILDS.map(b => ({
    ...b,
    status: savedStatuses[b.name] || b.status,
  }));

  const total = builds.length;
  const completed = builds.filter(b => b.status === 'completed').length;
  const inProgress = builds.filter(b => b.status === 'in_progress').length;
  const notStarted = builds.filter(b => b.status === 'not_started').length;
  const pct = total > 0 ? Math.round((completed / total) * 100) : 0;

  // Group by category
  const categories = [];
  const seen = new Set();
  for (const b of builds) {
    if (!seen.has(b.category)) {
      seen.add(b.category);
      categories.push(b.category);
    }
  }

  function statusBadge(status) {
    if (status === 'completed') return '<span style="background:rgba(34,197,94,0.15);color:#4ade80;padding:3px 10px;border-radius:6px;font-size:11px;font-weight:600;">Done</span>';
    if (status === 'in_progress') return '<span style="background:rgba(59,130,246,0.15);color:#60a5fa;padding:3px 10px;border-radius:6px;font-size:11px;font-weight:600;">In Progress</span>';
    return '<span style="background:rgba(255,255,255,0.06);color:rgba(255,255,255,0.35);padding:3px 10px;border-radius:6px;font-size:11px;font-weight:600;">Not Started</span>';
  }

  function statusSelect(name, current) {
    const opts = ['not_started', 'in_progress', 'completed'];
    const labels = { not_started: 'Not Started', in_progress: 'In Progress', completed: 'Completed' };
    return '<form method="POST" action="/admin/builds/update" style="display:inline;">'
      + '<input type="hidden" name="name" value="' + name.replace(/"/g, '&quot;') + '" />'
      + '<select name="status" aria-label="Update build status for ' + name.replace(/"/g, '&quot;') + '" onchange="this.form.submit()" style="font-size:11px;padding:4px 8px;border-radius:6px;border:1px solid rgba(255,255,255,0.1);background:#111;color:#fff;font-family:inherit;cursor:pointer;outline:none;">'
      + opts.map(o => '<option value="' + o + '"' + (o === current ? ' selected' : '') + ' style="background:#111;color:#fff;">' + labels[o] + '</option>').join('')
      + '</select></form>';
  }

  const sections = categories.map(cat => {
    const items = builds.filter(b => b.category === cat);
    const rows = items.map(b => `<tr>
      <td style="font-weight:600;">${b.name}</td>
      <td style="color:rgba(255,255,255,0.5);font-size:12px;max-width:350px;">${b.desc}</td>
      <td>${statusBadge(b.status)}</td>
      <td>${statusSelect(b.name, b.status)}</td>
    </tr>`).join('');
    return `
      <h3 style="font-size:14px;font-weight:700;margin:24px 0 10px;color:rgba(255,255,255,0.6);">${cat}</h3>
      <div class="glass table-wrap" style="border-radius:16px;margin-bottom:8px;">
      <table>
        <thead><tr><th>Feature</th><th>Description</th><th>Status</th><th>Update</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      </div>`;
  }).join('');

  // Progress bar
  const progressBar = `
    <div class="glass" style="padding:20px 24px;margin-bottom:24px;">
      <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
        <span style="font-size:13px;font-weight:600;color:#fff;">Launch Progress</span>
        <span style="font-size:13px;font-weight:700;color:#4ade80;">${pct}%</span>
      </div>
      <div style="background:rgba(255,255,255,0.08);border-radius:6px;height:10px;overflow:hidden;">
        <div style="background:linear-gradient(135deg,#22c55e,#4ade80);height:100%;width:${pct}%;border-radius:6px;transition:width 0.3s;"></div>
      </div>
    </div>`;

  res.send(adminPage('Pending Builds', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Pending Builds</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>Pending Builds</h2>
    <p>Track features and requirements needed for launch</p>
  </div>
  <div class="stats" style="margin-top:8px;">
    <div class="stat glass">
      <div class="value">${total}</div>
      <div class="label">Total Items</div>
    </div>
    <div class="stat glass">
      <div class="value" style="-webkit-text-fill-color:#4ade80;">${completed}</div>
      <div class="label">Completed</div>
    </div>
    <div class="stat glass">
      <div class="value" style="-webkit-text-fill-color:#60a5fa;">${inProgress}</div>
      <div class="label">In Progress</div>
    </div>
    <div class="stat glass">
      <div class="value" style="-webkit-text-fill-color:rgba(255,255,255,0.35);">${notStarted}</div>
      <div class="label">Not Started</div>
    </div>
  </div>
  ${progressBar}
  ${sections}
  ${helpBlock('Pending Builds is your launch checklist. It tracks every feature, integration, and requirement that needs to be completed before RepLab is ready for a full production launch on the App Store. Each item has a status that you can update using the dropdown: Not Started (gray), In Progress (blue), or Completed (green). Status changes are saved to the database and persist across sessions. The progress bar at the top shows your overall completion percentage. Categories are organized by priority: Payments & Monetization for revenue generation, AI Features for the Claude API-powered workout generator and help chatbot, Legal & Compliance for app store and legal requirements, Security for protecting user data, App Store Submission for Apple requirements, Infrastructure for scaling and reliability, User Experience for engagement features, and Analytics & Growth for marketing tools. Update statuses as you complete each item to track your progress toward launch.')}
  `));
});

router.post('/builds/update', express.urlencoded({ extended: false }), adminAuth, async (req, res) => {
  try {
    let saved = {};
    try {
      const existing = await db.getAdminSetting('build_statuses');
      if (existing) saved = JSON.parse(existing);
    } catch {}
    saved[req.body.name] = req.body.status;
    await db.setAdminSetting('build_statuses', JSON.stringify(saved));
    res.redirect('/admin/builds');
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// AI Usage Tracking
// ============================================================
router.get('/ai-usage', adminAuth, async (req, res) => {
  try {
    const stats = await db.getAIUsageStats();
    const fmt = (cents) => '$' + (cents / 100).toFixed(4);
    const fmtUsd = (cents) => '$' + (cents / 100).toFixed(2);

    const rows = stats.recent.map((r, i) => {
      const name = [r.first_name, r.last_name].filter(Boolean).join(' ') || r.email || 'Unknown';
      const date = new Date(r.created_at).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
      const time = new Date(r.created_at).toLocaleTimeString('en-US', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
      return `<tr>
        <td>${i + 1}</td>
        <td>${esc(name)}</td>
        <td>${r.model || '—'}</td>
        <td>${r.input_tokens?.toLocaleString() || 0}</td>
        <td>${r.output_tokens?.toLocaleString() || 0}</td>
        <td>${fmt(parseFloat(r.cost_cents || 0))}</td>
        <td>${date} <span style="color:#888;">${time} UTC</span></td>
      </tr>`;
    }).join('');

    res.send(adminPage('AI Usage', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / AI Usage</div>
  <div class="header">
    <h1>Admin Dashboard</h1>
    <h2>AI Usage Tracking</h2>
    <p>Claude API usage and costs</p>
  </div>
  <div class="stats" style="margin-top:8px;">
    <div class="stat glass">
      <div class="value">${stats.totalRequests}</div>
      <div class="label">Total Requests</div>
    </div>
    <div class="stat glass">
      <div class="value">${stats.todayRequests}</div>
      <div class="label">Today</div>
    </div>
    <div class="stat glass">
      <div class="value">${stats.monthRequests}</div>
      <div class="label">This Month</div>
    </div>
    <div class="stat glass">
      <div class="value" style="-webkit-text-fill-color:#4ade80;">${fmtUsd(stats.todayCostCents)}</div>
      <div class="label">Cost Today</div>
    </div>
    <div class="stat glass">
      <div class="value" style="-webkit-text-fill-color:#4ade80;">${fmtUsd(stats.monthCostCents)}</div>
      <div class="label">Cost This Month</div>
    </div>
    <div class="stat glass">
      <div class="value" style="-webkit-text-fill-color:#4ade80;">${fmtUsd(stats.totalCostCents)}</div>
      <div class="label">Cost All Time</div>
    </div>
  </div>
  <div class="stats">
    <div class="stat glass">
      <div class="value" style="font-size:20px;">${stats.totalInputTokens.toLocaleString()}</div>
      <div class="label">Total Input Tokens</div>
    </div>
    <div class="stat glass">
      <div class="value" style="font-size:20px;">${stats.totalOutputTokens.toLocaleString()}</div>
      <div class="label">Total Output Tokens</div>
    </div>
  </div>
  <h3 style="font-size:16px;font-weight:700;margin-bottom:12px;color:rgba(255,255,255,0.7);">Recent Requests</h3>
  <div class="glass table-wrap" style="border-radius:16px;">
  <table>
    <thead><tr><th>#</th><th>User</th><th>Model</th><th>Input Tokens</th><th>Output Tokens</th><th>Cost</th><th>Date</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="7" style="text-align:center;color:rgba(255,255,255,0.3);">No AI requests yet</td></tr>'}</tbody>
  </table>
  </div>
  ${helpBlock('AI Usage tracks every request made to the Claude API through the AI Workout Generator. Each request logs the user who made it, the model used (currently Claude Haiku for cost efficiency), the number of input and output tokens consumed, the calculated cost, and the timestamp. Costs are calculated using Anthropic pricing: $0.25 per million input tokens and $1.25 per million output tokens for Haiku. A typical workout generation costs approximately $0.001 (one-tenth of a cent). The stats cards show request counts and costs for today, this month, and all time. Use this page to monitor usage patterns and ensure costs stay within budget. If costs are higher than expected, check if any users are generating an unusually high number of workouts. Consider adding per-user daily limits if needed.')}
    `));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /admin/sync-exercises — pull new exercises from wger.de
router.post('/sync-exercises', adminAuth, async (req, res) => {
  try {
    const result = await syncFromWger();
    res.json(result);
  } catch (err) {
    console.error('Exercise sync error:', err);
    res.status(500).json({ error: 'Sync failed: ' + err.message });
  }
});

// GET /admin/correspondence — Email & SMS template editor
router.get('/correspondence', adminAuth, async (req, res) => {
  try {
    // Load saved templates from DB, fall back to defaults
    const { rows } = await pool.query('SELECT * FROM email_templates ORDER BY name');
    const templates = {};
    for (const r of rows) templates[r.name] = { subject: r.subject, html: r.html, updatedAt: r.updated_at };

    const defaultTemplates = [
      { name: 'welcome', label: 'Welcome Email', desc: 'Sent to new users upon sign up' },
      { name: 'password_reset', label: 'Password Reset', desc: 'Sent when a user requests a password reset' },
      { name: 'admin_signup_notification', label: 'Admin Signup Notification', desc: 'Sent to admin when a new user signs up' },
      { name: 'daily_summary', label: 'Daily Summary', desc: 'Daily analytics email sent to admin' },
    ];

    const cards = defaultTemplates.map(t => {
      const saved = templates[t.name];
      const lastEdited = saved?.updatedAt
        ? new Date(saved.updatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
        : 'Never (using default)';
      return `<a class="card glass" href="/admin/correspondence/${t.name}" style="text-decoration:none;">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <div>
            <div class="card-title" style="font-size:16px;">${t.label}</div>
            <div class="card-desc" style="margin-top:4px;">${t.desc}</div>
          </div>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.4)" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5"/></svg>
        </div>
        <div style="margin-top:12px;font-size:11px;color:rgba(255,255,255,0.3);">Last edited: ${lastEdited}</div>
      </a>`;
    }).join('');

    res.send(adminPage('User Correspondence', `
      <div class="breadcrumb"><a href="/admin">Dashboard</a> / User Correspondence</div>
      <div class="header">
        <h1>User Correspondence</h1>
        <p>Edit the emails and messages sent to users. Changes take effect immediately.</p>
      </div>
      <div class="card-grid">${cards}</div>
      <div style="margin-top:24px;padding:16px 20px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);">
        <p style="font-size:12px;color:rgba(255,255,255,0.3);">
          <strong style="color:rgba(255,255,255,0.5);">Coming soon:</strong> SMS templates for text message notifications.
        </p>
      </div>
    `));
  } catch (err) {
    console.error(err);
    res.status(500).send(adminPage('Error', '<p style="color:#f87171;">Failed to load correspondence settings.</p>'));
  }
});

// GET /admin/correspondence/:name — Edit a specific email template
router.get('/correspondence/:name', adminAuth, async (req, res) => {
  const templateName = req.params.name;
  const labels = {
    welcome: 'Welcome Email',
    password_reset: 'Password Reset',
    admin_signup_notification: 'Admin Signup Notification',
    daily_summary: 'Daily Summary',
  };

  if (!labels[templateName]) {
    return res.redirect('/admin/correspondence');
  }

  // Load saved or use current default
  const { rows } = await pool.query('SELECT * FROM email_templates WHERE name = $1', [templateName]);
  const saved = rows[0];

  // Get defaults from email.js (approximate — show current content)
  const defaults = {
    welcome: { subject: 'Welcome to RepLab!', html: 'Default welcome email template' },
    password_reset: { subject: 'Reset your RepLab password', html: 'Default password reset template' },
    admin_signup_notification: { subject: 'New RepLab Signup', html: 'Default admin notification template' },
    daily_summary: { subject: 'RepLab Daily Summary', html: 'Default daily summary template' },
  };

  const current = saved || defaults[templateName];
  const msg = req.query.msg || '';

  res.send(adminPage(`Edit — ${labels[templateName]}`, `
    <div class="breadcrumb"><a href="/admin">Dashboard</a> / <a href="/admin/correspondence">Correspondence</a> / ${labels[templateName]}</div>
    <div class="header">
      <h1>${labels[templateName]}</h1>
      <p>Edit the subject line and HTML body. Use {{firstName}}, {{email}}, {{resetUrl}} as placeholders.</p>
    </div>
    ${msg ? `<div class="glass" style="padding:12px 16px;border-left:3px solid #22c55e;margin-bottom:20px;"><p style="color:#4ade80;font-size:13px;">${esc(msg)}</p></div>` : ''}
    <form method="POST" action="/admin/correspondence/${templateName}">
      <div class="glass" style="padding:24px;border-radius:16px;">
        <div style="margin-bottom:16px;">
          <label for="admin-corr-subject">Subject Line</label>
          <input type="text" id="admin-corr-subject" name="subject" value="${esc(current.subject)}" required
            style="width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:15px;font-family:inherit;outline:none;box-sizing:border-box;" />
        </div>
        <div style="margin-bottom:16px;">
          <label for="admin-corr-html">HTML Body</label>
          <textarea id="admin-corr-html" name="html" required rows="18"
            style="width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:13px;font-family:'Space Mono',monospace;outline:none;resize:vertical;line-height:1.6;box-sizing:border-box;">${esc(current.html)}</textarea>
        </div>
        <div style="display:flex;gap:8px;">
          <button type="submit" class="btn" style="margin:0;">Save Template</button>
          <a href="/admin/correspondence" class="btn-ghost" style="margin:0;text-align:center;">Cancel</a>
        </div>
      </div>
    </form>
  `));
});

// POST /admin/correspondence/:name — Save email template
router.post('/correspondence/:name', adminAuth, express.urlencoded({ extended: false }), async (req, res) => {
  const templateName = req.params.name;
  const { subject, html } = req.body;

  if (!subject || !html) {
    return res.redirect(`/admin/correspondence/${templateName}?msg=Subject+and+body+are+required`);
  }

  try {
    const { rows: existing } = await pool.query('SELECT id FROM email_templates WHERE name = $1', [templateName]);
    if (existing.length > 0) {
      await pool.query(
        'UPDATE email_templates SET subject = $1, html = $2, updated_at = NOW() WHERE name = $3',
        [subject, html, templateName]
      );
    } else {
      await pool.query(
        'INSERT INTO email_templates (name, subject, html) VALUES ($1, $2, $3)',
        [templateName, subject, html]
      );
    }
    res.redirect(`/admin/correspondence/${templateName}?msg=Template+saved+successfully`);
  } catch (err) {
    console.error(err);
    res.redirect(`/admin/correspondence/${templateName}?msg=Failed+to+save+template`);
  }
});

// GET /admin/workout-manager — Workout manager home
router.get('/workout-manager', adminAuth, (req, res) => {
  res.send(adminPage('Workout Manager', `
    <div class="breadcrumb"><a href="/admin">Dashboard</a> / Workout Manager</div>
    <div class="header">
      <h1>Workout Manager</h1>
      <p>Create and manage workouts in the Browse Workout Library. Changes are visible to all users.</p>
    </div>
    <div class="glass" style="padding:16px 20px;margin-bottom:24px;border-left:3px solid #ef4444;">
      <p style="font-size:13px;color:rgba(255,255,255,0.6);line-height:1.6;">Workouts created here will appear in the <strong style="color:#ef4444;">Browse Workout Library</strong> for all users.</p>
    </div>
    <div class="card-grid">
      <a class="card glass" href="/admin/workout-manager/create">
        <div class="card-icon">${ICONS.plus}</div>
        <div class="card-title">Create a Workout</div>
        <div class="card-desc">Build a new workout from scratch. Add exercises, sets, reps, and weights.</div>
      </a>
      <a class="card glass" href="/admin/workout-manager/workouts">
        <div class="card-icon">${ICONS.clipboardList}</div>
        <div class="card-title">View Current Workouts</div>
        <div class="card-desc">Browse and manage existing programs and workouts in the library.</div>
      </a>
    </div>
  `));
});

// Admin workout manager API endpoints
router.get('/workout-manager/api/exercises', adminAuth, async (req, res) => {
  try {
    const exercises = await db.getExercises(null, { search: req.query.q, limit: 20 });
    res.json(exercises);
  } catch (err) { res.status(500).json({ error: 'Failed' }); }
});

router.get('/workout-manager/api/muscle-groups', adminAuth, async (req, res) => {
  try {
    const groups = await db.getMuscleGroups();
    res.json(groups);
  } catch (err) { res.status(500).json({ error: 'Failed' }); }
});

router.post('/workout-manager/api/exercises', adminAuth, express.json(), validateBody(staffCreateExerciseBody), async (req, res) => {
  try {
    const { name, muscleGroup } = req.body;
    if (!name || !muscleGroup) return res.status(400).json({ error: 'Name and muscle group required' });
    // Admin exercises go into master library (is_custom = false, created_by = null)
    const existing = await db.findExerciseByName(name.trim(), null);
    if (existing) return res.json(existing);
    const { rows } = await pool.query(
      'INSERT INTO exercises (name, muscle_group, tags, is_custom, created_by) VALUES ($1, $2, $3, FALSE, NULL) RETURNING *',
      [name.trim(), muscleGroup, []]
    );
    const e = rows[0];
    res.status(201).json({ id: e.id, name: e.name, muscle: e.muscle_group, tags: e.tags || [], isCustom: false, createdBy: null });
  } catch (err) { res.status(500).json({ error: 'Failed' }); }
});

router.post('/workout-manager/api/programs', adminAuth, express.json(), validateBody(staffCreateProgramBody), async (req, res) => {
  try {
    const { name, description } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'Program name is required' });
    const { rows: [program] } = await pool.query(
      'INSERT INTO programs (user_id, name, description) VALUES (NULL, $1, $2) RETURNING id, name',
      [name.trim(), description?.trim() || '']
    );
    res.status(201).json(program);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Program already exists' });
    res.status(500).json({ error: 'Failed' });
  }
});

// GET /admin/workout-manager/create — Create workout (mirrors trainer)
router.get('/workout-manager/create', adminAuth, async (req, res) => {
  const msg = req.query.msg || '';
  const error = req.query.error || '';
  const { rows: programs } = await pool.query('SELECT id, name FROM programs WHERE user_id IS NULL ORDER BY name');
  const muscleGroups = await db.getMuscleGroups();

  // Reuse the same page structure as trainer, but with admin API paths
  const apiBase = '/admin/workout-manager/api';

  res.send(adminPage('Create a Workout', `
    <div class="breadcrumb"><a href="/admin">Dashboard</a> / <a href="/admin/workout-manager">Workout Manager</a> / Create</div>
    <div class="header">
      <h1>Create a Workout</h1>
      <p>Add exercises, sets, reps, and weights. This workout will be added to the Browse Workout Library.</p>
    </div>
    ${msg ? '<div class="glass" style="padding:12px 16px;border-left:3px solid #22c55e;margin-bottom:20px;"><p style="color:#4ade80;font-size:13px;">' + esc(msg) + '</p></div>' : ''}
    ${error ? '<div class="glass" style="padding:12px 16px;border-left:3px solid #ef4444;margin-bottom:20px;"><p style="color:#f87171;font-size:13px;">' + esc(error) + '</p></div>' : ''}
    <form method="POST" action="/admin/workout-manager/create" id="workout-form">
      <div class="glass" style="padding:24px;border-radius:16px;margin-bottom:20px;overflow:visible;">
        <div style="display:flex;gap:16px;flex-wrap:wrap;">
          <div style="flex:1;min-width:200px;">
            <label for="admin-cw-workout-name">Workout Name</label>
            <input type="text" id="admin-cw-workout-name" name="workoutName" placeholder="e.g. Upper Body A" required style="width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:15px;font-family:inherit;outline:none;box-sizing:border-box;" />
          </div>
          <div style="flex:1;min-width:200px;">
            <label for="program-btn">Program</label>
            <input type="hidden" name="programId" id="program-value" value="" />
            <button type="button" id="program-btn" onclick="toggleProgramDropdown()" style="width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:rgba(255,255,255,0.5);font-size:15px;font-family:inherit;outline:none;box-sizing:border-box;text-align:left;cursor:pointer;display:flex;justify-content:space-between;align-items:center;">
              <span id="program-label">— No Program —</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="opacity:0.4;"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
            </button>
          </div>

        </div>
        <div style="margin-top:16px;">
          <label for="admin-cw-description">Description <span style="color:rgba(255,255,255,0.2);">(optional)</span></label>
          <input type="text" id="admin-cw-description" name="description" placeholder="e.g. Chest, Shoulders, Triceps" style="width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:15px;font-family:inherit;outline:none;box-sizing:border-box;" />
        </div>
      </div>
      <div id="exercises-container"></div>
      <div style="display:flex;gap:8px;margin-bottom:20px;">
        <button type="button" onclick="addExercise()" class="btn-ghost" style="flex:1;text-align:center;padding:14px;margin:0;">+ Add Exercise</button>
        <button type="button" onclick="addSectionHeader()" class="btn-ghost" style="flex:1;text-align:center;padding:14px;margin:0;border-color:rgba(255,255,255,0.15);">+ Add Section Header</button>
      </div>
      <button type="submit" class="btn" style="width:100%;padding:14px;font-size:15px;margin:0;">Save Workout</button>
    </form>

    <!-- Program Picker Modal (outside form to avoid stacking context issues) -->
    <div id="program-dropdown" style="display:none;position:fixed;inset:0;z-index:9998;align-items:center;justify-content:center;background:rgba(0,0,0,0.6);" onclick="if(event.target===this)this.style.display='none'">
      <div style="padding:20px;max-width:400px;width:90%;border-radius:16px;max-height:70vh;display:flex;flex-direction:column;background:rgba(25,25,25,0.98);border:1px solid rgba(255,255,255,0.1);box-shadow:0 20px 60px rgba(0,0,0,0.8);">
        <h3 style="font-size:15px;font-weight:700;color:#fff;margin-bottom:12px;">Select Program</h3>
        <div style="overflow-y:auto;flex:1;padding:4px 0;">
          <button type="button" onclick="selectProgram('','— No Program —')" style="width:100%;text-align:left;padding:12px 14px;border:none;background:none;color:rgba(255,255,255,0.5);font-size:14px;cursor:pointer;font-family:inherit;border-radius:8px;border-bottom:1px solid rgba(255,255,255,0.05);" onmouseover="this.style.background='rgba(255,255,255,0.08)'" onmouseout="this.style.background='none'">— No Program —</button>
          ${programs.map(p => '<button type="button" onclick="selectProgram(\'' + p.id + '\',\'' + esc(p.name).replace(/'/g, "\\'") + '\')" style="width:100%;text-align:left;padding:12px 14px;border:none;background:none;color:#fff;font-size:14px;cursor:pointer;font-family:inherit;border-radius:8px;border-bottom:1px solid rgba(255,255,255,0.05);" onmouseover="this.style.background=\'rgba(255,255,255,0.08)\'" onmouseout="this.style.background=\'none\'">' + esc(p.name) + '</button>').join('')}
          <div style="border-top:1px solid rgba(255,255,255,0.1);margin:8px 0;"></div>
          <button type="button" onclick="document.getElementById('program-dropdown').style.display='none';openNewProgramModal()" style="width:100%;text-align:left;padding:12px 14px;border:none;background:none;color:#ef4444;font-size:14px;cursor:pointer;font-family:inherit;border-radius:8px;font-weight:600;" onmouseover="this.style.background='rgba(239,68,68,0.08)'" onmouseout="this.style.background='none'">+ New Program</button>
        </div>
      </div>
    </div>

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
          <input type="text" id="custom-ex-name" placeholder="e.g. Cable Lateral Raise" style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;box-sizing:border-box;" />
        </div>
        <div style="margin-bottom:16px;"><label for="custom-ex-muscle">Muscle Group</label>
          <select id="custom-ex-muscle" style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:#111;color:#fff;font-size:14px;font-family:inherit;outline:none;box-sizing:border-box;">
            ${muscleGroups.map(g => '<option value="' + esc(g) + '" style="background:#111;color:#fff;">' + esc(g) + '</option>').join('')}
          </select>
        </div>
        <button type="button" onclick="saveCustomExercise()" class="btn" style="margin:0;width:100%;padding:12px;font-size:14px;">Add Exercise</button>
      </div>
    </div>

    <!-- New Program Modal -->
    <div id="new-program-modal" style="display:none;position:fixed;inset:0;z-index:9999;align-items:center;justify-content:center;background:rgba(0,0,0,0.7);" onclick="if(event.target===this)this.style.display='none'">
      <div class="glass" style="padding:24px;max-width:400px;width:90%;border-radius:16px;">
        <h3 style="font-size:16px;font-weight:700;color:#fff;margin-bottom:16px;">Create New Program</h3>
        <div style="margin-bottom:12px;"><label for="new-program-name">Program Name</label>
          <input type="text" id="new-program-name" placeholder="e.g. 4-Week Strength Program" style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;box-sizing:border-box;" />
        </div>
        <div style="margin-bottom:16px;"><label for="new-program-desc">Description <span style="color:rgba(255,255,255,0.2);">(optional)</span></label>
          <input type="text" id="new-program-desc" placeholder="e.g. Progressive overload focused" style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;box-sizing:border-box;" />
        </div>
        <div id="new-program-error" style="display:none;background:rgba(239,68,68,0.15);border:1px solid rgba(239,68,68,0.3);border-radius:10px;padding:10px 14px;font-size:13px;color:#f87171;margin-bottom:12px;text-align:center;"></div>
        <div style="display:flex;gap:8px;">
          <button type="button" onclick="document.getElementById('new-program-modal').style.display='none'" class="btn-ghost" style="margin:0;flex:1;text-align:center;padding:12px;">Cancel</button>
          <button type="button" onclick="saveNewProgram()" class="btn" style="margin:0;flex:1;padding:12px;">Create</button>
        </div>
      </div>
    </div>

    <script>
      function toggleProgramDropdown() { document.getElementById('program-dropdown').style.display = 'flex'; }
      function selectProgram(id, name) { document.getElementById('program-value').value = id; document.getElementById('program-label').textContent = name; document.getElementById('program-btn').style.color = id ? '#fff' : 'rgba(255,255,255,0.5)'; document.getElementById('program-dropdown').style.display = 'none'; }

      function openNewProgramModal() { document.getElementById('new-program-name').value = ''; document.getElementById('new-program-desc').value = ''; document.getElementById('new-program-error').style.display = 'none'; document.getElementById('new-program-modal').style.display = 'flex'; }
      async function saveNewProgram() {
        var name = document.getElementById('new-program-name').value.trim();
        var desc = document.getElementById('new-program-desc').value.trim();
        var errDiv = document.getElementById('new-program-error');
        if (!name) { errDiv.textContent = 'Program name is required'; errDiv.style.display = 'block'; return; }
        errDiv.style.display = 'none';
        try {
          var resp = await fetch('${apiBase}/programs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name, description: desc }) });
          var data = await resp.json();
          if (!resp.ok) { errDiv.textContent = data.error || 'Failed'; errDiv.style.display = 'block'; return; }
          var scrollDiv = document.getElementById('program-dropdown').querySelector('[style*="overflow-y"]');
          var sep = scrollDiv.querySelector('div[style*="border-top"]');
          var btn = document.createElement('button'); btn.type = 'button'; btn.textContent = data.name;
          btn.style.cssText = 'width:100%;text-align:left;padding:12px 14px;border:none;background:none;color:#fff;font-size:14px;cursor:pointer;font-family:inherit;border-radius:8px;border-bottom:1px solid rgba(255,255,255,0.05);';
          btn.onmouseover = function() { this.style.background = 'rgba(255,255,255,0.08)'; }; btn.onmouseout = function() { this.style.background = 'none'; };
          btn.onclick = function() { selectProgram(data.id, data.name); };
          scrollDiv.insertBefore(btn, sep); selectProgram(data.id, data.name);
          document.getElementById('new-program-modal').style.display = 'none';
        } catch (e) { errDiv.textContent = 'Something went wrong'; errDiv.style.display = 'block'; }
      }

      ${exerciseCardScript(apiBase)}

      addExercise();

      // AJAX form submit — stay on page after save
      document.getElementById('workout-form').addEventListener('submit', function(e) {
        e.preventDefault();
        var form = this;
        var submitBtn = form.querySelector('[type="submit"]');
        var origText = submitBtn.textContent;
        submitBtn.textContent = 'Saving...';
        submitBtn.disabled = true;
        fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)) })
          .then(function(resp) {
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
          .catch(function() {
            alert('Failed to save. Please try again.');
          })
          .finally(function() {
            submitBtn.textContent = origText;
            submitBtn.disabled = false;
          });
      });
    </script>
  `));
});

// POST /admin/workout-manager/create — Save workout
router.post('/workout-manager/create', adminAuth, express.urlencoded({ extended: true }), async (req, res) => {
  const { workoutName, description, programId, exercises } = req.body;
  if (!workoutName?.trim()) return res.redirect('/admin/workout-manager/create?error=Workout+name+is+required');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let finalProgramId = programId ? Number(programId) : null;
    if (!finalProgramId) {
      const { rows: existing } = await client.query("SELECT id FROM programs WHERE name = 'Admin Workouts' AND user_id IS NULL");
      if (existing.length > 0) { finalProgramId = existing[0].id; }
      else { const { rows: [p] } = await client.query("INSERT INTO programs (user_id, name) VALUES (NULL, 'Admin Workouts') RETURNING id"); finalProgramId = p.id; }
    }
    const { rows: sortRows } = await client.query('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_sort FROM templates WHERE program_id = $1', [finalProgramId]);
    const { rows: [tmpl] } = await client.query('INSERT INTO templates (user_id, program_id, name, description, is_rest, sort_order) VALUES (NULL, $1, $2, $3, FALSE, $4) RETURNING id', [finalProgramId, workoutName.trim(), description?.trim() || '', sortRows[0].next_sort]);
    if (exercises && typeof exercises === 'object') {
      const exArray = Array.isArray(exercises) ? exercises : Object.values(exercises); let exSort = 0;
      const batchValues = [];
      const batchParams = [];
      let pi = 1;
      for (const ex of exArray) {
        if (!ex?.name?.trim()) continue;
        if (ex.isSectionHeader === '1') {
          batchValues.push(`($${pi}, $${pi+1}, $${pi+2}, $${pi+3}, $${pi+4}, $${pi+5}, $${pi+6}, $${pi+7}, $${pi+8})`);
          batchParams.push(tmpl.id, ex.name.trim(), 'straight', 1, 0, 0, exSort, true, ex.sectionNotes?.trim() || '');
          pi += 9;
          exSort++;
          continue;
        }
        const setType = ex.setType || 'straight';
        const sets = ex.sets ? (Array.isArray(ex.sets) ? ex.sets : Object.values(ex.sets)) : []; let setNum = 1;
        for (const set of sets) {
          if (!set) continue;
          batchValues.push(`($${pi}, $${pi+1}, $${pi+2}, $${pi+3}, $${pi+4}, $${pi+5}, $${pi+6}, $${pi+7}, $${pi+8})`);
          batchParams.push(tmpl.id, ex.name.trim(), setType, setNum++, parseInt(set.reps) || 10, parseInt(set.weight) || 0, exSort, false, '');
          pi += 9;
        }
        exSort++;
      }
      if (batchValues.length > 0) {
        await client.query(
          `INSERT INTO template_exercises (template_id, name, set_type, set_number, planned_reps, suggested_weight, sort_order, is_section_header, section_notes) VALUES ${batchValues.join(', ')}`,
          batchParams
        );
      }
    }
    await client.query('COMMIT');
    res.redirect('/admin/workout-manager/create?msg=Workout+"' + encodeURIComponent(workoutName.trim()) + '"+created+successfully');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error(err);
    res.redirect('/admin/workout-manager/create?error=Failed+to+create+workout');
  } finally {
    client.release();
  }
});

// GET /admin/workout-manager/workouts — View current workouts
// Programs list
router.get('/workout-manager/workouts', adminAuth, async (req, res) => {
  try {
    const { rows: programs } = await pool.query(
      `SELECT p.id, p.name, p.description, p.sort_order,
        (SELECT COUNT(*) FROM templates t WHERE t.program_id = p.id AND t.is_rest = FALSE) AS workout_count,
        (SELECT COUNT(*) FROM templates t WHERE t.program_id = p.id) AS total_days
       FROM programs p WHERE p.user_id IS NULL ORDER BY p.sort_order, p.id`
    );

    const btnStyle = 'display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:6px;background:rgba(255,255,255,0.06);border:none;cursor:pointer;color:rgba(255,255,255,0.4);text-decoration:none;transition:all 0.15s;';
    let content = '';
    if (programs.length === 0) {
      content = '<div class="glass" style="padding:40px;text-align:center;"><p style="color:rgba(255,255,255,0.4);">No programs yet. <a href="/admin/workout-manager/create" style="color:#ef4444;text-decoration:none;font-weight:600;">Create your first workout</a></p></div>';
    } else {
      const thStyle = 'padding:12px 20px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:700;background:rgba(255,255,255,0.04);border-bottom:2px solid rgba(255,255,255,0.08);';
      const rows = programs.map((p, i) => {
        const rowBg = i % 2 === 0 ? 'background:rgba(255,255,255,0.02);' : '';
        const upLink = i > 0 ? '/admin/workout-manager/move-program/' + p.id + '?dir=up' : '';
        const downLink = i < programs.length - 1 ? '/admin/workout-manager/move-program/' + p.id + '?dir=down' : '';
        return '<tr style="' + rowBg + '">' +
          '<td style="padding:10px 12px;border-bottom:1px solid rgba(255,255,255,0.06);text-align:center;white-space:nowrap;">' +
            (upLink ? '<a href="' + upLink + '" style="' + btnStyle + '" onmouseover="this.style.color=\'#fff\';this.style.background=\'rgba(255,255,255,0.12)\'" onmouseout="this.style.color=\'rgba(255,255,255,0.4)\';this.style.background=\'rgba(255,255,255,0.06)\'"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M4.5 15.75l7.5-7.5 7.5 7.5"/></svg></a>' : '<span style="' + btnStyle + 'opacity:0.2;cursor:default;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M4.5 15.75l7.5-7.5 7.5 7.5"/></svg></span>') +
            (downLink ? '<a href="' + downLink + '" style="' + btnStyle + 'margin-left:2px;" onmouseover="this.style.color=\'#fff\';this.style.background=\'rgba(255,255,255,0.12)\'" onmouseout="this.style.color=\'rgba(255,255,255,0.4)\';this.style.background=\'rgba(255,255,255,0.06)\'"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg></a>' : '<span style="' + btnStyle + 'margin-left:2px;opacity:0.2;cursor:default;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg></span>') +
          '</td>' +
          '<td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);"><a href="/admin/workout-manager/program/' + p.id + '" style="color:#fff;text-decoration:none;font-weight:700;font-size:15px;" onmouseover="this.style.color=\'#ef4444\'" onmouseout="this.style.color=\'#fff\'">' + esc(p.name) + '</a></td>' +
          '<td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.5);font-size:13px;">' + (p.description ? esc(p.description) : '<span style="color:rgba(255,255,255,0.2);">—</span>') + '</td>' +
          '<td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);">' +
            '<span style="padding:4px 10px;border-radius:6px;background:rgba(239,68,68,0.1);font-size:11px;color:#ef4444;font-weight:700;">' + p.workout_count + ' workouts</span>' +
            '<span style="padding:4px 10px;border-radius:6px;background:rgba(255,255,255,0.06);font-size:11px;color:rgba(255,255,255,0.5);font-weight:600;margin-left:6px;">' + p.total_days + ' days</span>' +
          '</td>' +
        '</tr>';
      }).join('');
      content = '<div class="glass" style="border-radius:16px;overflow:hidden;"><div class="table-wrap"><table style="width:100%;border-collapse:collapse;"><thead><tr>' +
        '<th style="' + thStyle + 'width:70px;">Order</th>' +
        '<th style="' + thStyle + '">Program</th>' +
        '<th style="' + thStyle + '">Description</th>' +
        '<th style="' + thStyle + '">Workouts</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div></div>';
    }

    res.send(adminPage('View Current Workouts', `
      <div class="breadcrumb"><a href="/admin">Dashboard</a> / <a href="/admin/workout-manager">Workout Manager</a> / Programs</div>
      <div class="header">
        <h1>Programs</h1>
        <p>${programs.length} program${programs.length !== 1 ? 's' : ''} in the Browse Workout Library &middot; Drag to reorder</p>
      </div>
      <a href="/admin/workout-manager/create" class="btn" style="margin-bottom:24px;">+ Create New Workout</a>
      ${req.query.msg ? '<div class="glass" style="padding:12px 16px;border-left:3px solid #22c55e;margin-bottom:20px;"><p style="color:#4ade80;font-size:13px;">' + esc(req.query.msg) + '</p></div>' : ''}
      ${content}
    `));
  } catch (err) { console.error(err); res.status(500).send(adminPage('Error', '<p style="color:#f87171;">Failed to load programs.</p>')); }
});

// Workouts within a program
router.get('/workout-manager/program/:id', adminAuth, async (req, res) => {
  const programId = Number(req.params.id);
  try {
    const { rows: progRows } = await pool.query('SELECT id, name, description FROM programs WHERE id = $1', [programId]);
    if (!progRows[0]) return res.redirect('/admin/workout-manager/workouts');
    const program = progRows[0];

    const { rows: templates } = await pool.query(
      'SELECT t.id, t.name, t.description, t.is_rest, t.sort_order, (SELECT COUNT(*) FROM template_exercises te WHERE te.template_id = t.id) AS exercise_count FROM templates t WHERE t.program_id = $1 ORDER BY t.sort_order',
      [programId]
    );

    const btnStyle = 'display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:6px;background:rgba(255,255,255,0.06);border:none;cursor:pointer;color:rgba(255,255,255,0.4);text-decoration:none;transition:all 0.15s;';
    const rows = templates.map((t, i) => {
      const rowBg = i % 2 === 0 ? 'background:rgba(255,255,255,0.02);' : '';
      const upLink = i > 0 ? '/admin/workout-manager/move/' + t.id + '?dir=up&programId=' + programId : '';
      const downLink = i < templates.length - 1 ? '/admin/workout-manager/move/' + t.id + '?dir=down&programId=' + programId : '';
      const orderBtns =
        '<td style="padding:10px 8px;border-bottom:1px solid rgba(255,255,255,0.06);text-align:center;white-space:nowrap;">' +
          (upLink ? '<a href="' + upLink + '" style="' + btnStyle + '" onmouseover="this.style.color=\'#fff\';this.style.background=\'rgba(255,255,255,0.12)\'" onmouseout="this.style.color=\'rgba(255,255,255,0.4)\';this.style.background=\'rgba(255,255,255,0.06)\'"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M4.5 15.75l7.5-7.5 7.5 7.5"/></svg></a>' : '<span style="' + btnStyle + 'opacity:0.2;cursor:default;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M4.5 15.75l7.5-7.5 7.5 7.5"/></svg></span>') +
          (downLink ? '<a href="' + downLink + '" style="' + btnStyle + 'margin-left:2px;" onmouseover="this.style.color=\'#fff\';this.style.background=\'rgba(255,255,255,0.12)\'" onmouseout="this.style.color=\'rgba(255,255,255,0.4)\';this.style.background=\'rgba(255,255,255,0.06)\'"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg></a>' : '<span style="' + btnStyle + 'margin-left:2px;opacity:0.2;cursor:default;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg></span>') +
        '</td>';
      if (t.is_rest) {
        return '<tr style="' + rowBg + '">' + orderBtns + '<td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.3);font-style:italic;">Rest Day</td><td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.2);">—</td><td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.2);">—</td><td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);"></td></tr>';
      }
      return '<tr style="' + rowBg + '">' + orderBtns +
        '<td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);font-weight:600;color:#fff;">' + esc(t.name) + '</td>' +
        '<td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.5);font-size:13px;">' + (t.description ? esc(t.description) : '<span style="color:rgba(255,255,255,0.2);">—</span>') + '</td>' +
        '<td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);"><span style="padding:4px 10px;border-radius:6px;background:rgba(255,255,255,0.06);font-size:12px;color:rgba(255,255,255,0.6);font-weight:600;">' + t.exercise_count + ' exercises</span></td>' +
        '<td style="padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.06);text-align:right;white-space:nowrap;">' +
          '<a href="/admin/workout-manager/edit/' + t.id + '" style="color:#ef4444;text-decoration:none;font-size:11px;font-weight:600;padding:6px 10px;border-radius:7px;border:1px solid rgba(239,68,68,0.3);margin-right:4px;" onmouseover="this.style.background=\'rgba(239,68,68,0.1)\'" onmouseout="this.style.background=\'none\'">Edit</a>' +
          '<a href="/admin/workout-manager/copy/' + t.id + '?programId=' + programId + '" style="color:rgba(255,255,255,0.5);text-decoration:none;font-size:11px;font-weight:600;padding:6px 10px;border-radius:7px;border:1px solid rgba(255,255,255,0.1);margin-right:4px;" onmouseover="this.style.color=\'#3b82f6\';this.style.borderColor=\'rgba(59,130,246,0.3)\';this.style.background=\'rgba(59,130,246,0.08)\'" onmouseout="this.style.color=\'rgba(255,255,255,0.5)\';this.style.borderColor=\'rgba(255,255,255,0.1)\';this.style.background=\'none\'">Copy</a>' +
          '<a href="/admin/workout-manager/delete/' + t.id + '?programId=' + programId + '" onclick="return confirm(\'Delete this workout and all its exercises? This cannot be undone.\')" style="color:rgba(255,255,255,0.3);text-decoration:none;font-size:11px;font-weight:600;padding:6px 10px;border-radius:7px;border:1px solid rgba(255,255,255,0.08);" onmouseover="this.style.color=\'#ef4444\';this.style.borderColor=\'rgba(239,68,68,0.3)\';this.style.background=\'rgba(239,68,68,0.08)\'" onmouseout="this.style.color=\'rgba(255,255,255,0.3)\';this.style.borderColor=\'rgba(255,255,255,0.08)\';this.style.background=\'none\'">Delete</a>' +
        '</td></tr>';
    }).join('');

    const nonRest = templates.filter(t => !t.is_rest).length;
    const thStyle = 'padding:12px 20px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:700;background:rgba(255,255,255,0.04);border-bottom:2px solid rgba(255,255,255,0.08);';

    res.send(adminPage('Program — ' + program.name, `
      <div class="breadcrumb"><a href="/admin">Dashboard</a> / <a href="/admin/workout-manager">Workout Manager</a> / <a href="/admin/workout-manager/workouts">Programs</a> / ${esc(program.name)}</div>
      <div class="header">
        <h1>${esc(program.name)}</h1>
        <p>${nonRest} workout${nonRest !== 1 ? 's' : ''} &middot; ${templates.length} total days${program.description ? ' &middot; ' + esc(program.description) : ''}</p>
      </div>
      ${req.query.msg ? '<div class="glass" style="padding:12px 16px;border-left:3px solid #22c55e;margin-bottom:20px;"><p style="color:#4ade80;font-size:13px;">' + esc(req.query.msg) + '</p></div>' : ''}
      ${templates.length > 0
        ? '<div class="glass" style="border-radius:16px;overflow:hidden;"><div class="table-wrap"><table style="width:100%;border-collapse:collapse;"><thead><tr><th style="${thStyle}width:70px;">Order</th><th style="${thStyle}">Workout</th><th style="${thStyle}">Description</th><th style="${thStyle}">Exercises</th><th style="${thStyle}width:200px;"></th></tr></thead><tbody>' + rows + '</tbody></table></div></div>'
        : '<div class="glass" style="padding:40px;text-align:center;border-radius:16px;"><p style="color:rgba(255,255,255,0.4);">No workouts in this program yet.</p></div>'
      }
    `));
  } catch (err) { console.error(err); res.redirect('/admin/workout-manager/workouts'); }
});

// GET /admin/workout-manager/edit/:id — Edit workout
router.get('/workout-manager/edit/:id', adminAuth, async (req, res) => {
  const templateId = Number(req.params.id);
  const msg = req.query.msg || '';
  const error = req.query.error || '';
  try {
    const { rows: tmplRows } = await pool.query('SELECT t.*, p.name AS program_name FROM templates t LEFT JOIN programs p ON p.id = t.program_id WHERE t.id = $1', [templateId]);
    if (!tmplRows[0]) return res.redirect('/admin/workout-manager/workouts');
    const tmpl = tmplRows[0];
    const { rows: exercises } = await pool.query('SELECT name, set_type, set_number, planned_reps, suggested_weight, sort_order, is_section_header, section_notes FROM template_exercises WHERE template_id = $1 ORDER BY sort_order, set_number', [templateId]);
    const exerciseMap = new Map();
    for (const ex of exercises) {
      if (ex.is_section_header) {
        exerciseMap.set(ex.sort_order, { name: ex.name, isSectionHeader: true, sectionNotes: ex.section_notes || '' });
        continue;
      }
      if (!exerciseMap.has(ex.sort_order)) exerciseMap.set(ex.sort_order, { name: ex.name, setType: ex.set_type || 'straight', sets: [] });
      exerciseMap.get(ex.sort_order).sets.push({ reps: ex.planned_reps, weight: Number(ex.suggested_weight) });
    }
    const exerciseList = [...exerciseMap.values()];
    const { rows: programs } = await pool.query('SELECT id, name FROM programs WHERE user_id IS NULL ORDER BY name');
    const muscleGroups = await db.getMuscleGroups();
    const apiBase = '/admin/workout-manager/api';

    res.send(adminPage('Edit Workout', `
      <div class="breadcrumb"><a href="/admin">Dashboard</a> / <a href="/admin/workout-manager">Workout Manager</a> / <a href="/admin/workout-manager/workouts">Workouts</a> / Edit</div>
      <div class="header">
        <h1>Edit Workout</h1>
        <p>Editing <strong style="color:#fff;">${esc(tmpl.name)}</strong>${tmpl.program_name ? ' in ' + esc(tmpl.program_name) : ''}</p>
      </div>
      ${msg ? '<div class="glass" style="padding:12px 16px;border-left:3px solid #22c55e;margin-bottom:20px;"><p style="color:#4ade80;font-size:13px;">' + esc(msg) + '</p></div>' : ''}
      ${error ? '<div class="glass" style="padding:12px 16px;border-left:3px solid #ef4444;margin-bottom:20px;"><p style="color:#f87171;font-size:13px;">' + esc(error) + '</p></div>' : ''}
      <form method="POST" action="/admin/workout-manager/edit/${templateId}">
        <div class="glass" style="padding:24px;border-radius:16px;margin-bottom:20px;overflow:visible;">
          <div style="display:flex;gap:16px;flex-wrap:wrap;">
            <div style="flex:1;min-width:200px;">
              <label for="admin-ew-workout-name">Workout Name</label>
              <input type="text" id="admin-ew-workout-name" name="workoutName" value="${esc(tmpl.name)}" required style="width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:15px;font-family:inherit;outline:none;box-sizing:border-box;" />
            </div>
            <div style="flex:1;min-width:200px;">
              <label for="program-btn">Program</label>
              <input type="hidden" name="programId" id="program-value" value="${tmpl.program_id || ''}" />
              <button type="button" id="program-btn" onclick="toggleProgramDropdown()" style="width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:${tmpl.program_id ? '#fff' : 'rgba(255,255,255,0.5)'};font-size:15px;font-family:inherit;outline:none;box-sizing:border-box;text-align:left;cursor:pointer;display:flex;justify-content:space-between;align-items:center;">
                <span id="program-label">${tmpl.program_name ? esc(tmpl.program_name) : '— No Program —'}</span>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="opacity:0.4;"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
              </button>
            </div>
          </div>
          <div style="margin-top:16px;">
            <label for="admin-ew-description">Description <span style="color:rgba(255,255,255,0.2);">(optional)</span></label>
            <input type="text" id="admin-ew-description" name="description" value="${esc(tmpl.description || '')}" style="width:100%;padding:12px 16px;border-radius:12px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:15px;font-family:inherit;outline:none;box-sizing:border-box;" />
          </div>
        </div>
        <div id="exercises-container"></div>
        <div style="display:flex;gap:8px;margin-bottom:20px;">
          <button type="button" onclick="addExercise()" class="btn-ghost" style="flex:1;text-align:center;padding:14px;margin:0;">+ Add Exercise</button>
          <button type="button" onclick="addSectionHeader()" class="btn-ghost" style="flex:1;text-align:center;padding:14px;margin:0;border-color:rgba(255,255,255,0.15);">+ Add Section Header</button>
        </div>
        <div style="display:flex;gap:8px;">
          <button type="submit" class="btn" style="flex:1;padding:14px;font-size:15px;margin:0;">Save Changes</button>
          <a href="/admin/workout-manager/workouts" class="btn-ghost" style="flex:none;padding:14px 24px;margin:0;text-align:center;">Cancel</a>
        </div>
      </form>

      <!-- Program Picker Modal for Edit page -->
      <div id="program-dropdown" style="display:none;position:fixed;inset:0;z-index:9998;align-items:center;justify-content:center;background:rgba(0,0,0,0.6);" onclick="if(event.target===this)this.style.display='none'">
        <div style="padding:20px;max-width:400px;width:90%;border-radius:16px;max-height:70vh;display:flex;flex-direction:column;background:rgba(25,25,25,0.98);border:1px solid rgba(255,255,255,0.1);box-shadow:0 20px 60px rgba(0,0,0,0.8);">
          <h3 style="font-size:15px;font-weight:700;color:#fff;margin-bottom:12px;">Select Program</h3>
          <div style="overflow-y:auto;flex:1;padding:4px 0;">
            ${programs.map(p => '<button type="button" onclick="selectProgram(\'' + p.id + '\',\'' + esc(p.name).replace(/'/g, "\\'") + '\')" style="width:100%;text-align:left;padding:12px 14px;border:none;background:none;color:#fff;font-size:14px;cursor:pointer;font-family:inherit;border-radius:8px;border-bottom:1px solid rgba(255,255,255,0.05);" onmouseover="this.style.background=\'rgba(255,255,255,0.08)\'" onmouseout="this.style.background=\'none\'">' + esc(p.name) + '</button>').join('')}
          </div>
        </div>
      </div>

      <!-- Set Type Picker Modal for Edit page -->
      <div id="settype-modal" style="display:none;position:fixed;inset:0;z-index:9998;align-items:center;justify-content:center;background:rgba(0,0,0,0.6);" onclick="if(event.target===this)this.style.display='none'">
        <div style="padding:16px;max-width:300px;width:85%;border-radius:16px;background:rgba(25,25,25,0.98);border:1px solid rgba(255,255,255,0.1);box-shadow:0 20px 60px rgba(0,0,0,0.8);">
          <h3 style="font-size:14px;font-weight:700;color:#fff;margin-bottom:12px;">Set Type</h3>
          <div id="settype-options"></div>
        </div>
      </div>

      <!-- Custom Exercise Modal for Edit page -->
      <div id="custom-ex-modal" style="display:none;position:fixed;inset:0;z-index:9999;align-items:center;justify-content:center;background:rgba(0,0,0,0.7);" onclick="if(event.target===this)this.style.display='none'">
        <div class="glass" style="padding:24px;max-width:400px;width:90%;border-radius:16px;">
          <h3 style="font-size:16px;font-weight:700;color:#fff;margin-bottom:16px;">Add Custom Exercise</h3>
          <div style="margin-bottom:12px;"><label for="custom-ex-name">Exercise Name</label>
            <input type="text" id="custom-ex-name" placeholder="e.g. Cable Lateral Raise" style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;box-sizing:border-box;" />
          </div>
          <div style="margin-bottom:16px;"><label for="custom-ex-muscle">Muscle Group</label>
            <select id="custom-ex-muscle" style="width:100%;padding:10px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;box-sizing:border-box;">
              ${muscleGroups.map(g => '<option value="' + esc(g) + '">' + esc(g) + '</option>').join('')}
            </select>
          </div>
          <button type="button" onclick="saveCustomExercise()" class="btn" style="margin:0;width:100%;padding:12px;font-size:14px;">Add Exercise</button>
        </div>
      </div>
      <script>
        var EXISTING = ${JSON.stringify(exerciseList)};

        function toggleProgramDropdown() { document.getElementById('program-dropdown').style.display = 'flex'; }
        function selectProgram(id, name) { document.getElementById('program-value').value = id; document.getElementById('program-label').textContent = name; document.getElementById('program-btn').style.color = id ? '#fff' : 'rgba(255,255,255,0.5)'; document.getElementById('program-dropdown').style.display = 'none'; }

        ${exerciseCardScript(apiBase)}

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
    `));
  } catch (err) { console.error(err); res.redirect('/admin/workout-manager/workouts'); }
});

// POST /admin/workout-manager/edit/:id — Save edited workout
router.post('/workout-manager/edit/:id', adminAuth, express.urlencoded({ extended: true }), async (req, res) => {
  const templateId = Number(req.params.id);
  const { workoutName, description, programId, exercises } = req.body;
  if (!workoutName?.trim()) return res.redirect('/admin/workout-manager/edit/' + templateId + '?error=Name+is+required');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE templates SET name = $1, description = $2, program_id = $3 WHERE id = $4', [workoutName.trim(), description?.trim() || '', programId ? Number(programId) : null, templateId]);
    // Linked naming: the new name shows on every dated day of this workout.
    await clearDayNamesForTemplate(client, templateId);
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
          exSort++;
          continue;
        }
        const setType = ex.setType || 'straight';
        const sets = ex.sets ? (Array.isArray(ex.sets) ? ex.sets : Object.values(ex.sets)) : [];
        let setNum = 1;
        for (const set of sets) { if (!set) continue; await client.query('INSERT INTO template_exercises (template_id, name, set_type, set_number, planned_reps, suggested_weight, sort_order) VALUES ($1, $2, $3, $4, $5, $6, $7)', [templateId, ex.name.trim(), setType, setNum++, parseInt(set.reps) || 10, parseInt(set.weight) || 0, exSort]); }
        exSort++;
      }
    }
    await client.query('COMMIT');
    res.redirect('/admin/workout-manager/edit/' + templateId + '?msg=Workout+updated+successfully');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error(err);
    res.redirect('/admin/workout-manager/edit/' + templateId + '?error=Failed+to+save');
  } finally {
    client.release();
  }
});

// GET /admin/workout-manager/delete/:id — Delete workout
router.get('/workout-manager/delete/:id', adminAuth, async (req, res) => {
  const programId = req.query.programId;
  try {
    await pool.query('DELETE FROM templates WHERE id = $1', [Number(req.params.id)]);
    const redirectTo = programId ? '/admin/workout-manager/program/' + programId + '?msg=Workout+deleted' : '/admin/workout-manager/workouts?msg=Workout+deleted';
    res.redirect(redirectTo);
  } catch (err) { console.error(err); res.redirect('/admin/workout-manager/workouts'); }
});

// GET /admin/workout-manager/copy/:id — Duplicate workout
router.get('/workout-manager/copy/:id', adminAuth, async (req, res) => {
  const templateId = Number(req.params.id);
  const programId = req.query.programId;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: tmplRows } = await client.query('SELECT * FROM templates WHERE id = $1', [templateId]);
    if (!tmplRows[0]) {
      await client.query('ROLLBACK');
      return res.redirect('/admin/workout-manager/workouts');
    }
    const tmpl = tmplRows[0];
    const { rows: sortRows } = await client.query('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_sort FROM templates WHERE program_id = $1', [tmpl.program_id]);
    const { rows: [newTmpl] } = await client.query(
      'INSERT INTO templates (user_id, program_id, name, description, is_rest, sort_order) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [tmpl.user_id, tmpl.program_id, tmpl.name + ' (Copy)', tmpl.description, tmpl.is_rest, sortRows[0].next_sort]
    );
    const { rows: exercises } = await client.query(
      'SELECT name, set_type, set_number, planned_reps, suggested_weight, sort_order, is_section_header, section_notes, exercise_description FROM template_exercises WHERE template_id = $1 ORDER BY sort_order, set_number',
      [templateId]
    );
    for (const ex of exercises) {
      await client.query(
        'INSERT INTO template_exercises (template_id, name, set_type, set_number, planned_reps, suggested_weight, sort_order, is_section_header, section_notes, exercise_description) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
        [newTmpl.id, ex.name, ex.set_type, ex.set_number, ex.planned_reps, ex.suggested_weight, ex.sort_order, ex.is_section_header || false, ex.section_notes || '', ex.exercise_description || '']
      );
    }
    await client.query('COMMIT');
    const redirectTo = programId ? '/admin/workout-manager/program/' + programId + '?msg=Workout+copied' : '/admin/workout-manager/workouts?msg=Workout+copied';
    res.redirect(redirectTo);
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error(err);
    res.redirect('/admin/workout-manager/workouts');
  } finally {
    client.release();
  }
});

// GET /admin/workout-manager/move-program/:id — Move program up or down
router.get('/workout-manager/move-program/:id', adminAuth, async (req, res) => {
  const programId = Number(req.params.id);
  const dir = req.query.dir;
  try {
    const { rows: programs } = await pool.query(
      'SELECT id, sort_order FROM programs WHERE user_id IS NULL ORDER BY sort_order, id'
    );
    // Normalize sort orders first (in case of duplicates)
    for (let i = 0; i < programs.length; i++) {
      if (programs[i].sort_order !== i) {
        await pool.query('UPDATE programs SET sort_order = $1 WHERE id = $2', [i, programs[i].id]);
        programs[i].sort_order = i;
      }
    }
    const idx = programs.findIndex(p => p.id === programId);
    if (idx === -1) return res.redirect('/admin/workout-manager/workouts');
    const swapIdx = dir === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= programs.length) return res.redirect('/admin/workout-manager/workouts');
    const a = programs[idx];
    const b = programs[swapIdx];
    await pool.query('UPDATE programs SET sort_order = $1 WHERE id = $2', [b.sort_order, a.id]);
    await pool.query('UPDATE programs SET sort_order = $1 WHERE id = $2', [a.sort_order, b.id]);
    res.redirect('/admin/workout-manager/workouts');
  } catch (err) { console.error(err); res.redirect('/admin/workout-manager/workouts'); }
});

// GET /admin/workout-manager/move/:id — Move workout up or down
router.get('/workout-manager/move/:id', adminAuth, async (req, res) => {
  const templateId = Number(req.params.id);
  const dir = req.query.dir; // 'up' or 'down'
  const programId = req.query.programId;
  try {
    // Get all templates in this program ordered by sort_order
    const { rows: templates } = await pool.query(
      'SELECT id, sort_order FROM templates WHERE program_id = $1 ORDER BY sort_order',
      [programId]
    );
    const idx = templates.findIndex(t => t.id === templateId);
    if (idx === -1) return res.redirect('/admin/workout-manager/program/' + programId);

    const swapIdx = dir === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= templates.length) return res.redirect('/admin/workout-manager/program/' + programId);

    // Swap sort_order values
    const a = templates[idx];
    const b = templates[swapIdx];
    await pool.query('UPDATE templates SET sort_order = $1 WHERE id = $2', [b.sort_order, a.id]);
    await pool.query('UPDATE templates SET sort_order = $1 WHERE id = $2', [a.sort_order, b.id]);

    res.redirect('/admin/workout-manager/program/' + programId);
  } catch (err) { console.error(err); res.redirect('/admin/workout-manager/program/' + programId); }
});

// Edit-profile modal for /admin/trainers. Profiles are embedded as JSON and
// copied into the form when a row's Edit Profile is clicked.
function trainerProfileModal(trainers) {
  const profiles = {};
  for (const t of trainers) {
    if (t.profile) {
      profiles[t.id] = {
        name: t.profile.name, title: t.profile.title === 'RepLab Trainer' ? '' : t.profile.title,
        credentials: t.profile.credentials, bio: t.profile.bio, tags: t.profile.tags,
        location: t.profile.location === 'Online' ? '' : t.profile.location,
        acceptingClients: t.profile.acceptingClients, featured: t.profile.featured, photo: t.profile.photo || '',
      };
    }
  }
  const json = JSON.stringify(profiles).replace(/</g, '\\u003c');
  const label = 'display:block;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.45);font-weight:700;margin:12px 0 6px;';
  const input = 'width:100%;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.05);color:#fff;font-family:inherit;font-size:14px;box-sizing:border-box;';
  return `
  <div id="tp-modal" style="display:none;position:fixed;inset:0;z-index:9999;align-items:center;justify-content:center;background:rgba(0,0,0,0.7);" onclick="if(event.target===this)this.style.display='none'">
    <form id="tp-form" method="POST" class="glass" style="padding:24px;max-width:520px;width:92%;max-height:88vh;overflow-y:auto;border-radius:16px;background:rgba(20,20,20,0.98);">
      <div style="display:flex;align-items:center;justify-content:space-between;">
        <h3 id="tp-name" style="font-size:17px;font-weight:800;color:#fff;">Trainer profile</h3>
        <button type="button" onclick="document.getElementById('tp-modal').style.display='none'" style="background:none;border:none;color:rgba(255,255,255,0.5);cursor:pointer;font-size:20px;">×</button>
      </div>
      <label style="${label}">Title</label>
      <input name="title" maxlength="120" placeholder="RepLab Trainer" style="${input}">
      <label style="${label}">Credentials</label>
      <input name="credentials" maxlength="300" placeholder="e.g. NASM CPT · CSCS" style="${input}">
      <label style="${label}">Training type</label>
      <div style="display:flex;gap:16px;">
        ${TRAINER_TYPES.map((x) => `<label style="display:flex;align-items:center;gap:8px;color:#fff;font-size:14px;"><input type="checkbox" name="tags" value="${esc(x)}"> ${esc(x)}</label>`).join('')}
      </div>
      <p style="font-size:11px;color:rgba(255,255,255,0.35);margin-top:4px;">The app's Trainer Central filter pills. Trainers pick these when they apply.</p>
      <label style="${label}">Location</label>
      <input name="location" maxlength="120" placeholder="Online" style="${input}">
      <label style="${label}">Photo URL</label>
      <input name="photo" maxlength="500" placeholder="https://…" style="${input}">
      <label style="${label}">Bio</label>
      <textarea name="bio" maxlength="3000" rows="4" style="${input}resize:vertical;"></textarea>
      <label style="display:flex;align-items:center;gap:8px;margin-top:14px;color:#fff;font-size:14px;"><input type="checkbox" name="acceptingClients" value="1"> Taking clients (off = Waitlist)</label>
      <label style="display:flex;align-items:center;gap:8px;margin-top:10px;color:#fff;font-size:14px;"><input type="checkbox" name="featured" value="1"> Featured (pinned at the top of Trainer Central)</label>
      <div style="display:flex;gap:8px;margin-top:20px;">
        <button type="button" onclick="document.getElementById('tp-modal').style.display='none'" style="flex:1;padding:12px;border-radius:10px;border:1px solid rgba(255,255,255,0.15);background:transparent;color:#fff;font-weight:600;cursor:pointer;font-family:inherit;">Cancel</button>
        <button type="submit" style="flex:1;padding:12px;border-radius:10px;border:none;background:#ef4444;color:#fff;font-weight:700;cursor:pointer;font-family:inherit;">Save Profile</button>
      </div>
    </form>
  </div>
  <script>
    window.TRAINER_PROFILES = ${json};
    function openTrainerProfile(id) {
      const p = window.TRAINER_PROFILES[id];
      if (!p) return;
      const f = document.getElementById('tp-form');
      f.action = '/admin/trainers/' + id + '/profile';
      document.getElementById('tp-name').textContent = p.name;
      ['title', 'credentials', 'location', 'photo', 'bio'].forEach((k) => { f.elements[k].value = p[k] || ''; });
      f.querySelectorAll('input[name="tags"]').forEach((c) => { c.checked = (p.tags || []).includes(c.value); });
      f.elements.acceptingClients.checked = p.acceptingClients !== false;
      f.elements.featured.checked = !!p.featured;
      document.getElementById('tp-modal').style.display = 'flex';
    }
  </script>`;
}

// POST /admin/trainers/:id/profile — save a trainer's public profile (form post).
router.post('/trainers/:id/profile', express.urlencoded({ extended: false }), adminAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.redirect('/admin/trainers?msg=Invalid+trainer');
    const text = (v, max) => String(v ?? '').trim().slice(0, max);
    // Checkboxes: one "tags" field per ticked training type (an array when
    // both are ticked). Anything outside TRAINER_TYPES is dropped.
    const tags = cleanTrainerTypes(req.body.tags);
    const photo = text(req.body.photo, 500);
    const saved = await db.upsertTrainerProfile(id, {
      title: text(req.body.title, 120),
      credentials: text(req.body.credentials, 300),
      bio: text(req.body.bio, 3000),
      tags,
      location: text(req.body.location, 120),
      photo: /^https:\/\//i.test(photo) ? photo : '',
      acceptingClients: req.body.acceptingClients === '1',
      featured: req.body.featured === '1',
    });
    if (!saved) return res.redirect('/admin/trainers?msg=That+user+is+not+an+approved+trainer');
    res.redirect('/admin/trainers?msg=Profile+saved');
  } catch (err) {
    console.error(err);
    res.redirect('/admin/trainers?msg=Could+not+save+profile');
  }
});

// GET /admin/trainers — Trainer Central
router.get('/trainers', adminAuth, async (req, res) => {
  try {
    const trainers = await db.getTrainersWithStatus();

    const statusBadge = (status) => {
      const colors = {
        approved: 'background:rgba(34,197,94,0.15);color:#4ade80;border:1px solid rgba(34,197,94,0.25);',
        pending: 'background:rgba(234,179,8,0.15);color:#facc15;border:1px solid rgba(234,179,8,0.25);',
        rejected: 'background:rgba(239,68,68,0.15);color:#f87171;border:1px solid rgba(239,68,68,0.25);',
      };
      const labels = { approved: 'Approved', pending: 'Application Pending', rejected: 'Denied' };
      const style = colors[status] || colors.pending;
      const label = labels[status] || status;
      return `<span style="${style}padding:3px 10px;border-radius:20px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;white-space:nowrap;">${label}</span>`;
    };

    const thStyle = 'padding:12px 16px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:700;background:rgba(255,255,255,0.04);border-bottom:2px solid rgba(255,255,255,0.08);';

    const tableRows = trainers.map((t, i) => {
      const date = t.appliedAt || t.createdAt;
      const dateStr = date
        ? new Date(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
        : '—';
      const rowBg = i % 2 === 0 ? 'background:rgba(255,255,255,0.02);' : '';
      const tdStyle = 'padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.06);';
      const actions = t.trainerStatus === 'pending' && t.applicationId
        ? `<form method="POST" action="/admin/trainer-applications/${t.applicationId}/approve" style="display:inline;"><button type="submit" style="padding:4px 12px;border-radius:6px;border:1px solid rgba(34,197,94,0.4);background:rgba(34,197,94,0.15);color:#4ade80;font-size:11px;font-weight:700;cursor:pointer;font-family:inherit;">Approve</button></form>
           <form method="POST" action="/admin/trainer-applications/${t.applicationId}/deny" style="display:inline;margin-left:4px;"><button type="submit" style="padding:4px 12px;border-radius:6px;border:1px solid rgba(239,68,68,0.4);background:rgba(239,68,68,0.15);color:#f87171;font-size:11px;font-weight:700;cursor:pointer;font-family:inherit;">Deny</button></form>`
        : t.trainerStatus === 'approved' && t.profile
          ? `<button type="button" onclick="openTrainerProfile(${t.id})" style="padding:4px 12px;border-radius:6px;border:1px solid rgba(255,255,255,0.25);background:rgba(255,255,255,0.06);color:#fff;font-size:11px;font-weight:700;cursor:pointer;font-family:inherit;">Edit Profile</button>`
          : '<span style="color:rgba(255,255,255,0.2);font-size:11px;">—</span>';
      const featuredCell = t.profile?.featured
        ? '<span style="color:#ef4444;font-weight:700;font-size:12px;">★ Featured</span>'
        : '<span style="color:rgba(255,255,255,0.2);font-size:11px;">—</span>';
      // Approved: the profile's tags (what the app's pills filter on).
      // Pending/denied: what they picked on the application.
      const types = t.profile ? t.profile.tags : t.applicationTypes;
      return `<tr style="${rowBg}">
        <td style="${tdStyle}font-weight:600;color:#fff;">${esc(t.firstName || '—')}</td>
        <td style="${tdStyle}font-weight:600;color:#fff;">${esc(t.lastName || '—')}</td>
        <td style="${tdStyle}color:rgba(255,255,255,0.5);font-size:13px;">${esc(t.email || '—')}</td>
        <td style="${tdStyle}color:rgba(255,255,255,0.5);font-size:13px;">${esc(t.phone || '—')}</td>
        <td style="${tdStyle}color:rgba(255,255,255,0.5);font-size:13px;">${esc(t.username || '—')}</td>
        <td style="${tdStyle}font-size:13px;">${statusBadge(t.trainerStatus)}</td>
        <td style="${tdStyle}color:rgba(255,255,255,0.7);font-size:13px;">${types?.length ? esc(types.join(', ')) : '—'}</td>
        <td style="${tdStyle}">${featuredCell}</td>
        <td style="${tdStyle}color:rgba(255,255,255,0.5);font-size:13px;">${esc(t.plan)}</td>
        <td style="${tdStyle}color:rgba(255,255,255,0.4);font-size:13px;">${dateStr}</td>
        <td style="${tdStyle}white-space:nowrap;">${actions}</td>
      </tr>`;
    }).join('');

    const approvedCount = trainers.filter(t => t.trainerStatus === 'approved').length;
    const pendingCount = trainers.filter(t => t.trainerStatus === 'pending').length;
    const deniedCount = trainers.filter(t => t.trainerStatus === 'rejected').length;

    res.send(adminPage('Trainer Central', `
      <div class="breadcrumb"><a href="/admin">Dashboard</a> / Trainer Central</div>
      <div class="header">
        <h1>Trainer Central</h1>
        <p>Manage trainers and review applications</p>
      </div>
      <div class="stats-row" style="margin-bottom:24px;">
        <div class="stat glass">
          <div class="value">${trainers.length}</div>
          <div class="label">Total</div>
        </div>
        <div class="stat glass">
          <div class="value" style="color:#4ade80;">${approvedCount}</div>
          <div class="label">Approved</div>
        </div>
        <div class="stat glass">
          <div class="value" style="color:#facc15;">${pendingCount}</div>
          <div class="label">Pending</div>
        </div>
        <div class="stat glass">
          <div class="value" style="color:#f87171;">${deniedCount}</div>
          <div class="label">Denied</div>
        </div>
      </div>
      ${trainers.length === 0
        ? '<div class="glass" style="padding:40px;text-align:center;border-radius:16px;"><p style="color:rgba(255,255,255,0.4);">No trainers or applications yet.</p></div>'
        : `<div class="glass" style="border-radius:16px;overflow:hidden;">
            <div class="table-wrap">
              <table style="width:100%;border-collapse:collapse;">
                <thead>
                  <tr>
                    <th style="${thStyle}">First Name</th>
                    <th style="${thStyle}">Last Name</th>
                    <th style="${thStyle}">Email</th>
                    <th style="${thStyle}">Phone</th>
                    <th style="${thStyle}">Username</th>
                    <th style="${thStyle}">Trainer Status</th>
                    <th style="${thStyle}">Training Type</th>
                    <th style="${thStyle}">Featured</th>
                    <th style="${thStyle}">Plan</th>
                    <th style="${thStyle}">Date</th>
                    <th style="${thStyle}">Actions</th>
                  </tr>
                </thead>
                <tbody>${tableRows}</tbody>
              </table>
            </div>
          </div>`
      }
      ${req.query.msg ? `<div class="glass" style="margin-top:16px;padding:14px 20px;border-left:3px solid #22c55e;"><p style="color:#4ade80;font-size:13px;">${esc(req.query.msg)}</p></div>` : ''}
      <p style="color:rgba(255,255,255,0.4);font-size:12px;margin-top:16px;line-height:1.6;">Approved trainers (role "trainer") appear in the app's Trainer Central. Use <b>Edit Profile</b> to set what their card shows and to pin them in the Featured row.</p>
      ${trainerProfileModal(trainers)}
    `));
  } catch (err) {
    console.error(err);
    res.status(500).send(adminPage('Error', '<p style="color:#f87171;">Failed to load Trainer Central.</p>'));
  }
});

// GET /admin/trainer-logins — Trainer login history
router.get('/trainer-logins', adminAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT tlh.id, tlh.email, tlh.ip, tlh.user_agent, tlh.created_at, tlh.city, tlh.state,
              u.first_name, u.last_name, u.username
       FROM trainer_login_history tlh
       LEFT JOIN users u ON tlh.user_id = u.id
       ORDER BY tlh.created_at DESC
       LIMIT 100`
    );

    const tableRows = rows.map((r, i) => {
      const name = r.first_name && r.last_name
        ? r.first_name + ' ' + r.last_name
        : r.username || r.email || 'Unknown';
      const location = [r.city, r.state].filter(Boolean).join(', ') || '—';
      const date = r.created_at
        ? new Date(r.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' })
        : '—';
      const rowBg = i % 2 === 0 ? 'background:rgba(255,255,255,0.02);' : '';
      return '<tr style="' + rowBg + '">' +
        '<td style="padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.06);font-weight:600;color:#fff;">' + esc(name) + '</td>' +
        '<td style="padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.5);font-size:13px;">' + esc(r.email || '—') + '</td>' +
        '<td style="padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.5);font-size:13px;">' + esc(location) + '</td>' +
        '<td style="padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">' + esc(r.ip || '—') + '</td>' +
        '<td style="padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.5);font-size:13px;">' + date + '</td>' +
      '</tr>';
    }).join('');

    const thStyle = 'padding:12px 16px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:700;background:rgba(255,255,255,0.04);border-bottom:2px solid rgba(255,255,255,0.08);';

    res.send(adminPage('Trainer Login History', `
      <div class="breadcrumb"><a href="/admin">Dashboard</a> / Trainer Login History</div>
      <div class="header">
        <h1>Trainer Login History</h1>
        <p>${rows.length} login${rows.length !== 1 ? 's' : ''} recorded &middot; Most recent 100</p>
      </div>
      ${rows.length === 0
        ? '<div class="glass" style="padding:40px;text-align:center;border-radius:16px;"><p style="color:rgba(255,255,255,0.4);">No trainer logins recorded yet.</p></div>'
        : '<div class="glass" style="border-radius:16px;overflow:hidden;"><div class="table-wrap"><table style="width:100%;border-collapse:collapse;"><thead><tr><th style="' + thStyle + '">User</th><th style="' + thStyle + '">Email</th><th style="' + thStyle + '">Location</th><th style="' + thStyle + '">IP</th><th style="' + thStyle + '">Date</th></tr></thead><tbody>' + tableRows + '</tbody></table></div></div>'
      }
    `));
  } catch (err) {
    console.error(err);
    res.status(500).send(adminPage('Error', '<p style="color:#f87171;">Failed to load trainer login history.</p>'));
  }
});

// GET /admin/user-logins — User login history with date range
router.get('/user-logins', adminAuth, async (req, res) => {
  try {
    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    const todayStr = new Date().toISOString().slice(0, 10);

    // Parse date range
    let startDate = req.query.start || todayStr;
    let endDate = req.query.end || todayStr;
    if (!dateRegex.test(startDate)) startDate = todayStr;
    if (!dateRegex.test(endDate)) endDate = todayStr;
    if (startDate > todayStr) startDate = todayStr;
    if (endDate > todayStr) endDate = todayStr;
    if (startDate > endDate) startDate = endDate;

    // Calculate range length for navigation
    const startMs = new Date(startDate + 'T00:00:00Z').getTime();
    const endMs = new Date(endDate + 'T00:00:00Z').getTime();
    const rangeDays = Math.round((endMs - startMs) / 86400000) + 1;

    // Previous/next period links
    const prevStart = new Date(startMs - rangeDays * 86400000).toISOString().slice(0, 10);
    const prevEnd = new Date(startMs - 86400000).toISOString().slice(0, 10);
    const nextStart = new Date(endMs + 86400000).toISOString().slice(0, 10);
    const nextEnd = new Date(endMs + rangeDays * 86400000).toISOString().slice(0, 10);
    const canGoNext = nextStart <= todayStr;

    // Fetch logins in range
    const { rows } = await pool.query(
      `SELECT ulh.id, ulh.email, ulh.ip, ulh.user_agent, ulh.created_at, ulh.city, ulh.state,
              u.first_name, u.last_name, u.username
       FROM user_login_history ulh
       LEFT JOIN users u ON ulh.user_id = u.id
       WHERE ulh.created_at >= $1::date AND ulh.created_at < ($2::date + interval '1 day')
       ORDER BY ulh.created_at DESC`,
      [startDate, endDate]
    );

    // Count unique users
    const uniqueUsers = new Set(rows.map(r => r.email)).size;

    const tableRows = rows.map((r, i) => {
      const name = r.first_name && r.last_name
        ? esc(r.first_name + ' ' + r.last_name)
        : esc(r.username || r.email || 'Unknown');
      const location = [r.city, r.state].filter(Boolean).join(', ') || '—';
      const date = r.created_at
        ? new Date(r.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' })
        : '—';
      const rowBg = i % 2 === 0 ? 'background:rgba(255,255,255,0.02);' : '';
      return '<tr style="' + rowBg + '">' +
        '<td style="padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.06);font-weight:600;color:#fff;">' + name + '</td>' +
        '<td style="padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.5);font-size:13px;">' + esc(r.email || '—') + '</td>' +
        '<td style="padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.5);font-size:13px;">' + esc(location) + '</td>' +
        '<td style="padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">' + esc(r.ip || '—') + '</td>' +
        '<td style="padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.06);color:rgba(255,255,255,0.5);font-size:13px;white-space:nowrap;">' + date + '</td>' +
      '</tr>';
    }).join('');

    const thStyle = 'padding:12px 16px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:700;background:rgba(255,255,255,0.04);border-bottom:2px solid rgba(255,255,255,0.08);';
    const presetBtnStyle = 'padding:6px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.04);color:rgba(255,255,255,0.6);font-size:12px;cursor:pointer;font-family:inherit;transition:all 0.15s;';
    const activeBtnStyle = 'padding:6px 14px;border-radius:8px;border:1px solid rgba(239,68,68,0.4);background:rgba(239,68,68,0.15);color:#ef4444;font-size:12px;cursor:pointer;font-family:inherit;font-weight:600;';

    // Preset detection
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const last7Start = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
    const last30Start = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
    const monthStart = todayStr.slice(0, 8) + '01';
    const isToday = startDate === todayStr && endDate === todayStr;
    const isYesterday = startDate === yesterday && endDate === yesterday;
    const isLast7 = startDate === last7Start && endDate === todayStr;
    const isLast30 = startDate === last30Start && endDate === todayStr;
    const isThisMonth = startDate === monthStart && endDate === todayStr;

    function presetBtn(label, s, e, active) {
      return '<a href="/admin/user-logins?start=' + s + '&end=' + e + '" style="' + (active ? activeBtnStyle : presetBtnStyle) + 'text-decoration:none;">' + label + '</a>';
    }

    res.send(adminPage('User Login History', `
      <div class="breadcrumb"><a href="/admin">Dashboard</a> / User Login History</div>
      <div class="header">
        <h1>User Login History</h1>
        <p>${rows.length} login${rows.length !== 1 ? 's' : ''} &middot; ${uniqueUsers} unique user${uniqueUsers !== 1 ? 's' : ''}</p>
      </div>

      <!-- Date Range Controls -->
      <div class="glass" style="padding:16px 20px;border-radius:16px;margin-bottom:20px;">
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <a href="/admin/user-logins?start=${prevStart}&end=${prevEnd}" style="color:rgba(255,255,255,0.5);text-decoration:none;font-size:18px;padding:4px 8px;">&larr;</a>
          <form method="GET" action="/admin/user-logins" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <input type="date" name="start" value="${startDate}" max="${todayStr}" aria-label="Start date" style="padding:8px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:13px;font-family:inherit;outline:none;" />
            <span style="color:rgba(255,255,255,0.3);">to</span>
            <input type="date" name="end" value="${endDate}" max="${todayStr}" aria-label="End date" style="padding:8px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:13px;font-family:inherit;outline:none;" />
            <button type="submit" style="padding:8px 16px;border-radius:8px;border:none;background:#ef4444;color:#fff;font-size:13px;cursor:pointer;font-family:inherit;font-weight:600;">Go</button>
          </form>
          ${canGoNext ? '<a href="/admin/user-logins?start=' + nextStart + '&end=' + (nextEnd > todayStr ? todayStr : nextEnd) + '" style="color:rgba(255,255,255,0.5);text-decoration:none;font-size:18px;padding:4px 8px;">&rarr;</a>' : '<span style="color:rgba(255,255,255,0.15);font-size:18px;padding:4px 8px;">&rarr;</span>'}
        </div>
        <div style="display:flex;gap:6px;margin-top:12px;flex-wrap:wrap;">
          ${presetBtn('Today', todayStr, todayStr, isToday)}
          ${presetBtn('Yesterday', yesterday, yesterday, isYesterday)}
          ${presetBtn('Last 7 Days', last7Start, todayStr, isLast7)}
          ${presetBtn('Last 30 Days', last30Start, todayStr, isLast30)}
          ${presetBtn('This Month', monthStart, todayStr, isThisMonth)}
        </div>
      </div>

      ${rows.length === 0
        ? '<div class="glass" style="padding:40px;text-align:center;border-radius:16px;"><p style="color:rgba(255,255,255,0.4);">No user logins recorded for this period.</p></div>'
        : '<div class="glass" style="border-radius:16px;overflow:hidden;"><div class="table-wrap"><table style="width:100%;border-collapse:collapse;"><thead><tr><th style="' + thStyle + '">User</th><th style="' + thStyle + '">Email</th><th style="' + thStyle + '">Location</th><th style="' + thStyle + '">IP</th><th style="' + thStyle + '">Date</th></tr></thead><tbody>' + tableRows + '</tbody></table></div></div>'
      }
    `));
  } catch (err) {
    console.error(err);
    res.status(500).send(adminPage('Error', '<p style="color:#f87171;">Failed to load user login history.</p>'));
  }
});

// GET /admin/page-visits — Page visit analytics with date range
router.get('/page-visits', adminAuth, async (req, res) => {
  try {
    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    const todayStr = new Date().toISOString().slice(0, 10);

    let startDate = req.query.start || todayStr;
    let endDate = req.query.end || todayStr;
    if (!dateRegex.test(startDate)) startDate = todayStr;
    if (!dateRegex.test(endDate)) endDate = todayStr;
    if (startDate > todayStr) startDate = todayStr;
    if (endDate > todayStr) endDate = todayStr;
    if (startDate > endDate) startDate = endDate;

    const startMs = new Date(startDate + 'T00:00:00Z').getTime();
    const endMs = new Date(endDate + 'T00:00:00Z').getTime();
    const rangeDays = Math.round((endMs - startMs) / 86400000) + 1;
    const prevStart = new Date(startMs - rangeDays * 86400000).toISOString().slice(0, 10);
    const prevEnd = new Date(startMs - 86400000).toISOString().slice(0, 10);
    const nextStart = new Date(endMs + 86400000).toISOString().slice(0, 10);
    const nextEnd = new Date(endMs + rangeDays * 86400000).toISOString().slice(0, 10);
    const canGoNext = nextStart <= todayStr;

    // Page visit summary (grouped by path)
    const { rows: summary } = await pool.query(
      `SELECT pv.path, COUNT(*)::int AS visits, COUNT(DISTINCT pv.user_id)::int AS unique_users
       FROM page_visits pv
       WHERE pv.created_at >= $1::date AND pv.created_at < ($2::date + interval '1 day')
       GROUP BY pv.path ORDER BY visits DESC`,
      [startDate, endDate]
    );

    // Detailed log (most recent 200)
    const { rows: details } = await pool.query(
      `SELECT pv.path, pv.created_at, u.first_name, u.last_name, u.username, u.email
       FROM page_visits pv
       LEFT JOIN users u ON pv.user_id = u.id
       WHERE pv.created_at >= $1::date AND pv.created_at < ($2::date + interval '1 day')
       ORDER BY pv.created_at DESC LIMIT 200`,
      [startDate, endDate]
    );

    const totalVisits = summary.reduce((s, r) => s + r.visits, 0);
    const totalUnique = new Set(details.map(d => d.email)).size;

    const thStyle = 'padding:12px 16px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:700;background:rgba(255,255,255,0.04);border-bottom:2px solid rgba(255,255,255,0.08);';
    const presetBtnStyle = 'padding:6px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.04);color:rgba(255,255,255,0.6);font-size:12px;cursor:pointer;font-family:inherit;transition:all 0.15s;';
    const activeBtnStyle = 'padding:6px 14px;border-radius:8px;border:1px solid rgba(239,68,68,0.4);background:rgba(239,68,68,0.15);color:#ef4444;font-size:12px;cursor:pointer;font-family:inherit;font-weight:600;';

    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const last7Start = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
    const last30Start = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
    const monthStart = todayStr.slice(0, 8) + '01';
    const isToday = startDate === todayStr && endDate === todayStr;
    const isYesterday = startDate === yesterday && endDate === yesterday;
    const isLast7 = startDate === last7Start && endDate === todayStr;
    const isLast30 = startDate === last30Start && endDate === todayStr;
    const isThisMonth = startDate === monthStart && endDate === todayStr;

    function presetBtn(label, s, e, active) {
      return '<a href="/admin/page-visits?start=' + s + '&end=' + e + '" style="' + (active ? activeBtnStyle : presetBtnStyle) + 'text-decoration:none;">' + label + '</a>';
    }

    // Summary table rows
    const summaryRows = summary.map((r, i) => {
      const rowBg = i % 2 === 0 ? 'background:rgba(255,255,255,0.02);' : '';
      const td = 'padding:12px 16px;border-bottom:1px solid rgba(255,255,255,0.06);';
      return `<tr style="${rowBg}">
        <td style="${td}font-weight:600;color:#fff;">${esc(r.path)}</td>
        <td style="${td}color:rgba(255,255,255,0.5);text-align:center;">${r.visits}</td>
        <td style="${td}color:rgba(255,255,255,0.5);text-align:center;">${r.unique_users}</td>
      </tr>`;
    }).join('');

    // Detail table rows
    const detailRows = details.map((r, i) => {
      const name = r.first_name && r.last_name ? esc(r.first_name + ' ' + r.last_name) : esc(r.username || r.email || 'Unknown');
      const date = r.created_at
        ? new Date(r.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' })
        : '—';
      const rowBg = i % 2 === 0 ? 'background:rgba(255,255,255,0.02);' : '';
      const td = 'padding:10px 16px;border-bottom:1px solid rgba(255,255,255,0.06);';
      return `<tr style="${rowBg}">
        <td style="${td}color:#fff;font-weight:600;font-size:13px;">${name}</td>
        <td style="${td}color:rgba(255,255,255,0.5);font-size:13px;">${esc(r.path)}</td>
        <td style="${td}color:rgba(255,255,255,0.4);font-size:13px;white-space:nowrap;">${date}</td>
      </tr>`;
    }).join('');

    res.send(adminPage('Page Visits', `
      <div class="breadcrumb"><a href="/admin">Dashboard</a> / Page Visits</div>
      <div class="header">
        <h1>Page Visits</h1>
        <p>${totalVisits} visit${totalVisits !== 1 ? 's' : ''} &middot; ${totalUnique} unique user${totalUnique !== 1 ? 's' : ''}</p>
      </div>

      <!-- Date Range Controls -->
      <div class="glass" style="padding:16px 20px;border-radius:16px;margin-bottom:20px;">
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <a href="/admin/page-visits?start=${prevStart}&end=${prevEnd}" style="color:rgba(255,255,255,0.5);text-decoration:none;font-size:18px;padding:4px 8px;">&larr;</a>
          <form method="GET" action="/admin/page-visits" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <input type="date" name="start" value="${startDate}" max="${todayStr}" aria-label="Start date" style="padding:8px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:13px;font-family:inherit;outline:none;" />
            <span style="color:rgba(255,255,255,0.3);">to</span>
            <input type="date" name="end" value="${endDate}" max="${todayStr}" aria-label="End date" style="padding:8px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:13px;font-family:inherit;outline:none;" />
            <button type="submit" style="padding:8px 16px;border-radius:8px;border:none;background:#ef4444;color:#fff;font-size:13px;cursor:pointer;font-family:inherit;font-weight:600;">Go</button>
          </form>
          ${canGoNext ? '<a href="/admin/page-visits?start=' + nextStart + '&end=' + (nextEnd > todayStr ? todayStr : nextEnd) + '" style="color:rgba(255,255,255,0.5);text-decoration:none;font-size:18px;padding:4px 8px;">&rarr;</a>' : '<span style="color:rgba(255,255,255,0.15);font-size:18px;padding:4px 8px;">&rarr;</span>'}
        </div>
        <div style="display:flex;gap:6px;margin-top:12px;flex-wrap:wrap;">
          ${presetBtn('Today', todayStr, todayStr, isToday)}
          ${presetBtn('Yesterday', yesterday, yesterday, isYesterday)}
          ${presetBtn('Last 7 Days', last7Start, todayStr, isLast7)}
          ${presetBtn('Last 30 Days', last30Start, todayStr, isLast30)}
          ${presetBtn('This Month', monthStart, todayStr, isThisMonth)}
        </div>
      </div>

      <!-- Summary by Page -->
      <h2 style="font-size:16px;font-weight:700;color:rgba(255,255,255,0.7);margin-bottom:12px;">Pages</h2>
      ${summary.length === 0
        ? '<div class="glass" style="padding:40px;text-align:center;border-radius:16px;margin-bottom:24px;"><p style="color:rgba(255,255,255,0.4);">No page visits recorded for this period.</p></div>'
        : `<div class="glass" style="border-radius:16px;overflow:hidden;margin-bottom:24px;">
            <div class="table-wrap"><table style="width:100%;border-collapse:collapse;">
              <thead><tr><th style="${thStyle}">Page</th><th style="${thStyle}text-align:center;">Visits</th><th style="${thStyle}text-align:center;">Unique Users</th></tr></thead>
              <tbody>${summaryRows}</tbody>
            </table></div></div>`
      }

      <!-- Detail Log -->
      <h2 style="font-size:16px;font-weight:700;color:rgba(255,255,255,0.7);margin-bottom:12px;">Recent Activity</h2>
      ${details.length === 0
        ? '<div class="glass" style="padding:40px;text-align:center;border-radius:16px;"><p style="color:rgba(255,255,255,0.4);">No activity for this period.</p></div>'
        : `<div class="glass" style="border-radius:16px;overflow:hidden;">
            <div class="table-wrap"><table style="width:100%;border-collapse:collapse;">
              <thead><tr><th style="${thStyle}">User</th><th style="${thStyle}">Page</th><th style="${thStyle}">Time</th></tr></thead>
              <tbody>${detailRows}</tbody>
            </table></div></div>`
      }
    `));
  } catch (err) {
    console.error(err);
    res.status(500).send(adminPage('Error', '<p style="color:#f87171;">Failed to load page visits.</p>'));
  }
});

// GET /admin/custom-exercises — User-created exercises
router.get('/custom-exercises', adminAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT e.id, e.name, e.muscle_group, e.tags, e.created_at,
              u.username, u.first_name, u.last_name, u.email
       FROM exercises e
       LEFT JOIN users u ON e.created_by = u.id
       WHERE e.is_custom = TRUE
       ORDER BY e.created_at DESC`
    );

    const tableRows = rows.map(r => {
      const username = r.first_name && r.last_name
        ? `${r.first_name} ${r.last_name}`
        : r.username || r.email || 'Unknown';
      const date = r.created_at
        ? new Date(r.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
        : '—';
      return `<tr>
        <td>${esc(username)}</td>
        <td style="font-weight:600;color:#fff;">${esc(r.name)}</td>
        <td>${esc(r.muscle_group)}</td>
        <td>${r.tags?.length ? esc(r.tags.join(', ')) : '—'}</td>
        <td>${date}</td>
      </tr>`;
    }).join('');

    res.send(adminPage('Custom Exercises', `
      <div class="breadcrumb"><a href="/admin">Dashboard</a> / Custom Exercises</div>
      <div class="header">
        <h1>Custom Exercises</h1>
        <p>${rows.length} user-created exercise${rows.length !== 1 ? 's' : ''} — review and add to the official library</p>
      </div>
      ${rows.length === 0
        ? '<div class="glass" style="padding:40px;text-align:center;"><p style="color:rgba(255,255,255,0.4);font-size:14px;">No custom exercises yet. Users will create them during workout sessions.</p></div>'
        : `<div class="glass" style="border-radius:16px;overflow:hidden;">
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>User</th>
                    <th>Exercise Name</th>
                    <th>Muscle Group</th>
                    <th>Tags</th>
                    <th>Date Created</th>
                  </tr>
                </thead>
                <tbody>${tableRows}</tbody>
              </table>
            </div>
          </div>`
      }
    `));
  } catch (err) {
    console.error(err);
    res.status(500).send(adminPage('Error', '<p style="color:#f87171;">Failed to load custom exercises.</p>'));
  }
});

// GET /admin/daily-summary — Daily Summary page (supports ?start=&end= for range, or ?date= for single day)
router.get('/daily-summary', adminAuth, async (req, res) => {
  try {
    const todayStr = new Date().toISOString().slice(0, 10);
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    // Support both ?date=X (single day) and ?start=X&end=Y (range)
    let startDate, endDate;
    if (req.query.start && dateRe.test(req.query.start)) {
      startDate = req.query.start;
      endDate = (req.query.end && dateRe.test(req.query.end)) ? req.query.end : startDate;
    } else if (req.query.date && dateRe.test(req.query.date)) {
      startDate = req.query.date;
      endDate = startDate;
    } else {
      startDate = todayStr;
      endDate = todayStr;
    }
    // Clamp end to today
    if (endDate > todayStr) endDate = todayStr;
    if (startDate > endDate) startDate = endDate;
    const isRange = startDate !== endDate;
    const isSingleToday = !isRange && startDate === todayStr;

    const stats = await db.getDailyStats(startDate, endDate);

    // Arrow navigation (shift by range length)
    const rangeMs = new Date(endDate + 'T00:00:00Z').getTime() - new Date(startDate + 'T00:00:00Z').getTime() + 86400000;
    const prevEnd = new Date(new Date(startDate + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10);
    const prevStart = new Date(new Date(startDate + 'T00:00:00Z').getTime() - rangeMs).toISOString().slice(0, 10);
    const nextStart = new Date(new Date(endDate + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10);
    const nextEndMs = new Date(endDate + 'T00:00:00Z').getTime() + rangeMs;
    const nextEndClamped = new Date(Math.min(nextEndMs, new Date(todayStr + 'T00:00:00Z').getTime())).toISOString().slice(0, 10);
    const canGoNext = endDate < todayStr;

    // Build nav URLs
    const prevUrl = isRange ? `/admin/daily-summary?start=${prevStart}&end=${prevEnd}` : `/admin/daily-summary?date=${prevStart}`;
    const nextUrl = isRange ? `/admin/daily-summary?start=${nextStart}&end=${nextEndClamped}` : `/admin/daily-summary?date=${nextStart}`;

    // Custom exercises in range
    let customExercises = [];
    try {
      const { rows } = await pool.query(`
        SELECT e.name, e.muscle_group AS muscle, u.email, u.first_name, u.last_name, e.created_at
        FROM exercises e JOIN users u ON e.created_by = u.id
        WHERE e.created_at::date BETWEEN $1 AND $2
        ORDER BY e.created_at DESC
      `, [startDate, endDate]);
      customExercises = rows;
    } catch {}

    // Custom exercises in previous period for comparison
    let customExPrev = 0;
    try {
      const { rows: [row] } = await pool.query(
        `SELECT COUNT(*) FROM exercises WHERE created_by IS NOT NULL AND created_at::date BETWEEN $1 AND $2`,
        [stats.prevStart, stats.prevEnd]
      );
      customExPrev = parseInt(row.count);
    } catch {}

    // Workouts detail (sessions with user + template info)
    let workoutDetails = [];
    try {
      const { rows } = await pool.query(`
        SELECT s.created_at, t.name AS template_name, u.first_name, u.last_name, u.email
        FROM sessions s
        JOIN users u ON s.user_id = u.id
        LEFT JOIN templates t ON s.template_id = t.id
        WHERE (u.email NOT LIKE '%@willfit.demo' OR u.email IS NULL)
          AND s.created_at::date BETWEEN $1 AND $2
        ORDER BY s.created_at DESC
      `, [startDate, endDate]);
      workoutDetails = rows;
    } catch {}

    // Active users detail (distinct users with session counts)
    let activeUserDetails = [];
    try {
      const { rows } = await pool.query(`
        SELECT u.first_name, u.last_name, u.email, COUNT(s.id) AS session_count,
               MAX(s.created_at) AS last_session
        FROM sessions s
        JOIN users u ON s.user_id = u.id
        WHERE (u.email NOT LIKE '%@willfit.demo' OR u.email IS NULL)
          AND s.created_at::date BETWEEN $1 AND $2
        GROUP BY u.id, u.first_name, u.last_name, u.email
        ORDER BY session_count DESC
      `, [startDate, endDate]);
      activeUserDetails = rows;
    } catch {}

    // Error log (only for today)
    let errorsInRange = [];
    if (isSingleToday) {
      try {
        const { errorLog: log } = await import('../index.js');
        errorsInRange = (log || []).filter(e => e.timestamp?.startsWith(todayStr));
      } catch {}
    }

    // Feedback in range
    let feedbackInRange = [];
    try {
      const { rows } = await pool.query(`
        SELECT f.type, f.message, f.created_at, u.email, u.first_name, u.last_name
        FROM feedback f JOIN users u ON f.user_id = u.id
        WHERE f.created_at::date BETWEEN $1 AND $2
        ORDER BY f.created_at DESC
      `, [startDate, endDate]);
      feedbackInRange = rows;
    } catch {}

    // Feedback in previous period for comparison
    let feedbackPrev = 0;
    try {
      const { rows: [row] } = await pool.query(
        `SELECT COUNT(*) FROM feedback WHERE created_at::date BETWEEN $1 AND $2`,
        [stats.prevStart, stats.prevEnd]
      );
      feedbackPrev = parseInt(row.count);
    } catch {}

    function delta(current, previous) {
      const diff = current - previous;
      if (diff > 0) return `<span style="color:#22c55e;font-weight:700;">+${diff} &#9650;</span>`;
      if (diff < 0) return `<span style="color:#ef4444;font-weight:700;">${diff} &#9660;</span>`;
      return `<span style="color:#888;">0 &#8212;</span>`;
    }

    const fmtDate = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    const displayLabel = isRange ? `${fmtDate(startDate)} — ${fmtDate(endDate)}` : fmtDate(startDate);
    const compLabel = isRange ? `${fmtDate(stats.prevStart)} — ${fmtDate(stats.prevEnd)}` : fmtDate(stats.prevEnd);

    // Preset URLs
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const last7Start = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
    const last30Start = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
    const monthStart = todayStr.slice(0, 8) + '01';

    // Build detail table row helpers
    const td = (text, extra = '') => `<td style="padding:8px 12px;border-bottom:1px solid rgba(255,255,255,0.06);font-size:13px;${extra}">${text}</td>`;
    const tdFade = (text) => td(text, 'color:rgba(255,255,255,0.5);');
    const tdDim = (text) => td(text, 'color:rgba(255,255,255,0.4);');
    const fmtTime = (dt) => new Date(dt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    const fmtDayTime = (dt) => { const d = new Date(dt); return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); };
    const timeCol = (dt) => isRange ? fmtDayTime(dt) : fmtTime(dt);

    const signupRows = stats.recentSignups.map(u => {
      const name = [u.first_name, u.last_name].filter(Boolean).join(' ') || '—';
      const loc = [u.signup_city, u.signup_state].filter(Boolean).join(', ') || '—';
      return `<tr>${td(name)}${tdFade(u.email || u.phone || '—')}${tdFade(loc)}${tdFade(platformLabel(u.signup_platform))}${tdDim(timeCol(u.created_at))}</tr>`;
    }).join('');

    // "iOS app 3 · Android app 1 · Website 5 · Unknown 12" for the signups in range.
    // Unknown = signed up before platform tracking (2026-11-27), or from an
    // app build that doesn't report it.
    const platformSummary = stats.signupPlatforms.map(p => `${p.label} ${p.count}`).join(' · ');

    const workoutRows = workoutDetails.map(w => {
      const name = [w.first_name, w.last_name].filter(Boolean).join(' ') || '—';
      return `<tr>${td(name)}${tdFade(w.email || '—')}${tdFade(w.template_name || '—')}${tdDim(timeCol(w.created_at))}</tr>`;
    }).join('');

    const activeUserRows = activeUserDetails.map(u => {
      const name = [u.first_name, u.last_name].filter(Boolean).join(' ') || '—';
      return `<tr>${td(name)}${tdFade(u.email || '—')}${td(u.session_count, 'text-align:center;')}${tdDim(timeCol(u.last_session))}</tr>`;
    }).join('');

    const customExRows = customExercises.map(e => {
      const name = [e.first_name, e.last_name].filter(Boolean).join(' ') || '—';
      return `<tr>${td(e.name)}${tdFade(e.muscle || '—')}${tdFade(name)}${tdDim(timeCol(e.created_at))}</tr>`;
    }).join('');

    const feedbackRows = feedbackInRange.map(f => {
      const name = [f.first_name, f.last_name].filter(Boolean).join(' ') || '—';
      const typeColor = f.type === 'bug' ? '#ef4444' : '#3b82f6';
      const typeLabel = f.type === 'bug' ? 'Bug' : 'Idea';
      return `<tr>${td(`<span style="color:${typeColor};font-weight:600;">${typeLabel}</span>`)}${td(f.message)}${tdFade(name)}${tdDim(timeCol(f.created_at))}</tr>`;
    }).join('');

    const errorRows = errorsInRange.slice(0, 20).map(e => {
      const time = fmtTime(e.timestamp);
      return `<tr>${td(`${e.method} ${e.url}`, 'color:#ef4444;font-weight:600;')}${td(e.message)}${tdDim(time)}</tr>`;
    }).join('');

    // Clickable number helper — wraps a count as a link that scrolls to + toggles a detail section
    const clickNum = (count, sectionId) => count > 0
      ? `<a href="#${sectionId}" onclick="event.preventDefault();var s=document.getElementById('${sectionId}');s.style.display=s.style.display==='none'?'block':'block';s.scrollIntoView({behavior:'smooth',block:'start'});" style="color:#60a5fa;text-decoration:underline;cursor:pointer;">${count}</a>`
      : `${count}`;

    // Detail section header
    const thStyle = 'text-align:left;padding:8px 12px;font-size:10px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.3);border-bottom:1px solid rgba(255,255,255,0.08);';

    // Preset button style helper
    const presetBtn = (label, url, active) => `<a href="${url}" style="padding:4px 10px;border-radius:6px;font-size:12px;text-decoration:none;color:${active ? '#fff' : 'rgba(255,255,255,0.4)'};background:${active ? 'rgba(96,165,250,0.25)' : 'rgba(255,255,255,0.05)'};border:1px solid ${active ? 'rgba(96,165,250,0.4)' : 'transparent'};">${label}</a>`;

    // Determine which preset is active
    const isPresetToday = startDate === todayStr && endDate === todayStr;
    const isPresetYesterday = startDate === yesterday && endDate === yesterday;
    const isPresetLast7 = startDate === last7Start && endDate === todayStr;
    const isPresetLast30 = startDate === last30Start && endDate === todayStr;
    const isPresetMonth = startDate === monthStart && endDate === todayStr;

    // Build export data JSON (embedded in page for client-side export)
    const exportData = {
      title: 'RepLab Daily Summary',
      period: displayLabel,
      summary: {
        'Total Users': stats.totalUsers,
        'New Signups': stats.newUsersCurrent,
        'New Signups (Prev)': stats.newUsersPrev,
        ...Object.fromEntries(stats.signupPlatforms.map(p => [`New Signups: ${p.label}`, p.count])),
        'Workouts': stats.workoutsCurrent,
        'Workouts (Prev)': stats.workoutsPrev,
        'Active Users': stats.activeUsersCurrent,
        'Active Users (Prev)': stats.activeUsersPrev,
        'Custom Exercises': customExercises.length,
        'Custom Exercises (Prev)': customExPrev,
        'Feedback': feedbackInRange.length,
        'Feedback (Prev)': feedbackPrev,
        'Errors': errorsInRange.length,
      },
      signups: stats.recentSignups.map(u => ({
        Name: [u.first_name, u.last_name].filter(Boolean).join(' ') || '—',
        Contact: u.email || u.phone || '—',
        Location: [u.signup_city, u.signup_state].filter(Boolean).join(', ') || '—',
        Platform: platformLabel(u.signup_platform),
        Time: timeCol(u.created_at),
      })),
      workouts: workoutDetails.map(w => ({
        User: [w.first_name, w.last_name].filter(Boolean).join(' ') || '—',
        Contact: w.email || '—',
        Template: w.template_name || '—',
        Time: timeCol(w.created_at),
      })),
      activeUsers: activeUserDetails.map(u => ({
        User: [u.first_name, u.last_name].filter(Boolean).join(' ') || '—',
        Contact: u.email || '—',
        Sessions: parseInt(u.session_count),
        'Last Active': timeCol(u.last_session),
      })),
      exercises: customExercises.map(e => ({
        Exercise: e.name,
        Muscle: e.muscle || '—',
        'Created By': [e.first_name, e.last_name].filter(Boolean).join(' ') || '—',
        Time: timeCol(e.created_at),
      })),
      feedback: feedbackInRange.map(f => ({
        Type: f.type === 'bug' ? 'Bug' : 'Idea',
        Message: f.message,
        From: [f.first_name, f.last_name].filter(Boolean).join(' ') || '—',
        Time: timeCol(f.created_at),
      })),
      errors: errorsInRange.map(e => ({
        Endpoint: `${e.method} ${e.url}`,
        Error: e.message,
        Time: fmtTime(e.timestamp),
      })),
    };

    res.send(adminPage('Daily Summary', `
    <style>
      .detail-section { margin-bottom:24px; }
      .detail-section .detail-body { display:block; }
      .clickable-count { color:#60a5fa; text-decoration:underline; cursor:pointer; }
      .clickable-count:hover { color:#93bbfc; }
      .date-controls { display:flex; flex-wrap:wrap; align-items:center; gap:10px; margin-top:10px; }
      .preset-bar { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; }
      .export-bar { display:flex; gap:8px; margin-bottom:16px; }
      .export-btn { display:inline-flex; align-items:center; gap:6px; padding:7px 14px; border-radius:8px; font-size:12px; font-weight:700; cursor:pointer; border:1px solid rgba(255,255,255,0.12); text-decoration:none; transition:all 0.15s; }
      .export-btn:hover { transform:translateY(-1px); }
      .export-btn.pdf { background:rgba(239,68,68,0.15); color:#ef4444; border-color:rgba(239,68,68,0.3); }
      .export-btn.pdf:hover { background:rgba(239,68,68,0.25); }
      .export-btn.excel { background:rgba(34,197,94,0.15); color:#22c55e; border-color:rgba(34,197,94,0.3); }
      .export-btn.excel:hover { background:rgba(34,197,94,0.25); }
    </style>
    <script id="exportData" type="application/json">${JSON.stringify(exportData).replace(/<\//g, '<\\/')}</script>
    <div class="breadcrumb" style="display:flex;justify-content:space-between;align-items:center;">
      <a href="/admin">← Dashboard</a>
      <div class="export-bar">
        <button onclick="exportPDF()" class="export-btn pdf">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
          PDF
        </button>
        <button onclick="exportExcel()" class="export-btn excel">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="16" y2="17"/><line x1="8" y1="9" x2="16" y2="9"/></svg>
          Excel
        </button>
      </div>
    </div>
    <div class="header">
      <h1>Daily Summary</h1>
      <p style="color:rgba(255,255,255,0.5);margin-top:4px;">${displayLabel}</p>

      <!-- Date controls -->
      <div class="date-controls">
        <a href="${prevUrl}" style="color:rgba(255,255,255,0.5);text-decoration:none;font-size:20px;padding:4px 8px;border-radius:6px;background:rgba(255,255,255,0.05);">&#8592;</a>
        <div style="display:flex;align-items:center;gap:6px;">
          <input type="date" id="startDate" value="${startDate}" max="${todayStr}" aria-label="Start date"
            style="background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.12);color:#fff;padding:6px 10px;border-radius:6px;font-size:13px;cursor:pointer;" />
          <span style="color:rgba(255,255,255,0.3);">to</span>
          <input type="date" id="endDate" value="${endDate}" max="${todayStr}" aria-label="End date"
            style="background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.12);color:#fff;padding:6px 10px;border-radius:6px;font-size:13px;cursor:pointer;" />
          <button onclick="applyRange()" style="background:rgba(96,165,250,0.2);border:1px solid rgba(96,165,250,0.4);color:#60a5fa;padding:6px 14px;border-radius:6px;font-size:13px;cursor:pointer;font-weight:600;">Go</button>
        </div>
        ${canGoNext ? `<a href="${nextUrl}" style="color:rgba(255,255,255,0.5);text-decoration:none;font-size:20px;padding:4px 8px;border-radius:6px;background:rgba(255,255,255,0.05);">&#8594;</a>` : `<span style="color:rgba(255,255,255,0.15);font-size:20px;padding:4px 8px;">&#8594;</span>`}
      </div>

      <!-- Presets -->
      <div class="preset-bar">
        ${presetBtn('Today', '/admin/daily-summary', isPresetToday)}
        ${presetBtn('Yesterday', `/admin/daily-summary?date=${yesterday}`, isPresetYesterday)}
        ${presetBtn('Last 7 Days', `/admin/daily-summary?start=${last7Start}&end=${todayStr}`, isPresetLast7)}
        ${presetBtn('Last 30 Days', `/admin/daily-summary?start=${last30Start}&end=${todayStr}`, isPresetLast30)}
        ${presetBtn('This Month', `/admin/daily-summary?start=${monthStart}&end=${todayStr}`, isPresetMonth)}
      </div>
    </div>

    <script>
    function applyRange() {
      var s = document.getElementById('startDate').value;
      var e = document.getElementById('endDate').value;
      if (!s) return;
      if (!e || e < s) e = s;
      if (s === e) {
        window.location.href = '/admin/daily-summary?date=' + s;
      } else {
        window.location.href = '/admin/daily-summary?start=' + s + '&end=' + e;
      }
    }
    function toggleDetail(id) {
      var el = document.getElementById(id);
      if (!el) return;
      el.style.display = el.style.display === 'none' ? 'block' : 'none';
      el.scrollIntoView({behavior:'smooth', block:'nearest'});
    }
    </script>

    <!-- Top-level stats -->
    <div class="stats">
      <div class="stat glass">
        <div class="value">${stats.totalUsers}</div>
        <div class="label">Total Users</div>
      </div>
      <div class="stat glass">
        <div class="value">${clickNum(stats.workoutsCurrent, 'detail-workouts')}</div>
        <div class="label">Workouts</div>
      </div>
      <div class="stat glass">
        <div class="value">${clickNum(stats.activeUsersCurrent, 'detail-active')}</div>
        <div class="label">Active Users</div>
      </div>
    </div>

    <!-- Comparison table -->
    <div class="glass" style="padding:20px;margin-bottom:24px;">
      <h3 style="font-size:14px;font-weight:700;margin-bottom:16px;color:rgba(255,255,255,0.6);text-transform:uppercase;letter-spacing:1px;">${isRange ? 'Period Comparison' : 'Day-over-Day'}</h3>
      <table style="width:100%;border-collapse:collapse;">
        <tr>
          <th style="text-align:left;padding:8px 12px;font-size:11px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.3);border-bottom:1px solid rgba(255,255,255,0.08);">Metric</th>
          <th style="text-align:right;padding:8px 12px;font-size:11px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.3);border-bottom:1px solid rgba(255,255,255,0.08);">${isSingleToday ? 'Today' : isRange ? 'Selected' : startDate}</th>
          <th style="text-align:right;padding:8px 12px;font-size:11px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.3);border-bottom:1px solid rgba(255,255,255,0.08);">${isSingleToday ? 'Yesterday' : 'Previous'}</th>
          <th style="text-align:right;padding:8px 12px;font-size:11px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.3);border-bottom:1px solid rgba(255,255,255,0.08);">Change</th>
        </tr>
        <tr>
          <td style="padding:10px 12px;font-size:14px;font-weight:600;">New Signups${stats.newUsersCurrent > 0 ? `<div style="font-size:11px;font-weight:400;color:rgba(255,255,255,0.4);margin-top:2px;">${platformSummary}</div>` : ''}</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;">${clickNum(stats.newUsersCurrent, 'detail-signups')}</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;color:rgba(255,255,255,0.4);">${stats.newUsersPrev}</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;">${delta(stats.newUsersCurrent, stats.newUsersPrev)}</td>
        </tr>
        <tr>
          <td style="padding:10px 12px;font-size:14px;font-weight:600;border-top:1px solid rgba(255,255,255,0.06);">Workouts Logged</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;border-top:1px solid rgba(255,255,255,0.06);">${clickNum(stats.workoutsCurrent, 'detail-workouts')}</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;color:rgba(255,255,255,0.4);border-top:1px solid rgba(255,255,255,0.06);">${stats.workoutsPrev}</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;border-top:1px solid rgba(255,255,255,0.06);">${delta(stats.workoutsCurrent, stats.workoutsPrev)}</td>
        </tr>
        <tr>
          <td style="padding:10px 12px;font-size:14px;font-weight:600;border-top:1px solid rgba(255,255,255,0.06);">Active Users</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;border-top:1px solid rgba(255,255,255,0.06);">${clickNum(stats.activeUsersCurrent, 'detail-active')}</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;color:rgba(255,255,255,0.4);border-top:1px solid rgba(255,255,255,0.06);">${stats.activeUsersPrev}</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;border-top:1px solid rgba(255,255,255,0.06);">${delta(stats.activeUsersCurrent, stats.activeUsersPrev)}</td>
        </tr>
        <tr>
          <td style="padding:10px 12px;font-size:14px;font-weight:600;border-top:1px solid rgba(255,255,255,0.06);">Custom Exercises</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;border-top:1px solid rgba(255,255,255,0.06);">${clickNum(customExercises.length, 'detail-exercises')}</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;color:rgba(255,255,255,0.4);border-top:1px solid rgba(255,255,255,0.06);">${customExPrev}</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;border-top:1px solid rgba(255,255,255,0.06);">${delta(customExercises.length, customExPrev)}</td>
        </tr>
        <tr>
          <td style="padding:10px 12px;font-size:14px;font-weight:600;border-top:1px solid rgba(255,255,255,0.06);">Errors</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;border-top:1px solid rgba(255,255,255,0.06);${errorsInRange.length > 0 ? 'color:#ef4444;' : ''}">${clickNum(errorsInRange.length, 'detail-errors')}</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;color:rgba(255,255,255,0.4);border-top:1px solid rgba(255,255,255,0.06);">—</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;border-top:1px solid rgba(255,255,255,0.06);">—</td>
        </tr>
        <tr>
          <td style="padding:10px 12px;font-size:14px;font-weight:600;border-top:1px solid rgba(255,255,255,0.06);">Feedback</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;border-top:1px solid rgba(255,255,255,0.06);">${clickNum(feedbackInRange.length, 'detail-feedback')}</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;color:rgba(255,255,255,0.4);border-top:1px solid rgba(255,255,255,0.06);">${feedbackPrev}</td>
          <td style="padding:10px 12px;font-size:14px;text-align:right;border-top:1px solid rgba(255,255,255,0.06);">${delta(feedbackInRange.length, feedbackPrev)}</td>
        </tr>
      </table>
      ${isRange ? `<p style="color:rgba(255,255,255,0.25);font-size:11px;margin-top:12px;">Compared to previous period: ${compLabel}</p>` : ''}
    </div>

    <!-- Detail: New Signups -->
    <div id="detail-signups" class="glass detail-section" style="padding:20px;display:none;">
      <h3 style="font-size:14px;font-weight:700;margin-bottom:16px;color:rgba(255,255,255,0.6);text-transform:uppercase;letter-spacing:1px;">New Signups (${stats.recentSignups.length})</h3>
      ${stats.recentSignups.length > 0 ? `
      <p style="color:rgba(255,255,255,0.5);font-size:12px;margin:-8px 0 12px;">${platformSummary}</p>
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;">
          <tr><th style="${thStyle}">Name</th><th style="${thStyle}">Contact</th><th style="${thStyle}">Location</th><th style="${thStyle}">Platform</th><th style="${thStyle}">Time</th></tr>
          ${signupRows}
        </table>
      </div>` : `<p style="color:rgba(255,255,255,0.3);font-size:13px;">No new signups in this period.</p>`}
    </div>

    <!-- Detail: Workouts -->
    <div id="detail-workouts" class="glass detail-section" style="padding:20px;display:none;">
      <h3 style="font-size:14px;font-weight:700;margin-bottom:16px;color:rgba(255,255,255,0.6);text-transform:uppercase;letter-spacing:1px;">Workouts Logged (${workoutDetails.length})</h3>
      ${workoutDetails.length > 0 ? `
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;">
          <tr><th style="${thStyle}">User</th><th style="${thStyle}">Contact</th><th style="${thStyle}">Template</th><th style="${thStyle}">Time</th></tr>
          ${workoutRows}
        </table>
      </div>` : `<p style="color:rgba(255,255,255,0.3);font-size:13px;">No workouts logged in this period.</p>`}
    </div>

    <!-- Detail: Active Users -->
    <div id="detail-active" class="glass detail-section" style="padding:20px;display:none;">
      <h3 style="font-size:14px;font-weight:700;margin-bottom:16px;color:rgba(255,255,255,0.6);text-transform:uppercase;letter-spacing:1px;">Active Users (${activeUserDetails.length})</h3>
      ${activeUserDetails.length > 0 ? `
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;">
          <tr><th style="${thStyle}">User</th><th style="${thStyle}">Contact</th><th style="${thStyle}text-align:center;">Sessions</th><th style="${thStyle}">Last Active</th></tr>
          ${activeUserRows}
        </table>
      </div>` : `<p style="color:rgba(255,255,255,0.3);font-size:13px;">No active users in this period.</p>`}
    </div>

    <!-- Detail: Custom Exercises -->
    <div id="detail-exercises" class="glass detail-section" style="padding:20px;display:none;">
      <h3 style="font-size:14px;font-weight:700;margin-bottom:16px;color:rgba(255,255,255,0.6);text-transform:uppercase;letter-spacing:1px;">Custom Exercises (${customExercises.length})</h3>
      ${customExercises.length > 0 ? `
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;">
          <tr><th style="${thStyle}">Exercise</th><th style="${thStyle}">Muscle</th><th style="${thStyle}">Created By</th><th style="${thStyle}">Time</th></tr>
          ${customExRows}
        </table>
      </div>` : `<p style="color:rgba(255,255,255,0.3);font-size:13px;">No custom exercises in this period.</p>`}
    </div>

    <!-- Detail: Feedback -->
    <div id="detail-feedback" class="glass detail-section" style="padding:20px;display:none;">
      <h3 style="font-size:14px;font-weight:700;margin-bottom:16px;color:rgba(255,255,255,0.6);text-transform:uppercase;letter-spacing:1px;">Feedback (${feedbackInRange.length})</h3>
      ${feedbackInRange.length > 0 ? `
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;">
          <tr><th style="${thStyle}">Type</th><th style="${thStyle}">Message</th><th style="${thStyle}">From</th><th style="${thStyle}">Time</th></tr>
          ${feedbackRows}
        </table>
      </div>` : `<p style="color:rgba(255,255,255,0.3);font-size:13px;">No feedback in this period.</p>`}
    </div>

    <!-- Detail: Errors -->
    <div id="detail-errors" class="glass detail-section" style="padding:20px;display:none;">
      <h3 style="font-size:14px;font-weight:700;margin-bottom:16px;color:${errorsInRange.length > 0 ? '#ef4444' : 'rgba(255,255,255,0.6)'};text-transform:uppercase;letter-spacing:1px;">Errors (${errorsInRange.length})</h3>
      ${errorsInRange.length > 0 ? `
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;">
          <tr><th style="${thStyle}">Endpoint</th><th style="${thStyle}">Error</th><th style="${thStyle}">Time</th></tr>
          ${errorRows}
        </table>
      </div>` : `<p style="color:#4ade80;font-size:13px;">No errors in this period.</p>${!isSingleToday ? '<p style="color:rgba(255,255,255,0.25);font-size:11px;margin-top:8px;">Note: Error logs are only available in real-time for the current day.</p>' : ''}`}
    </div>

    <!-- Export libraries -->
    <script src="https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js"></script>
    <script src="https://unpkg.com/jspdf@2.5.2/dist/jspdf.umd.min.js"></script>
    <script src="https://unpkg.com/jspdf-autotable@3.8.4/dist/jspdf.plugin.autotable.min.js"></script>
    <script>
    function getExportData() {
      return JSON.parse(document.getElementById('exportData').textContent);
    }

    function exportExcel() {
      try {
        if (typeof XLSX === 'undefined') {
          alert('Excel library is still loading. Please wait a moment and try again.');
          return;
        }
        var d = getExportData();
        var wb = XLSX.utils.book_new();

        // Summary sheet
        var summaryRows = Object.entries(d.summary).map(function(e) { return { Metric: e[0], Value: e[1] }; });
        var ws = XLSX.utils.json_to_sheet(summaryRows);
        ws['!cols'] = [{ wch: 24 }, { wch: 12 }];
        XLSX.utils.book_append_sheet(wb, ws, 'Summary');

        // Detail sheets
        var sheets = [
          ['New Signups', d.signups],
          ['Workouts', d.workouts],
          ['Active Users', d.activeUsers],
          ['Custom Exercises', d.exercises],
          ['Feedback', d.feedback],
          ['Errors', d.errors],
        ];
        sheets.forEach(function(s) {
          if (s[1] && s[1].length > 0) {
            var sheet = XLSX.utils.json_to_sheet(s[1]);
            sheet['!cols'] = Object.keys(s[1][0]).map(function() { return { wch: 20 }; });
            XLSX.utils.book_append_sheet(wb, sheet, s[0]);
          }
        });

        var filename = 'REPLAB_Summary_' + document.getElementById('startDate').value + '.xlsx';
        XLSX.writeFile(wb, filename);
      } catch (err) {
        alert('Excel export failed: ' + err.message);
      }
    }

    function exportPDF() {
      try {
        if (!window.jspdf || !window.jspdf.jsPDF) {
          alert('PDF library is still loading. Please wait a moment and try again.');
          return;
        }
        var d = getExportData();
        var jsPDF = window.jspdf.jsPDF;
        var doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
        var pageW = doc.internal.pageSize.getWidth();
        var y = 16;

        // Title
        doc.setFontSize(18);
        doc.setFont(undefined, 'bold');
        doc.text('RepLab Daily Summary', 14, y);
        y += 8;
        doc.setFontSize(11);
        doc.setFont(undefined, 'normal');
        doc.setTextColor(120);
        doc.text(d.period, 14, y);
        y += 10;

        // Summary table
        doc.setTextColor(0);
        var summaryBody = [];
        var keys = Object.keys(d.summary);
        for (var i = 0; i < keys.length; i += 2) {
          var row = [keys[i], String(d.summary[keys[i]])];
          if (keys[i + 1]) {
            row.push(keys[i + 1], String(d.summary[keys[i + 1]]));
          } else {
            row.push('', '');
          }
          summaryBody.push(row);
        }
        doc.autoTable({
          startY: y,
          head: [['Metric', 'Value', 'Metric', 'Value']],
          body: summaryBody,
          theme: 'grid',
          headStyles: { fillColor: [30, 30, 30], textColor: 255, fontStyle: 'bold', fontSize: 9 },
          bodyStyles: { fontSize: 9 },
          alternateRowStyles: { fillColor: [245, 245, 245] },
          columnStyles: { 0: { fontStyle: 'bold', cellWidth: 40 }, 1: { cellWidth: 25 }, 2: { fontStyle: 'bold', cellWidth: 40 }, 3: { cellWidth: 25 } },
          margin: { left: 14, right: 14 },
        });
        y = doc.lastAutoTable.finalY + 10;

        // Detail sections
        var sections = [
          ['New Signups (' + d.signups.length + ')', d.signups],
          ['Workouts (' + d.workouts.length + ')', d.workouts],
          ['Active Users (' + d.activeUsers.length + ')', d.activeUsers],
          ['Custom Exercises (' + d.exercises.length + ')', d.exercises],
          ['Feedback (' + d.feedback.length + ')', d.feedback],
          ['Errors (' + d.errors.length + ')', d.errors],
        ];

        sections.forEach(function(sec) {
          if (!sec[1] || sec[1].length === 0) return;
          if (y > 260) { doc.addPage(); y = 16; }
          doc.setFontSize(12);
          doc.setFont(undefined, 'bold');
          doc.setTextColor(0);
          doc.text(sec[0], 14, y);
          y += 2;
          var heads = Object.keys(sec[1][0]);
          var body = sec[1].map(function(row) { return heads.map(function(h) { return String(row[h]); }); });
          doc.autoTable({
            startY: y,
            head: [heads],
            body: body,
            theme: 'striped',
            headStyles: { fillColor: [30, 30, 30], textColor: 255, fontStyle: 'bold', fontSize: 8 },
            bodyStyles: { fontSize: 8 },
            margin: { left: 14, right: 14 },
          });
          y = doc.lastAutoTable.finalY + 10;
        });

        // Footer
        var pages = doc.internal.getNumberOfPages();
        for (var p = 1; p <= pages; p++) {
          doc.setPage(p);
          doc.setFontSize(8);
          doc.setTextColor(160);
          doc.text('RepLab Admin — Generated ' + new Date().toLocaleString(), 14, doc.internal.pageSize.getHeight() - 8);
          doc.text('Page ' + p + ' of ' + pages, pageW - 14, doc.internal.pageSize.getHeight() - 8, { align: 'right' });
        }

        var filename = 'REPLAB_Summary_' + document.getElementById('startDate').value + '.pdf';
        doc.save(filename);
      } catch (err) {
        alert('PDF export failed: ' + err.message);
      }
    }
    </script>
    `));
  } catch (err) {
    res.status(500).send(adminPage('Daily Summary', `
      <div class="breadcrumb"><a href="/admin">← Dashboard</a></div>
      <div class="glass" style="padding:20px;border-left:3px solid #ef4444;">
        <p style="color:#ef4444;">Failed to load daily summary: ${err.message}</p>
      </div>
    `));
  }
});

// POST /admin/test-daily-summary — send the daily summary email now
router.post('/test-daily-summary', adminAuth, async (req, res) => {
  try {
    const stats = await db.getDailyStats();
    await sendDailySummaryEmail(stats);
    res.json({ ok: true, message: 'Daily summary email sent' });
  } catch (err) {
    console.error('Test daily summary error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── Trainer Application Management ───

// List trainer applications
router.get('/trainer-applications', adminAuth, async (req, res) => {
  try {
    const status = req.query.status || 'pending';
    const { rows } = await pool.query(
      `SELECT ta.id, ta.user_id, ta.message, ta.specialties, ta.status, ta.created_at, ta.reviewed_at,
              u.email, u.phone, u.first_name, u.last_name, u.username, u.plan, u.role
       FROM trainer_applications ta
       JOIN users u ON ta.user_id = u.id
       WHERE ta.status = $1
       ORDER BY ta.created_at DESC`,
      [status]
    );
    if (req.headers.accept?.includes('application/json')) {
      return res.json({ applications: rows });
    }
    // HTML response for admin dashboard
    const appRows = rows.map(a => `
      <tr>
        <td>${a.first_name || ''} ${a.last_name || ''}</td>
        <td>${a.email || a.phone}</td>
        <td>${a.username || '—'}</td>
        <td>${a.plan}</td>
        <td>${a.specialties?.length ? esc(a.specialties.join(', ')) : '—'}</td>
        <td>${a.message || '—'}</td>
        <td>${new Date(a.created_at).toLocaleDateString()}</td>
        <td>
          ${a.status === 'pending' ? `
            <form method="POST" action="/admin/trainer-applications/${a.id}/approve" style="display:inline">
              <button type="submit" class="btn btn-sm" style="background:#22c55e;color:#fff;padding:4px 12px;border-radius:6px;border:none;cursor:pointer">Approve</button>
            </form>
            <form method="POST" action="/admin/trainer-applications/${a.id}/deny" style="display:inline;margin-left:4px">
              <button type="submit" class="btn btn-sm" style="background:#ef4444;color:#fff;padding:4px 12px;border-radius:6px;border:none;cursor:pointer">Deny</button>
            </form>
          ` : a.status}
        </td>
      </tr>
    `).join('');
    res.send(`<!DOCTYPE html><html><head><title>Trainer Applications</title>
      <link rel="icon" type="image/jpeg" href="/RepLabLogo4.jpg">
      <link rel="apple-touch-icon" href="/RepLabLogo4.jpg">
      <style>body{font-family:system-ui;background:#0a0a0a;color:#fff;padding:20px}table{width:100%;border-collapse:collapse}th,td{padding:8px 12px;text-align:left;border-bottom:1px solid rgba(255,255,255,0.1)}th{color:#888;font-size:12px;text-transform:uppercase}a{color:#ef4444;text-decoration:none}.tabs{display:flex;gap:8px;margin-bottom:16px}.tab{padding:6px 16px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);color:#999;text-decoration:none;font-size:13px}.tab.active{background:rgba(239,68,68,0.1);color:#ef4444;border-color:rgba(239,68,68,0.3)}</style>
    </head><body>
      <p><a href="/admin">&larr; Back to Admin</a></p>
      <h2>Trainer Applications</h2>
      <div class="tabs">
        <a class="tab ${status === 'pending' ? 'active' : ''}" href="?status=pending">Pending</a>
        <a class="tab ${status === 'approved' ? 'active' : ''}" href="?status=approved">Approved</a>
        <a class="tab ${status === 'denied' ? 'active' : ''}" href="?status=denied">Denied</a>
      </div>
      <table><thead><tr><th>Name</th><th>Email/Phone</th><th>Username</th><th>Plan</th><th>Training Type</th><th>Message</th><th>Applied</th><th>Action</th></tr></thead>
      <tbody>${appRows || '<tr><td colspan="7" style="text-align:center;padding:20px;color:#666">No applications</td></tr>'}</tbody></table>
    </body></html>`);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Approve trainer application
router.post('/trainer-applications/:id/approve', adminAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { id } = req.params;
    const { rows } = await client.query('SELECT user_id, specialties FROM trainer_applications WHERE id = $1', [id]);
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Application not found' });
    }

    const userId = rows[0].user_id;
    await client.query("UPDATE trainer_applications SET status = 'approved', reviewed_at = NOW() WHERE id = $1", [id]);
    await client.query("UPDATE users SET role = 'trainer' WHERE id = $1", [userId]);
    // The training types picked on the application become the profile's
    // tags, which Trainer Central's filter pills match on. Older applications
    // have none: leave any existing tags alone then.
    const types = cleanTrainerTypes(rows[0].specialties);
    if (types.length) {
      await client.query(
        `INSERT INTO trainer_profiles (user_id, tags) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET tags = EXCLUDED.tags, updated_at = NOW()`,
        [userId, types]
      );
    }
    await client.query('COMMIT');

    if (req.headers.accept?.includes('application/json')) {
      return res.json({ message: 'Application approved' });
    }
    res.redirect('/admin/trainers');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  } finally {
    client.release();
  }
});

// Deny trainer application
router.post('/trainer-applications/:id/deny', adminAuth, async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query("UPDATE trainer_applications SET status = 'denied', reviewed_at = NOW() WHERE id = $1", [id]);

    if (req.headers.accept?.includes('application/json')) {
      return res.json({ message: 'Application denied' });
    }
    res.redirect('/admin/trainers');
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Revoke trainer role (set back to client)
router.post('/users/:id/revoke-trainer', adminAuth, async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query("UPDATE users SET role = 'client' WHERE id = $1", [id]);
    if (req.headers.accept?.includes('application/json')) {
      return res.json({ message: 'Trainer role revoked' });
    }
    res.redirect('/admin/trainer-applications?status=approved');
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Demo-video review statuses for the Exercise Library "Review" dropdown.
const REVIEW_OPTIONS = [
  ['', '—'],
  ['checked', 'Checked'],
  ['good_enough', 'Good enough'],
  ['needs_ai', 'Needs AI check'],
  ['needs_video', 'Needs new video'],
  ['remove_video', 'Remove video'],
];
const REVIEW_COLORS = { checked: '#22c55e', good_enough: '#a3e635', needs_ai: '#60a5fa', needs_video: '#f59e0b', remove_video: '#ef4444' };

// A CDN video (Will's own recordings on replab-media) is stored in
// exercises.video_id as a full URL; a YouTube video is a bare video ID.
function videoKind(videoId) {
  if (!videoId) return 'none';
  return /^https?:\/\//i.test(videoId) ? 'cdn' : 'youtube';
}
function videoStatusHtml(videoId, id) {
  const kind = videoKind(videoId);
  if (kind === 'none') return '<span style="color:#ef4444;font-weight:600;">No video</span>';
  if (kind === 'cdn') {
    const file = String(videoId).split('/').pop();
    return '<div><span style="color:#38bdf8;font-weight:700;">&#9679; CDN video</span><br><a href="' + escAttr(videoId) + '" target="_blank" rel="noopener" id="url-' + id + '" style="color:rgba(255,255,255,0.3);font-size:10px;font-family:monospace;text-decoration:none;word-break:break-all;" title="' + escAttr(videoId) + '">' + escAttr(file) + '</a></div>';
  }
  return '<div><span style="color:#22c55e;font-weight:600;">&#10003; YouTube</span><br><a href="https://www.youtube.com/watch?v=' + escAttr(videoId) + '" target="_blank" id="url-' + id + '" style="color:rgba(255,255,255,0.3);font-size:10px;font-family:monospace;text-decoration:none;word-break:break-all;" title="Click to open">youtube.com/watch?v=' + escAttr(videoId) + '</a></div>';
}
const escAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// GET /admin/exercise-library — View all exercises and video mappings.
// Query string:
//   ?filter=master  -> only created_by IS NULL
//   ?filter=custom  -> only is_custom = TRUE
//   ?filter=both    -> everything (default)
router.get('/exercise-library', adminAuth, async (req, res) => {
  try {
    const filter = ['master', 'custom', 'both'].includes(req.query.filter) ? req.query.filter : 'both';
    let whereClause = '';
    if (filter === 'master') whereClause = 'WHERE e.created_by IS NULL';
    else if (filter === 'custom') whereClause = 'WHERE e.is_custom = TRUE';
    // LEFT JOIN users so custom rows can show their owner. Master rows
    // (created_by IS NULL) get a NULL join result, which the template
    // treats as no-owner.
    const { rows } = await pool.query(
      `SELECT e.id, e.name, e.muscle_group, e.is_custom, e.tags, e.video_id,
              e.video_linked_by, e.video_review,
              e.created_by, u.email AS owner_email, u.first_name AS owner_first
       FROM exercises e
       LEFT JOIN users u ON u.id = e.created_by
       ${whereClause}
       ORDER BY e.name ASC`
    );
    const muscleGroups = await db.getMuscleGroups();

    const exercises = rows.map(e => ({
      id: e.id,
      name: e.name,
      muscle: e.muscle_group,
      isCustom: e.is_custom,
      tags: e.tags || [],
      video_id: e.video_id || '',
      videoLinkedBy: e.video_linked_by || '',
      videoReview: e.video_review || '',
      ownerEmail: e.owner_email || '',
      ownerFirst: e.owner_first || '',
      createdBy: e.created_by,
    }));

    const totalExercises = exercises.length;
    const mappedCount = exercises.filter(e => e.video_id).length;
    const unmappedCount = totalExercises - mappedCount;
    const cdnCount = exercises.filter(e => videoKind(e.video_id) === 'cdn').length;
    const youtubeOnlyCount = mappedCount - cdnCount;

    const exerciseRows = exercises.map(e => {
      const videoId = e.video_id;
      const kind = videoKind(videoId);
      const ownerLabel = e.ownerEmail
        ? `${e.ownerFirst ? e.ownerFirst + ' · ' : ''}${e.ownerEmail}`
        : '';
      const kindFilter = e.isCustom ? 'custom' : 'master';
      return `
        <div class="ex-row" data-exercise-row data-id="${e.id}" data-name="${e.name.toLowerCase()}" data-muscle="${(e.muscle || '').toLowerCase()}" data-has-video="${videoId ? 'yes' : 'no'}" data-video-kind="${kind}" data-video-id="${(videoId || '').toLowerCase()}" data-kind="${kindFilter}" data-is-custom="${e.isCustom ? '1' : '0'}" data-review="${e.videoReview}">
          <input
            type="checkbox"
            class="ex-merge-check"
            data-ex-id="${e.id}"
            data-ex-name="${e.name.replace(/"/g, '&quot;')}"
            style="margin-right:8px;width:16px;height:16px;accent-color:#a855f7;cursor:pointer;flex-shrink:0;"
            onchange="toggleMergeSelect(this)"
            title="Select for merge"
            aria-label="Select ${e.name.replace(/"/g, '&quot;')} for merge"
          />
          <div style="flex:1;min-width:0;">
            <div style="display:flex;align-items:center;gap:6px;">
              <input
                type="text"
                id="name-${e.id}"
                value="${e.name.replace(/"/g, '&quot;')}"
                style="font-weight:600;color:#fff;font-size:14px;background:none;border:1px solid transparent;border-radius:6px;padding:2px 6px;outline:none;font-family:inherit;width:100%;"
                onfocus="this.style.borderColor='rgba(255,255,255,0.2)';this.style.background='rgba(255,255,255,0.04)'"
                onblur="this.style.borderColor='transparent';this.style.background='none';renameExercise(${e.id})"
                onkeydown="if(event.key==='Enter'){this.blur()}"
                aria-label="Exercise name"
              />${e.isCustom ? `<span style="font-size:10px;color:rgba(168,85,247,0.8);font-weight:700;white-space:nowrap;">CUSTOM</span><button onclick="promoteToMaster(${e.id}, ${JSON.stringify(e.name).replace(/"/g, '&quot;')})" title="Promote to master library" style="font-size:10px;padding:2px 8px;border-radius:6px;background:rgba(34,197,94,0.15);border:1px solid rgba(34,197,94,0.3);color:#22c55e;font-weight:700;cursor:pointer;white-space:nowrap;">&#9650; Promote</button>` : ''}
            </div>
            <div style="font-size:11px;color:rgba(255,255,255,0.4);margin-top:2px;padding-left:6px;">${e.muscle || 'Unknown'}${ownerLabel ? ` · <span style="color:rgba(168,85,247,0.7);">owner: ${ownerLabel}</span>` : ''}</div>
          </div>
          <div class="video-status" style="flex-shrink:0;margin-right:12px;">
            ${videoStatusHtml(videoId, e.id)}
          </div>
          <div class="linked-by-cell" style="flex-shrink:0;margin-right:12px;min-width:130px;">
            <div style="font-size:9px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.35);font-weight:600;margin-bottom:2px;">Linked By</div>
            <select
              id="linked-by-${e.id}"
              onchange="updateLinkedBy(${e.id}, this.value)"
              aria-label="Who linked this video"
              style="width:100%;padding:5px 8px;border-radius:6px;border:1px solid rgba(255,255,255,0.1);background:#111;color:#fff;font-size:11px;font-family:inherit;cursor:pointer;outline:none;"
            >
              <option value="" style="background:#111;" ${!e.videoLinkedBy ? 'selected' : ''}>&mdash;</option>
              <option value="admin" style="background:#111;" ${e.videoLinkedBy === 'admin' ? 'selected' : ''}>Admin</option>
              <option value="claude_code" style="background:#111;" ${e.videoLinkedBy === 'claude_code' ? 'selected' : ''}>Claude Code</option>
            </select>
          </div>
          <div class="review-cell" style="flex-shrink:0;margin-right:12px;min-width:150px;">
            <div style="font-size:9px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.35);font-weight:600;margin-bottom:2px;">Review</div>
            <select
              id="review-${e.id}"
              onchange="updateReview(${e.id}, this.value)"
              aria-label="Video review status"
              style="width:100%;padding:5px 8px;border-radius:6px;border:1px solid rgba(255,255,255,0.1);background:#111;color:${REVIEW_COLORS[e.videoReview] || '#fff'};font-size:11px;font-weight:600;font-family:inherit;cursor:pointer;outline:none;"
            >
              ${REVIEW_OPTIONS.map(([val, label]) => `<option value="${val}" style="background:#111;color:#fff;" ${e.videoReview === val ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
            <input
              type="text"
              id="video-${e.id}"
              value="${escAttr(videoId)}"
              placeholder="YouTube ID or CDN URL"
              style="width:180px;padding:6px 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.04);color:#fff;font-size:12px;font-family:monospace;"
              aria-label="YouTube video ID"
            />
            <button
              onclick="saveVideo(${e.id})"
              style="padding:6px 12px;border-radius:8px;background:rgba(34,197,94,0.15);border:1px solid rgba(34,197,94,0.3);color:#22c55e;font-size:11px;font-weight:600;cursor:pointer;"
            >
              Save
            </button>
            ${kind === 'cdn'
              ? `<a href="${escAttr(videoId)}" target="_blank" rel="noopener" style="color:#22c55e;font-size:11px;font-weight:600;text-decoration:none;white-space:nowrap;" title="${escAttr(videoId)}">&#9654; Watch</a>`
              : videoId
              ? `<a href="https://www.youtube.com/watch?v=${videoId}" target="_blank" class="video-link" data-video-id="${videoId}" style="color:#22c55e;font-size:11px;font-weight:600;text-decoration:none;cursor:pointer;white-space:nowrap;" title="https://www.youtube.com/watch?v=${videoId}">&#9654; Watch</a>`
              : ''
            }
            <button
              onclick="deleteExercise(${e.id}, '${e.name.replace(/'/g, "\\'")}')"
              style="padding:6px 10px;border-radius:8px;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.2);color:#ef4444;font-size:11px;font-weight:600;cursor:pointer;margin-left:4px;"
              onmouseover="this.style.background='rgba(239,68,68,0.2)'"
              onmouseout="this.style.background='rgba(239,68,68,0.1)'"
            >
              Delete
            </button>
          </div>
        </div>`;
    }).join('');

    const filterBtn = (val, label) => {
      const active = filter === val;
      return `<a href="/admin/exercise-library?filter=${val}" style="padding:8px 14px;border-radius:8px;border:1px solid ${active ? 'rgba(168,85,247,0.5)' : 'rgba(255,255,255,0.1)'};background:${active ? 'rgba(168,85,247,0.18)' : 'rgba(255,255,255,0.03)'};color:${active ? '#c084fc' : 'rgba(255,255,255,0.7)'};font-size:12px;font-weight:700;text-decoration:none;text-transform:uppercase;letter-spacing:0.5px;">${label}</a>`;
    };

    res.send(adminPage('Exercise Library', `
      <h1 style="font-size:28px;font-weight:800;letter-spacing:-0.5px;">Exercise Library</h1>
      <p style="color:rgba(255,255,255,0.4);margin-top:4px;font-size:14px;">All exercises and their video mappings</p>

      <div style="display:flex;gap:8px;margin-top:16px;align-items:center;flex-wrap:wrap;">
        <span style="font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:600;margin-right:4px;">Show:</span>
        ${filterBtn('both', 'All')}
        ${filterBtn('master', 'Master Only')}
        ${filterBtn('custom', 'Customs Only')}
        <a href="/admin/exercise-health" style="margin-left:auto;padding:8px 14px;border-radius:8px;border:1px solid rgba(34,197,94,0.3);background:rgba(34,197,94,0.1);color:#22c55e;font-size:12px;font-weight:700;text-decoration:none;">&#9829; Health Check</a>
      </div>

      <div style="display:flex;gap:12px;margin-top:16px;flex-wrap:wrap;">
        <div class="glass" style="padding:16px 20px;border-radius:12px;flex:1;min-width:140px;">
          <div style="font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:600;">${filter === 'master' ? 'Master' : filter === 'custom' ? 'Custom' : 'Total'} Exercises</div>
          <div style="font-size:28px;font-weight:800;margin-top:4px;">${totalExercises}</div>
        </div>
        <div class="glass" style="padding:16px 20px;border-radius:12px;flex:1;min-width:140px;border-color:rgba(34,197,94,0.2);">
          <div style="font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:600;">Mapped Videos</div>
          <div style="font-size:28px;font-weight:800;margin-top:4px;color:#22c55e;">${mappedCount}</div>
        </div>
        <div class="glass" style="padding:16px 20px;border-radius:12px;flex:1;min-width:140px;border-color:rgba(56,189,248,0.25);">
          <div style="font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:600;">CDN Videos</div>
          <div style="font-size:28px;font-weight:800;margin-top:4px;color:#38bdf8;">${cdnCount}<span style="font-size:13px;font-weight:600;color:rgba(255,255,255,0.4);"> of ${totalExercises}</span></div>
          <div style="font-size:11px;color:rgba(255,255,255,0.4);margin-top:2px;">${youtubeOnlyCount} YouTube only &middot; ${unmappedCount} none</div>
        </div>
        <div class="glass" style="padding:16px 20px;border-radius:12px;flex:1;min-width:140px;border-color:rgba(239,68,68,0.2);">
          <div style="font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:600;">Unmapped</div>
          <div style="font-size:28px;font-weight:800;margin-top:4px;color:#ef4444;">${unmappedCount}</div>
        </div>
      </div>

      <!-- Merge sticky bar — fixed at the bottom while 2+ exercises are
           checked. Picking the winner button closes the bar and runs the
           merge transactionally on the server. -->
      <div id="merge-bar" style="display:none;position:fixed;bottom:0;left:0;right:0;z-index:9000;padding:14px 24px;background:rgba(18,18,18,0.96);border-top:1px solid rgba(168,85,247,0.35);box-shadow:0 -12px 32px rgba(0,0,0,0.5);backdrop-filter:blur(10px);">
        <div style="max-width:1200px;margin:0 auto;display:flex;align-items:center;gap:16px;flex-wrap:wrap;">
          <div style="flex:1;min-width:200px;">
            <div style="font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(168,85,247,0.8);font-weight:700;">Merge Duplicates</div>
            <div id="merge-summary" style="font-size:13px;color:rgba(255,255,255,0.7);margin-top:4px;"></div>
          </div>
          <div id="merge-actions" style="display:flex;gap:8px;flex-wrap:wrap;"></div>
          <button onclick="clearMergeSelection()" style="padding:8px 14px;border-radius:8px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.15);color:rgba(255,255,255,0.7);font-size:12px;font-weight:700;cursor:pointer;">Cancel</button>
        </div>
      </div>

      <!-- Muscle group pills — same filter as the "All Muscles" dropdown below;
           the two stay in sync. Built from the groups on this page. -->
      <div id="ex-muscle-pills" role="group" aria-label="Filter by muscle group" style="display:flex;gap:6px;margin-top:24px;flex-wrap:wrap;"></div>

      <div style="display:flex;gap:12px;margin-top:12px;align-items:center;flex-wrap:wrap;">
        <input type="text" id="ex-search" placeholder="Search by exercise name or YouTube ID..." aria-label="Search exercises by name or YouTube ID" style="flex:1;min-width:200px;padding:10px 16px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.06);color:#fff;font-size:14px;font-family:inherit;outline:none;" />
        <select id="ex-muscle-filter" aria-label="Filter by muscle group" style="padding:10px 16px;border-radius:10px;border:1px solid rgba(255,255,255,0.1);background:#111;color:#fff;font-size:14px;font-family:inherit;outline:none;">
          <option value="" style="background:#111;color:#fff;">All Muscles</option>
        </select>
      </div>

      <!-- Video-status filter: All / Has Video / No Video / CDN Video / Needs CDN
           Video. "No Video" finds exercises that need any link; "Needs CDN
           Video" (YouTube only + none) is what Will still has to record. -->
      <div style="display:flex;gap:8px;margin-top:12px;align-items:center;flex-wrap:wrap;" role="group" aria-label="Filter by video status">
        <span style="font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:600;margin-right:4px;">Video:</span>
        <button type="button" class="video-filter-btn" data-video-filter="all" aria-pressed="true" onclick="setVideoFilter('all')" style="padding:8px 14px;border-radius:8px;border:1px solid rgba(168,85,247,0.5);background:rgba(168,85,247,0.18);color:#c084fc;font-size:12px;font-weight:700;cursor:pointer;text-transform:uppercase;letter-spacing:0.5px;">All</button>
        <button type="button" class="video-filter-btn" data-video-filter="mapped" aria-pressed="false" onclick="setVideoFilter('mapped')" style="padding:8px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.03);color:rgba(255,255,255,0.7);font-size:12px;font-weight:700;cursor:pointer;text-transform:uppercase;letter-spacing:0.5px;">&#10003; Has Video</button>
        <button type="button" class="video-filter-btn" data-video-filter="unmapped" aria-pressed="false" onclick="setVideoFilter('unmapped')" style="padding:8px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.03);color:rgba(255,255,255,0.7);font-size:12px;font-weight:700;cursor:pointer;text-transform:uppercase;letter-spacing:0.5px;">&#10007; No Video</button>
        <button type="button" class="video-filter-btn" data-video-filter="cdn" aria-pressed="false" onclick="setVideoFilter('cdn')" style="padding:8px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.03);color:rgba(255,255,255,0.7);font-size:12px;font-weight:700;cursor:pointer;text-transform:uppercase;letter-spacing:0.5px;">&#9679; CDN Video</button>
        <button type="button" class="video-filter-btn" data-video-filter="needs_cdn" aria-pressed="false" onclick="setVideoFilter('needs_cdn')" title="YouTube only or no video — still needs Will's own recording" style="padding:8px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.03);color:rgba(255,255,255,0.7);font-size:12px;font-weight:700;cursor:pointer;text-transform:uppercase;letter-spacing:0.5px;">Needs CDN Video</button>
        <span style="font-size:10px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:600;margin:0 4px 0 16px;">Review:</span>
        <select id="ex-review-filter" aria-label="Filter by review status" style="padding:8px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:#111;color:#fff;font-size:12px;font-family:inherit;outline:none;">
          <option value="all" style="background:#111;">All</option>
          <option value="none" style="background:#111;">— No status yet</option>
          <option value="not_checked" style="background:#111;">Not checked (has video)</option>
          ${REVIEW_OPTIONS.filter(([val]) => val).map(([val, label]) => `<option value="${val}" style="background:#111;">${label}</option>`).join('')}
        </select>
        <button type="button" class="review-quick-btn" data-review-quick="checked" onclick="setReviewFilter('checked')" style="padding:8px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.03);color:rgba(255,255,255,0.7);font-size:12px;font-weight:700;cursor:pointer;text-transform:uppercase;letter-spacing:0.5px;">&#10003; Checked</button>
        <button type="button" class="review-quick-btn" data-review-quick="good_enough" onclick="setReviewFilter('good_enough')" style="padding:8px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.03);color:rgba(255,255,255,0.7);font-size:12px;font-weight:700;cursor:pointer;text-transform:uppercase;letter-spacing:0.5px;">Good enough</button>
        <button type="button" class="review-quick-btn" data-review-quick="none" onclick="setReviewFilter('none')" style="padding:8px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.03);color:rgba(255,255,255,0.7);font-size:12px;font-weight:700;cursor:pointer;text-transform:uppercase;letter-spacing:0.5px;">No status</button>
        <button type="button" class="review-quick-btn" data-review-quick="not_checked" onclick="setReviewFilter('not_checked')" style="padding:8px 14px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.03);color:rgba(255,255,255,0.7);font-size:12px;font-weight:700;cursor:pointer;text-transform:uppercase;letter-spacing:0.5px;">Not checked</button>
        <span id="review-counts" style="font-size:11px;color:rgba(255,255,255,0.35);margin-left:8px;"></span>
      </div>

      <div style="margin-top:12px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <div style="font-size:12px;color:rgba(255,255,255,0.3);" id="ex-count"></div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <a href="/admin/exercise-library/export.xlsx" style="padding:8px 16px;border-radius:10px;background:rgba(34,197,94,0.15);border:1px solid rgba(34,197,94,0.3);color:#22c55e;font-size:12px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:6px;text-decoration:none;" onmouseover="this.style.background='rgba(34,197,94,0.25)'" onmouseout="this.style.background='rgba(34,197,94,0.15)'">
            <span style="font-size:14px;line-height:1;">&#8595;</span> Download Excel
          </a>
          <button onclick="document.getElementById('add-ex-form').style.display=document.getElementById('add-ex-form').style.display==='none'?'flex':'none'" style="padding:8px 16px;border-radius:10px;background:rgba(168,85,247,0.15);border:1px solid rgba(168,85,247,0.3);color:#a855f7;font-size:12px;font-weight:700;cursor:pointer;display:flex;align-items:center;gap:6px;" onmouseover="this.style.background='rgba(168,85,247,0.25)'" onmouseout="this.style.background='rgba(168,85,247,0.15)'">
            <span style="font-size:16px;line-height:1;">+</span> Add Exercise
          </button>
        </div>
      </div>

      <div id="add-ex-form" style="display:none;margin-top:12px;padding:16px;border-radius:12px;border:1px solid rgba(168,85,247,0.3);background:rgba(168,85,247,0.05);gap:10px;flex-wrap:wrap;align-items:flex-end;">
        <div style="flex:1;min-width:180px;">
          <label for="add-ex-name" style="font-size:10px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.4);font-weight:600;display:block;margin-bottom:4px;">Exercise Name *</label>
          <input type="text" id="add-ex-name" placeholder="e.g. Barbell Curl" required style="width:100%;padding:8px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.04);color:#fff;font-size:13px;font-family:inherit;outline:none;box-sizing:border-box;" />
        </div>
        <div style="min-width:160px;">
          <label for="add-ex-muscle" style="font-size:10px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.4);font-weight:600;display:block;margin-bottom:4px;">Muscle Group *</label>
          <select id="add-ex-muscle" style="width:100%;padding:8px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:#111;color:#fff;font-size:13px;font-family:inherit;outline:none;">
            ${muscleGroups.map(g => '<option value="' + g + '" style="background:#111;color:#fff;">' + g + '</option>').join('')}
            <option value="Other" style="background:#111;color:#fff;">Other</option>
          </select>
        </div>
        <div style="min-width:180px;">
          <label for="add-ex-video" style="font-size:10px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.4);font-weight:600;display:block;margin-bottom:4px;">YouTube Video ID (optional)</label>
          <input type="text" id="add-ex-video" placeholder="e.g. tuwHzzPdaGc" style="width:100%;padding:8px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.04);color:#fff;font-size:13px;font-family:monospace;outline:none;box-sizing:border-box;" />
        </div>
        <button onclick="addExercise()" style="padding:8px 20px;border-radius:8px;background:rgba(168,85,247,0.3);border:1px solid rgba(168,85,247,0.5);color:#a855f7;font-size:13px;font-weight:700;cursor:pointer;white-space:nowrap;" onmouseover="this.style.background='rgba(168,85,247,0.4)'" onmouseout="this.style.background='rgba(168,85,247,0.3)'">Add</button>
      </div>

      <div class="glass" style="margin-top:16px;border-radius:14px;overflow:hidden;max-height:70vh;overflow-y:auto;">
        <div id="ex-list">
          ${exerciseRows}
        </div>
      </div>

      <div id="video-modal" style="display:none;position:fixed;inset:0;z-index:9999;align-items:center;justify-content:center;background:rgba(0,0,0,0.8);" onclick="if(event.target===this){this.style.display='none';this.querySelector('iframe').src='';}">
        <div style="width:90%;max-width:640px;aspect-ratio:16/9;border-radius:12px;overflow:hidden;">
          <iframe id="video-iframe" width="100%" height="100%" frameborder="0" allowfullscreen allow="autoplay"></iframe>
        </div>
      </div>

      <style>
        .ex-row {
          display:flex;align-items:center;gap:16px;padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.05);transition:background 0.15s;
        }
        .ex-row:hover { background:rgba(255,255,255,0.03); }
        .ex-row:last-child { border-bottom:none; }
        .ex-row.hidden { display:none; }
        .video-link:hover { text-decoration:underline !important; }
        #ex-search:focus { border-color:rgba(168,85,247,0.5); box-shadow:0 0 0 2px rgba(168,85,247,0.15); }
        #ex-muscle-filter option { background:#111; color:#fff; }
      </style>

      <script>
        async function saveVideo(exerciseId) {
          const input = document.getElementById('video-' + exerciseId);
          let videoId = input.value.trim();
          // Extract video ID from full YouTube URLs
          if (videoId.includes('youtube.com/watch')) {
            try {
              const url = new URL(videoId);
              videoId = url.searchParams.get('v') || videoId;
            } catch(e) {}
          } else if (videoId.includes('youtu.be/')) {
            videoId = videoId.split('youtu.be/')[1]?.split(/[?&]/)[0] || videoId;
          }
          input.value = videoId;

          try {
            const resp = await fetch('/admin/exercise-library/video/' + exerciseId, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ videoId })
            });
            if (resp.ok) {
              // Update the status indicator
              const row = input.closest('[data-exercise-row]');
              const status = row?.querySelector('.video-status');
              if (status) {
                var isCdn = videoId.toLowerCase().indexOf('http') === 0;
                if (videoId) {
                  var safe = videoId.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
                  status.innerHTML = isCdn
                    ? '<div><span style="color:#38bdf8;font-weight:700;">&#9679; CDN video</span><br><a href="' + safe + '" target="_blank" rel="noopener" style="color:rgba(255,255,255,0.3);font-size:10px;font-family:monospace;text-decoration:none;word-break:break-all;">' + safe.split('/').pop() + '</a></div>'
                    : '<div><span style="color:#22c55e;font-weight:600;">&#10003; YouTube</span><br><a href="https://www.youtube.com/watch?v=' + safe + '" target="_blank" style="color:rgba(255,255,255,0.3);font-size:10px;font-family:monospace;text-decoration:none;">youtube.com/watch?v=' + safe + '</a></div>';
                  row.dataset.hasVideo = 'yes';
                  row.dataset.videoKind = isCdn ? 'cdn' : 'youtube';
                  row.dataset.videoId = videoId.toLowerCase();
                } else {
                  status.innerHTML = '<span style="color:#ef4444;font-weight:600;">No video</span>';
                  row.dataset.hasVideo = 'no';
                  row.dataset.videoKind = 'none';
                  row.dataset.videoId = '';
                }
              }
              // Sync the linked-by dropdown — server stamped 'admin' for a new
              // value or cleared to NULL when the video was removed.
              var linkedBySelect = document.getElementById('linked-by-' + exerciseId);
              if (linkedBySelect) linkedBySelect.value = videoId ? 'admin' : '';
              // A video an admin pastes in counts as checked; clearing it
              // clears the review too (the server does the same).
              var reviewSelect = document.getElementById('review-' + exerciseId);
              if (reviewSelect) {
                reviewSelect.value = videoId ? 'checked' : '';
                reviewSelect.style.color = REVIEW_COLORS[reviewSelect.value] || '#fff';
                if (row) row.dataset.review = reviewSelect.value;
              }
              // Re-run filter so the row hides/shows based on the new state
              // (e.g. when "No Video" filter is active and the user just saved).
              if (typeof window.applyExerciseFilter === 'function') window.applyExerciseFilter();
              // Flash green briefly
              input.style.borderColor = '#22c55e';
              setTimeout(function() { input.style.borderColor = 'rgba(255,255,255,0.1)'; }, 1500);
            }
          } catch (err) {
            alert('Failed to save: ' + err.message);
          }
        }

        var REVIEW_COLORS = ${JSON.stringify(REVIEW_COLORS)};
        async function updateReview(exerciseId, value) {
          var select = document.getElementById('review-' + exerciseId);
          var row = select ? select.closest('[data-exercise-row]') : null;
          var prev = row ? row.dataset.review || '' : '';
          try {
            var resp = await fetch('/admin/exercise-library/review/' + exerciseId, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ review: value || '' })
            });
            if (!resp.ok) {
              var data = await resp.json().catch(function() { return {}; });
              throw new Error(data.error || 'Failed to update review');
            }
            if (row) row.dataset.review = value || '';
            if (select) {
              select.style.color = REVIEW_COLORS[value] || '#fff';
              select.style.borderColor = '#22c55e';
              setTimeout(function() { select.style.borderColor = 'rgba(255,255,255,0.1)'; }, 1200);
            }
            if (typeof window.applyExerciseFilter === 'function') window.applyExerciseFilter();
          } catch (err) {
            alert(err.message);
            if (select) select.value = prev;
          }
        }

        async function updateLinkedBy(exerciseId, value) {
          var select = document.getElementById('linked-by-' + exerciseId);
          var prev = select ? select.dataset.prevValue || '' : '';
          try {
            var resp = await fetch('/admin/exercise-library/linked-by/' + exerciseId, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ linkedBy: value || '' })
            });
            if (resp.ok) {
              if (select) {
                select.dataset.prevValue = value;
                select.style.borderColor = '#22c55e';
                setTimeout(function() { select.style.borderColor = 'rgba(255,255,255,0.1)'; }, 1200);
              }
            } else {
              var data = await resp.json().catch(function() { return {}; });
              alert(data.error || 'Failed to update linked-by');
              if (select) select.value = prev;
            }
          } catch (err) {
            alert('Failed to update linked-by: ' + err.message);
            if (select) select.value = prev;
          }
        }

        async function addExercise() {
          var name = document.getElementById('add-ex-name').value.trim();
          var muscle = document.getElementById('add-ex-muscle').value;
          var videoId = document.getElementById('add-ex-video').value.trim();
          if (!name) { alert('Exercise name is required'); return; }
          // Extract video ID from URL
          if (videoId.includes('youtube.com/watch')) {
            try { videoId = new URL(videoId).searchParams.get('v') || videoId; } catch {}
          } else if (videoId.includes('youtu.be/')) {
            videoId = videoId.split('youtu.be/')[1]?.split(/[?&]/)[0] || videoId;
          }
          try {
            var resp = await fetch('/admin/exercise-library/add', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: name, muscle: muscle, videoId: videoId || null })
            });
            var data = await resp.json();
            if (resp.ok) {
              document.getElementById('add-ex-name').value = '';
              document.getElementById('add-ex-video').value = '';
              window.location.reload();
            } else {
              alert(data.error || 'Failed to add exercise');
            }
          } catch (err) {
            alert('Failed to add: ' + err.message);
          }
        }

        async function renameExercise(exerciseId) {
          var input = document.getElementById('name-' + exerciseId);
          var newName = input.value.trim();
          if (!newName) return;
          try {
            var resp = await fetch('/admin/exercise-library/rename/' + exerciseId, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: newName })
            });
            if (resp.ok) {
              input.style.borderColor = '#22c55e';
              setTimeout(function() { input.style.borderColor = 'transparent'; }, 1500);
              var row = input.closest('[data-exercise-row]');
              if (row) row.dataset.name = newName.toLowerCase();
            } else {
              var data = await resp.json();
              alert(data.error || 'Failed to rename');
            }
          } catch (err) {
            alert('Failed to rename: ' + err.message);
          }
        }

        async function deleteExercise(exerciseId, exerciseName) {
          if (!confirm('Delete "' + exerciseName + '" from the exercise library? This cannot be undone.')) return;
          try {
            const resp = await fetch('/admin/exercise-library/delete/' + exerciseId, { method: 'DELETE' });
            if (resp.ok) {
              var rows = document.querySelectorAll('[data-exercise-row]');
              rows.forEach(function(row) {
                var input = row.querySelector('[id^="video-"]');
                if (input && input.id === 'video-' + exerciseId) {
                  row.style.transition = 'opacity 0.3s, height 0.3s';
                  row.style.opacity = '0';
                  row.style.height = '0';
                  row.style.overflow = 'hidden';
                  row.style.padding = '0';
                  row.style.margin = '0';
                  row.style.borderBottom = 'none';
                  setTimeout(function() { row.remove(); filterExercises(); }, 300);
                }
              });
            } else {
              var data = await resp.json();
              alert(data.error || 'Failed to delete');
            }
          } catch (err) {
            alert('Failed to delete: ' + err.message);
          }
        }

        // Promote a custom exercise to the master library. Flips the row's
        // is_custom + created_by columns server-side. Reloads on success
        // (simpler than reconciling the row's classes/buttons inline).
        async function promoteToMaster(exerciseId, exerciseName) {
          if (!confirm('Promote "' + exerciseName + '" to the master library?\\n\\nIt will become visible to every user. The original owner keeps their reference (no data loss).')) return;
          try {
            const resp = await fetch('/admin/exercise-library/promote/' + exerciseId, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
            });
            const data = await resp.json();
            if (resp.ok) { window.location.reload(); }
            else { alert(data.error || 'Failed to promote'); }
          } catch (err) {
            alert('Failed to promote: ' + err.message);
          }
        }

        // ----- Merge-selection state -----
        // mergeSelected: array of { id, name } in selection order (max 2).
        // Picking which to keep is done via two "Keep X" buttons in the
        // sticky bar after 2 are selected.
        var mergeSelected = [];
        function toggleMergeSelect(checkbox) {
          var id = Number(checkbox.dataset.exId);
          var name = checkbox.dataset.exName;
          if (checkbox.checked) {
            if (mergeSelected.length >= 2) {
              checkbox.checked = false;
              alert('Select at most 2 exercises to merge.');
              return;
            }
            mergeSelected.push({ id: id, name: name });
          } else {
            mergeSelected = mergeSelected.filter(function(x) { return x.id !== id; });
          }
          renderMergeBar();
        }
        function renderMergeBar() {
          var bar = document.getElementById('merge-bar');
          var summary = document.getElementById('merge-summary');
          var actions = document.getElementById('merge-actions');
          if (mergeSelected.length === 0) {
            bar.style.display = 'none';
            actions.innerHTML = '';
            return;
          }
          bar.style.display = 'block';
          if (mergeSelected.length === 1) {
            summary.textContent = 'Selected: ' + mergeSelected[0].name + ' · pick one more to merge into it.';
            actions.innerHTML = '';
            return;
          }
          // Two selected — show "Keep A" and "Keep B" buttons.
          var a = mergeSelected[0], b = mergeSelected[1];
          summary.innerHTML = '<strong>' + a.name + '</strong> &nbsp;⇄&nbsp; <strong>' + b.name + '</strong> — pick the survivor; the other will be merged in and deleted.';
          actions.innerHTML =
            '<button onclick="confirmMerge(' + a.id + ',' + b.id + ')" style="padding:8px 14px;border-radius:8px;background:rgba(34,197,94,0.15);border:1px solid rgba(34,197,94,0.35);color:#22c55e;font-size:12px;font-weight:700;cursor:pointer;">Keep "' + a.name + '"</button>' +
            '<button onclick="confirmMerge(' + b.id + ',' + a.id + ')" style="padding:8px 14px;border-radius:8px;background:rgba(34,197,94,0.15);border:1px solid rgba(34,197,94,0.35);color:#22c55e;font-size:12px;font-weight:700;cursor:pointer;">Keep "' + b.name + '"</button>';
        }
        async function confirmMerge(winnerId, loserId) {
          var winner = mergeSelected.find(function(x){ return x.id === winnerId; });
          var loser = mergeSelected.find(function(x){ return x.id === loserId; });
          if (!winner || !loser) return;
          if (!confirm('Merge "' + loser.name + '" into "' + winner.name + '"?\\n\\nEverything pointing at "' + loser.name + '" (programs, sessions, PRs) will be rewritten to point at "' + winner.name + '". PRs collide-merge keeping the heaviest. "' + loser.name + '" will be deleted from the library.\\n\\nThis cannot be undone from the UI.')) return;
          try {
            var resp = await fetch('/admin/exercise-library/merge', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ winnerId: winnerId, loserId: loserId }),
            });
            var data = await resp.json();
            if (resp.ok) {
              alert('Merged.\\n\\ntemplate_exercises renamed: ' + data.counts.template_exercises_renamed +
                    '\\nsession_entries renamed: ' + data.counts.session_entries_renamed +
                    '\\npersonal_bests deleted: ' + data.counts.personal_bests_deleted +
                    '\\npersonal_bests renamed: ' + data.counts.personal_bests_renamed +
                    '\\nexercise rows deleted: ' + data.counts.exercise_deleted);
              window.location.reload();
            } else {
              alert(data.error || 'Merge failed');
            }
          } catch (err) {
            alert('Merge failed: ' + err.message);
          }
        }
        function clearMergeSelection() {
          mergeSelected = [];
          document.querySelectorAll('.ex-merge-check').forEach(function(c) { c.checked = false; });
          renderMergeBar();
        }

        // Video-status filter (all / mapped / unmapped / cdn / needs_cdn).
        // setVideoFilter is exposed on window so the inline onclick handlers
        // can find it; it also restyles the buttons to mark the active one.
        var videoFilter = 'all';
        window.setVideoFilter = function(val) {
          videoFilter = val;
          document.querySelectorAll('.video-filter-btn').forEach(function(b) {
            var active = b.dataset.videoFilter === val;
            b.setAttribute('aria-pressed', active ? 'true' : 'false');
            b.style.background = active ? 'rgba(168,85,247,0.18)' : 'rgba(255,255,255,0.03)';
            b.style.borderColor = active ? 'rgba(168,85,247,0.5)' : 'rgba(255,255,255,0.1)';
            b.style.color = active ? '#c084fc' : 'rgba(255,255,255,0.7)';
          });
          if (typeof window.applyExerciseFilter === 'function') window.applyExerciseFilter();
        };

        (function() {
          const rows = document.querySelectorAll('.ex-row');
          const searchInput = document.getElementById('ex-search');
          const muscleFilter = document.getElementById('ex-muscle-filter');
          const reviewFilter = document.getElementById('ex-review-filter');
          const reviewCountsEl = document.getElementById('review-counts');
          const countEl = document.getElementById('ex-count');

          // Populate muscle filter
          const muscles = new Set();
          rows.forEach(r => { const m = r.dataset.muscle; if (m) muscles.add(m); });
          [...muscles].sort().forEach(m => {
            const opt = document.createElement('option');
            opt.value = m;
            opt.textContent = m.charAt(0).toUpperCase() + m.slice(1);
            muscleFilter.appendChild(opt);
          });

          const pillsEl = document.getElementById('ex-muscle-pills');
          const pillStyle = (active) => 'padding:7px 12px;border-radius:999px;font-size:11px;font-weight:700;cursor:pointer;text-transform:uppercase;letter-spacing:0.5px;border:1px solid '
            + (active ? 'rgba(168,85,247,0.5);background:rgba(168,85,247,0.18);color:#c084fc;' : 'rgba(255,255,255,0.1);background:rgba(255,255,255,0.03);color:rgba(255,255,255,0.7);');
          function renderPills() {
            const current = muscleFilter.value;
            pillsEl.innerHTML = '';
            [''].concat([...muscles].sort()).forEach(m => {
              const b = document.createElement('button');
              b.type = 'button';
              b.textContent = m ? m.charAt(0).toUpperCase() + m.slice(1) : 'All muscles';
              b.setAttribute('aria-pressed', current === m ? 'true' : 'false');
              b.style.cssText = pillStyle(current === m);
              b.onclick = () => { muscleFilter.value = m; renderPills(); applyFilter(); };
              pillsEl.appendChild(b);
            });
          }
          renderPills();
          muscleFilter.addEventListener('change', renderPills);

          function applyFilter() {
            const q = searchInput.value.toLowerCase().trim();
            const muscle = muscleFilter.value;
            let shown = 0;
            rows.forEach(r => {
              // Search matches name OR YouTube video ID — so pasting a video
              // ID jumps straight to whichever exercise uses it.
              const matchName = !q
                || r.dataset.name.includes(q)
                || (r.dataset.videoId || '').includes(q);
              const matchMuscle = !muscle || r.dataset.muscle === muscle;
              let matchVideo = true;
              if (videoFilter === 'mapped') matchVideo = r.dataset.hasVideo === 'yes';
              else if (videoFilter === 'unmapped') matchVideo = r.dataset.hasVideo === 'no';
              else if (videoFilter === 'cdn') matchVideo = r.dataset.videoKind === 'cdn';
              else if (videoFilter === 'needs_cdn') matchVideo = r.dataset.videoKind !== 'cdn';
              const review = r.dataset.review || '';
              const rf = reviewFilter.value;
              const matchReview = rf === 'all'
                || (rf === 'not_checked' ? (r.dataset.hasVideo === 'yes' && review !== 'checked' && review !== 'good_enough')
                  : rf === 'none' ? !review : review === rf);
              const visible = matchName && matchMuscle && matchVideo && matchReview;
              r.classList.toggle('hidden', !visible);
              if (visible) shown++;
            });
            countEl.textContent = 'Showing ' + shown + ' of ' + rows.length + ' exercises';
            // Review progress across exercises that have a video
            let withVideo = 0, checked = 0, goodEnough = 0;
            rows.forEach(r => {
              if (r.dataset.hasVideo !== 'yes') return;
              withVideo++;
              if (r.dataset.review === 'checked') checked++;
              else if (r.dataset.review === 'good_enough') goodEnough++;
            });
            reviewCountsEl.textContent = checked + ' checked · ' + goodEnough + ' good enough · ' + (withVideo - checked - goodEnough) + ' to go';
          }
          // Expose so setVideoFilter (defined above this IIFE) can call back in.
          window.applyExerciseFilter = applyFilter;

          searchInput.addEventListener('input', applyFilter);
          muscleFilter.addEventListener('change', applyFilter);
          function syncReviewButtons() {
            document.querySelectorAll('.review-quick-btn').forEach(b => {
              const active = b.dataset.reviewQuick === reviewFilter.value;
              b.setAttribute('aria-pressed', active ? 'true' : 'false');
              b.style.background = active ? 'rgba(168,85,247,0.18)' : 'rgba(255,255,255,0.03)';
              b.style.borderColor = active ? 'rgba(168,85,247,0.5)' : 'rgba(255,255,255,0.1)';
              b.style.color = active ? '#c084fc' : 'rgba(255,255,255,0.7)';
            });
          }
          // Tapping the active quick button again clears the review filter.
          window.setReviewFilter = function(val) {
            reviewFilter.value = reviewFilter.value === val ? 'all' : val;
            syncReviewButtons();
            applyFilter();
          };
          reviewFilter.addEventListener('change', () => { syncReviewButtons(); applyFilter(); });
          syncReviewButtons();
          applyFilter();

          // Video modal
          document.querySelectorAll('.video-link').forEach(link => {
            link.addEventListener('click', function(e) {
              e.preventDefault();
              const vid = this.dataset.videoId;
              const modal = document.getElementById('video-modal');
              document.getElementById('video-iframe').src = 'https://www.youtube.com/embed/' + vid + '?autoplay=1';
              modal.style.display = 'flex';
            });
          });
        })();
      </script>
    `));
  } catch (err) {
    console.error('Exercise library error:', err);
    res.status(500).send(adminPage('Exercise Library', `
      <h1 style="font-size:28px;font-weight:800;">Exercise Library</h1>
      <div class="glass" style="margin-top:24px;padding:20px;border-left:3px solid #ef4444;">
        <p style="color:#f87171;">Error loading exercises: ${err.message}</p>
      </div>
    `));
  }
});

// GET /admin/exercise-library/export.xlsx — Download exercise master list as .xlsx
router.get('/exercise-library/export.xlsx', adminAuth, async (req, res) => {
  try {
    // The `programs` subquery aggregates the library programs (user_id IS NULL)
    // that reference each exercise name, joining program_name_abbreviations so
    // we ship the short name when one exists and fall back to the full name
    // otherwise. STRING_AGG with DISTINCT + matching ORDER BY dedupes the case
    // where an exercise appears in multiple templates of the same program.
    const { rows } = await pool.query(`
      SELECT
        e.id,
        e.name,
        e.muscle_group,
        e.is_custom,
        COALESCE(e.tags, '{}') AS tags,
        COALESCE(e.video_id, '') AS video_id,
        COALESCE(pb.pr_count, 0) AS pr_count,
        COALESCE(pl.programs, '') AS programs
      FROM exercises e
      LEFT JOIN (
        SELECT exercise_id, COUNT(*) AS pr_count
        FROM personal_bests
        WHERE exercise_id IS NOT NULL
        GROUP BY exercise_id
      ) pb ON pb.exercise_id = e.id
      LEFT JOIN (
        SELECT
          te.exercise_id,
          STRING_AGG(
            DISTINCT COALESCE(pna.short_name, p.name),
            '; '
            ORDER BY COALESCE(pna.short_name, p.name)
          ) AS programs
        FROM template_exercises te
        JOIN templates t ON t.id = te.template_id
        JOIN programs p  ON p.id = t.program_id
        LEFT JOIN program_name_abbreviations pna ON pna.full_name = p.name
        WHERE p.user_id IS NULL
          AND te.exercise_id IS NOT NULL
          AND COALESCE(te.is_section_header, FALSE) = FALSE
        GROUP BY te.exercise_id
      ) pl ON pl.exercise_id = e.id
      ORDER BY e.muscle_group ASC, e.name ASC
    `);

    const sheetRows = rows.map(r => ({
      id: r.id,
      name: r.name,
      muscle_group: r.muscle_group || '',
      is_custom: r.is_custom ? 'TRUE' : 'FALSE',
      tags: Array.isArray(r.tags) ? r.tags.join('; ') : '',
      video_id: r.video_id,
      has_video: r.video_id ? 'YES' : 'NO',
      pr_count: Number(r.pr_count) || 0,
      programs: r.programs || '',
    }));

    // Sheet 2: orphan PR rows — personal_bests with no matching exercises
    // row. Now identified via exercise_id IS NULL (the canonical FK), which
    // also catches rows whose exercise was deleted post-creation (the FK
    // ON DELETE SET NULL converts the id to NULL on parent delete).
    const orphansR = await pool.query(`
      SELECT
        pb.exercise_name,
        COUNT(*)::int AS pr_count,
        COUNT(DISTINCT pb.user_id)::int AS distinct_users,
        MAX(pb.achieved_at) AS latest_achieved_at
      FROM personal_bests pb
      WHERE pb.exercise_id IS NULL
      GROUP BY pb.exercise_name
      ORDER BY pr_count DESC, pb.exercise_name ASC
    `);
    const orphanRows = orphansR.rows.map(r => ({
      exercise_name: r.exercise_name,
      pr_count: r.pr_count,
      distinct_users: r.distinct_users,
      latest_achieved_at: r.latest_achieved_at ? new Date(r.latest_achieved_at).toISOString().slice(0, 10) : '',
    }));
    const buf = await rowsToXlsxBuffer([
      {
        name: 'Exercises',
        rows: sheetRows,
        header: ['id', 'name', 'muscle_group', 'is_custom', 'tags', 'video_id', 'has_video', 'pr_count', 'programs'],
        widths: [6, 40, 18, 10, 24, 14, 10, 10, 50],
        freezeHeader: true,
      },
      {
        name: 'Orphan PRs',
        rows: orphanRows,
        header: ['exercise_name', 'pr_count', 'distinct_users', 'latest_achieved_at'],
        widths: [40, 10, 14, 18],
        freezeHeader: true,
      },
    ]);

    const ts = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="replab-exercise-library-${ts}.xlsx"`);
    res.send(buf);
  } catch (err) {
    console.error('Exercise library export error:', err);
    res.status(500).send('Export failed: ' + err.message);
  }
});

// GET /admin/exercise-health — Live counts of orphans + library composition.
// Green/red indicators per row so you can spot drift at a glance.
router.get('/exercise-health', adminAuth, async (req, res) => {
  try {
    const q = (sql) => pool.query(sql).then((r) => r.rows[0]);
    const masterCount = await q(`SELECT COUNT(*)::int AS n FROM exercises WHERE created_by IS NULL`);
    const customCount = await q(`SELECT COUNT(*)::int AS n FROM exercises WHERE created_by IS NOT NULL`);
    const orphanCustoms = await q(`SELECT COUNT(*)::int AS n FROM exercises WHERE is_custom = TRUE AND created_by IS NULL`);
    const dupMasterNames = await q(`
      SELECT COUNT(*)::int AS n FROM (
        SELECT LOWER(name) FROM exercises WHERE created_by IS NULL
        GROUP BY LOWER(name) HAVING COUNT(*) > 1
      ) d
    `);
    const orphanPRs = await q(`SELECT COUNT(*)::int AS n FROM personal_bests WHERE exercise_id IS NULL`);
    const orphanSE = await q(`SELECT COUNT(*)::int AS n FROM session_entries WHERE exercise_id IS NULL`);
    const orphanTE = await q(`
      SELECT COUNT(*)::int AS n FROM template_exercises
      WHERE exercise_id IS NULL AND COALESCE(is_section_header, FALSE) = FALSE
    `);
    const customsInLibrary = await q(`
      SELECT COUNT(DISTINCT e.id)::int AS n
      FROM exercises e
      JOIN template_exercises te ON te.exercise_id = e.id
      JOIN templates t ON t.id = te.template_id
      JOIN programs p ON p.id = t.program_id
      WHERE e.is_custom = TRUE AND p.user_id IS NULL
    `);

    const indicator = (ok) => ok
      ? '<span style="color:#22c55e;font-weight:700;">&#10003; OK</span>'
      : '<span style="color:#ef4444;font-weight:700;">&#9888; ATTENTION</span>';

    const row = (label, value, ok, hint) => `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.05);">
        <div>
          <div style="font-weight:600;color:#fff;font-size:14px;">${label}</div>
          ${hint ? `<div style="font-size:11px;color:rgba(255,255,255,0.4);margin-top:2px;">${hint}</div>` : ''}
        </div>
        <div style="display:flex;align-items:center;gap:16px;">
          <div style="font-size:20px;font-weight:800;font-variant-numeric:tabular-nums;color:${ok ? '#fff' : '#ef4444'};">${value}</div>
          <div style="min-width:120px;text-align:right;">${indicator(ok)}</div>
        </div>
      </div>
    `;

    const composition = `
      <div style="display:flex;gap:12px;margin-top:24px;flex-wrap:wrap;">
        <div class="glass" style="padding:16px 20px;border-radius:12px;flex:1;min-width:140px;">
          <div style="font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:600;">Master Library</div>
          <div style="font-size:28px;font-weight:800;margin-top:4px;">${masterCount.n}</div>
        </div>
        <div class="glass" style="padding:16px 20px;border-radius:12px;flex:1;min-width:140px;border-color:rgba(168,85,247,0.2);">
          <div style="font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:600;">Custom Exercises</div>
          <div style="font-size:28px;font-weight:800;margin-top:4px;color:#a855f7;">${customCount.n}</div>
        </div>
        <div class="glass" style="padding:16px 20px;border-radius:12px;flex:1;min-width:140px;">
          <div style="font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:rgba(255,255,255,0.4);font-weight:600;">Total</div>
          <div style="font-size:28px;font-weight:800;margin-top:4px;">${masterCount.n + customCount.n}</div>
        </div>
      </div>
    `;

    res.send(adminPage('Exercise Library Health', `
      <h1 style="font-size:28px;font-weight:800;letter-spacing:-0.5px;">Exercise Library Health</h1>
      <p style="color:rgba(255,255,255,0.4);margin-top:4px;font-size:14px;">Live integrity checks. Green = healthy. Red numbers indicate something to clean up.</p>

      ${composition}

      <div class="glass" style="margin-top:24px;border-radius:14px;overflow:hidden;">
        ${row('Duplicate master names', dupMasterNames.n, dupMasterNames.n === 0, 'Two or more master rows sharing the same name (case-insensitive). The uniqueness index should prevent any from being created.')}
        ${row('Orphan customs', orphanCustoms.n, orphanCustoms.n === 0, 'Rows marked is_custom = TRUE but created_by IS NULL — usually leftover from test fixtures or deleted users.')}
        ${row('Customs in library programs', customsInLibrary.n, customsInLibrary.n === 0, 'Customs visible only to one user but referenced by a library program — would not resolve for other users.')}
        ${row('Orphan personal_bests', orphanPRs.n, orphanPRs.n === 0, 'PR rows where exercise_id is NULL — the row is not tied to any master library exercise.')}
        ${row('Orphan session_entries', orphanSE.n, orphanSE.n === 0, 'Logged sets where exercise_id is NULL.')}
        ${row('Orphan template slots', orphanTE.n, orphanTE.n === 0, 'Program template rows (non-section) where exercise_id is NULL.')}
      </div>

      <div style="margin-top:16px;display:flex;gap:8px;">
        <a href="/admin/exercise-library" style="padding:8px 16px;border-radius:10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);color:#fff;font-size:12px;font-weight:700;text-decoration:none;">&#8592; Back to Exercise Library</a>
      </div>
    `));
  } catch (err) {
    console.error('Exercise health error:', err);
    res.status(500).send(adminPage('Exercise Library Health', `
      <h1 style="font-size:28px;font-weight:800;">Exercise Library Health</h1>
      <div class="glass" style="margin-top:24px;padding:20px;border-left:3px solid #ef4444;">
        <p style="color:#f87171;">Error loading health metrics: ${err.message}</p>
      </div>
    `));
  }
});

// POST /admin/exercise-library/promote/:id — Promote a custom to the master
// library by flipping is_custom = FALSE, created_by = NULL. Returns 409 if
// the name collides with an existing master (the uniqueness index protects
// this too, but the explicit check gives a friendlier error message).
router.post('/exercise-library/promote/:id', adminAuth, express.json(), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });

    const { rows: cur } = await pool.query('SELECT id, name, is_custom, created_by FROM exercises WHERE id = $1', [id]);
    if (cur.length === 0) return res.status(404).json({ error: 'Exercise not found' });
    if (cur[0].created_by === null && !cur[0].is_custom) {
      return res.status(409).json({ error: 'Exercise is already in the master library' });
    }

    // Name collision check against existing master library.
    const { rows: clash } = await pool.query(
      `SELECT id FROM exercises WHERE LOWER(name) = LOWER($1) AND created_by IS NULL AND id <> $2`,
      [cur[0].name, id]
    );
    if (clash.length > 0) {
      return res.status(409).json({
        error: `A master exercise named "${cur[0].name}" already exists (id ${clash[0].id}). Merge into that one instead, or rename this custom first.`,
      });
    }

    await pool.query(
      `UPDATE exercises SET is_custom = FALSE, created_by = NULL WHERE id = $1`,
      [id]
    );
    res.json({ success: true, id, name: cur[0].name });
  } catch (err) {
    // Belt-and-suspenders for the SELECT→UPDATE race: if another request
    // promoted/inserted a colliding master between our pre-check and the
    // UPDATE, the partial unique index throws 23505. Translate to 409.
    if (err.code === '23505') {
      return res.status(409).json({ error: 'A master library exercise with this name already exists. Merge into that one instead.' });
    }
    console.error('Promote custom error:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /admin/exercise-library/merge — Merge two exercises (winner survives,
// loser is deleted). Same logic as the Path A 2026-05-17 migration's
// per-row converter: rename string references in template_exercises and
// session_entries, merge personal_bests per-user (heaviest wins, tiebreak
// reps, prefer winner on equality), re-link exercise_id FKs, delete loser.
// Body: { winnerId, loserId }. Transactional.
router.post('/exercise-library/merge', adminAuth, express.json(), async (req, res) => {
  const winnerId = Number(req.body.winnerId);
  const loserId = Number(req.body.loserId);
  if (!Number.isInteger(winnerId) || !Number.isInteger(loserId) || winnerId === loserId) {
    return res.status(400).json({ error: 'Need distinct winnerId + loserId' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows } = await client.query(
      'SELECT id, name, is_custom, created_by FROM exercises WHERE id = ANY($1::int[])',
      [[winnerId, loserId]]
    );
    if (rows.length !== 2) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'One or both exercises not found' });
    }
    const winner = rows.find((r) => r.id === winnerId);
    const loser = rows.find((r) => r.id === loserId);

    // Privacy rule: if either row is a master library exercise (created_by
    // IS NULL), it MUST be the winner. Allowing a custom to swallow a master
    // would leave the merged result visible only to the original custom's
    // creator — library programs referencing it would break for everyone
    // else. Reject with a clear message + suggest swapping the pick.
    const winnerIsMaster = winner.created_by === null;
    const loserIsMaster = loser.created_by === null;
    if (loserIsMaster && !winnerIsMaster) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: `Cannot merge master "${loser.name}" into custom "${winner.name}" — the result would only be visible to the custom's owner. Pick the master as the survivor instead.`,
      });
    }

    const sameName = winner.name.trim().toLowerCase() === loser.name.trim().toLowerCase();

    // 1) Rename template_exercises + session_entries if names differ.
    let teRenamed = 0;
    let seRenamed = 0;
    if (!sameName) {
      const te = await client.query(
        'UPDATE template_exercises SET name = $1 WHERE LOWER(name) = LOWER($2)',
        [winner.name, loser.name]
      );
      teRenamed = te.rowCount;
      const se = await client.query(
        'UPDATE session_entries SET exercise_name = $1 WHERE LOWER(exercise_name) = LOWER($2)',
        [winner.name, loser.name]
      );
      seRenamed = se.rowCount;
    }

    // 2) Merge personal_bests per-user. Window picks the best row per user
    //    across both names; losers get deleted; survivor renamed to winner.
    const merge = await client.query(
      `
      WITH ranked AS (
        SELECT id, user_id, exercise_name, best_weight, best_reps,
          ROW_NUMBER() OVER (
            PARTITION BY user_id
            ORDER BY best_weight DESC NULLS LAST, best_reps DESC NULLS LAST,
                     CASE WHEN LOWER(exercise_name) = LOWER($2) THEN 0 ELSE 1 END
          ) AS rn
        FROM personal_bests
        WHERE LOWER(exercise_name) IN (LOWER($1), LOWER($2))
      ),
      losers AS (
        DELETE FROM personal_bests pb USING ranked r
        WHERE pb.id = r.id AND r.rn > 1
        RETURNING pb.id
      )
      SELECT (SELECT COUNT(*)::int FROM losers) AS pbs_deleted
      `,
      [loser.name, winner.name]
    );
    const pbsDeleted = merge.rows[0].pbs_deleted || 0;
    let pbRenamed = 0;
    if (!sameName) {
      const rename = await client.query(
        'UPDATE personal_bests SET exercise_name = $1 WHERE LOWER(exercise_name) = LOWER($2)',
        [winner.name, loser.name]
      );
      pbRenamed = rename.rowCount;
    }

    // 3) Re-link exercise_id columns from loser id → winner id, then delete
    //    the loser from exercises. Order matters: relink before delete so we
    //    don't lose the FK chain mid-flight.
    await client.query('UPDATE template_exercises SET exercise_id = $1 WHERE exercise_id = $2', [winnerId, loserId]);
    await client.query('UPDATE session_entries  SET exercise_id = $1 WHERE exercise_id = $2', [winnerId, loserId]);
    await client.query('UPDATE personal_bests   SET exercise_id = $1 WHERE exercise_id = $2', [winnerId, loserId]);
    const del = await client.query('DELETE FROM exercises WHERE id = $1', [loserId]);

    await client.query('COMMIT');
    res.json({
      success: true,
      winner: { id: winner.id, name: winner.name },
      loser:  { id: loser.id, name: loser.name },
      counts: {
        template_exercises_renamed: teRenamed,
        session_entries_renamed: seRenamed,
        personal_bests_deleted: pbsDeleted,
        personal_bests_renamed: pbRenamed,
        exercise_deleted: del.rowCount,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Merge exercises error:', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// PUT /admin/exercise-library/video/:id — Update video_id for an exercise.
// An admin manually editing the video automatically stamps video_linked_by as
// 'admin' so the dashboard can distinguish hand-verified rows from
// auto-linked ones. Clearing the video also clears the provenance.
router.put('/exercise-library/video/:id', adminAuth, express.json(), validateBody(exerciseVideoBody), async (req, res) => {
  try {
    const { videoId } = req.body;
    const trimmed = (videoId || '').trim();
    if (trimmed) {
      await pool.query(
        `UPDATE exercises SET video_id = $1, video_linked_by = 'admin', video_review = 'checked' WHERE id = $2`,
        [trimmed, Number(req.params.id)]
      );
    } else {
      await pool.query(
        `UPDATE exercises SET video_id = NULL, video_linked_by = NULL, video_review = NULL WHERE id = $1`,
        [Number(req.params.id)]
      );
    }
    res.json({ success: true });
  } catch (err) {
    console.error('Update video_id error:', err);
    res.status(500).json({ error: 'Failed to update video ID' });
  }
});

// PUT /admin/exercise-library/review/:id — Set the demo-video review status
// from the Review dropdown. '' clears it (not reviewed).
router.put('/exercise-library/review/:id', adminAuth, express.json(), async (req, res) => {
  try {
    const { review } = req.body;
    const allowed = ['', ...REVIEW_OPTIONS.map(([v]) => v).filter(Boolean)];
    if (!allowed.includes(review ?? '')) {
      return res.status(400).json({ error: 'Unknown review status' });
    }
    await pool.query(
      'UPDATE exercises SET video_review = $1 WHERE id = $2',
      [review ? review : null, Number(req.params.id)]
    );
    res.json({ success: true });
  } catch (err) {
    console.error('Update video_review error:', err);
    res.status(500).json({ error: 'Failed to update review' });
  }
});

// PUT /admin/exercise-library/linked-by/:id — Update video_linked_by alone.
// Used by the dropdown in the Exercise Library table so the admin can flip
// 'claude_code' to 'admin' after they've spot-checked an auto-linked video.
// Accepts 'admin' | 'claude_code' | '' (empty clears to NULL).
router.put('/exercise-library/linked-by/:id', adminAuth, express.json(), async (req, res) => {
  try {
    const { linkedBy } = req.body;
    const allowed = ['admin', 'claude_code', '', null, undefined];
    if (!allowed.includes(linkedBy)) {
      return res.status(400).json({ error: "linkedBy must be 'admin', 'claude_code', or empty" });
    }
    const value = linkedBy === '' || linkedBy == null ? null : linkedBy;
    await pool.query(
      'UPDATE exercises SET video_linked_by = $1 WHERE id = $2',
      [value, Number(req.params.id)]
    );
    res.json({ success: true });
  } catch (err) {
    console.error('Update video_linked_by error:', err);
    res.status(500).json({ error: 'Failed to update linked-by' });
  }
});

// POST /admin/exercise-library/add — Add a new exercise
router.post('/exercise-library/add', adminAuth, express.json(), validateBody(exerciseAddBody), async (req, res) => {
  try {
    const { name, muscle, videoId } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Exercise name is required' });
    if (!muscle) return res.status(400).json({ error: 'Muscle group is required' });
    // Duplicate check is scoped to the master library — a user's custom with
    // the same name is allowed to coexist (the resolver prefers master on
    // collision). The partial unique index also enforces this at the DB
    // level; this pre-check just gives a friendlier 409.
    const { rows: existing } = await pool.query(
      'SELECT id FROM exercises WHERE LOWER(name) = LOWER($1) AND created_by IS NULL',
      [name.trim()]
    );
    if (existing.length > 0) return res.status(409).json({ error: 'A master library exercise with this name already exists' });
    const { rows } = await pool.query(
      'INSERT INTO exercises (name, muscle_group, is_custom, video_id) VALUES ($1, $2, FALSE, $3) RETURNING id',
      [name.trim(), muscle, videoId || null]
    );
    res.status(201).json({ success: true, id: rows[0].id });
  } catch (err) {
    // Belt-and-suspenders: if the race-condition slipped between SELECT and
    // INSERT, Postgres throws 23505 from the unique index. Translate to a
    // friendly 409 instead of generic 500.
    if (err.code === '23505') {
      return res.status(409).json({ error: 'A master library exercise with this name already exists' });
    }
    console.error('Add exercise error:', err);
    res.status(500).json({ error: 'Failed to add exercise' });
  }
});

// PUT /admin/exercise-library/rename/:id — Rename an exercise.
// Renames propagate to every string-keyed table that references this
// exercise by name (template_exercises, session_entries, personal_bests)
// so historical and program data carries the new canonical label. The
// exercise_id FK already ties those rows to this exercise — we just sync
// the denormalized name column on each.
// All four UPDATEs run inside one transaction so a unique-index violation
// on `exercises` rolls back any propagated renames.
router.put('/exercise-library/rename/:id', adminAuth, express.json(), validateBody(exerciseRenameBody), async (req, res) => {
  const client = await pool.connect();
  try {
    const { name } = req.body;
    if (!name || !name.trim()) {
      client.release();
      return res.status(400).json({ error: 'Name is required' });
    }
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      client.release();
      return res.status(400).json({ error: 'Invalid id' });
    }

    await client.query('BEGIN');
    const newName = name.trim();

    // Master rename first — if this fails on the unique-name index, we
    // bail before touching the denormalized name columns elsewhere.
    const upRes = await client.query(
      'UPDATE exercises SET name = $1 WHERE id = $2 RETURNING id',
      [newName, id]
    );
    if (upRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Exercise not found' });
    }

    // Propagate the new name to every row that points at this exercise via
    // the exercise_id FK. After Path B, exercise_id is canonical and these
    // UPDATEs catch all references regardless of any prior name variants.
    const te = await client.query(
      'UPDATE template_exercises SET name = $1 WHERE exercise_id = $2',
      [newName, id]
    );
    const se = await client.query(
      'UPDATE session_entries SET exercise_name = $1 WHERE exercise_id = $2',
      [newName, id]
    );
    const pb = await client.query(
      'UPDATE personal_bests SET exercise_name = $1 WHERE exercise_id = $2',
      [newName, id]
    );

    await client.query('COMMIT');
    res.json({
      success: true,
      counts: {
        template_exercises: te.rowCount,
        session_entries: se.rowCount,
        personal_bests: pb.rowCount,
      },
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    if (err.code === '23505') {
      // Hit the partial unique index — another master with this name exists.
      return res.status(409).json({ error: 'A master library exercise with this name already exists. Merge into that one instead.' });
    }
    console.error('Rename exercise error:', err);
    res.status(500).json({ error: 'Failed to rename exercise' });
  } finally {
    client.release();
  }
});

// DELETE /admin/exercise-library/delete/:id — Delete an exercise.
// Pre-checks every string-keyed table that references this exercise via
// exercise_id. If anything still points at it, refuses with a 409 +
// counts and a suggestion to merge instead. ON DELETE SET NULL on the FKs
// would otherwise silently break the linked rows' display: their
// exercise_id would go NULL and the canonical JOIN against `exercises`
// would drop them entirely from PR/history views.
router.delete('/exercise-library/delete/:id', adminAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });

    const q = (sql) => pool.query(sql, [id]).then((r) => Number(r.rows[0].n));
    const [teCount, seCount, pbCount] = await Promise.all([
      q('SELECT COUNT(*)::int AS n FROM template_exercises WHERE exercise_id = $1'),
      q('SELECT COUNT(*)::int AS n FROM session_entries WHERE exercise_id = $1'),
      q('SELECT COUNT(*)::int AS n FROM personal_bests WHERE exercise_id = $1'),
    ]);
    const total = teCount + seCount + pbCount;
    if (total > 0) {
      return res.status(409).json({
        error: `Cannot delete — this exercise is referenced by ${teCount} program template slot(s), ${seCount} logged set(s), and ${pbCount} PR record(s). Merge it into another exercise instead, which preserves the history.`,
        refs: { template_exercises: teCount, session_entries: seCount, personal_bests: pbCount },
      });
    }

    const del = await pool.query('DELETE FROM exercises WHERE id = $1 RETURNING id', [id]);
    if (del.rowCount === 0) return res.status(404).json({ error: 'Exercise not found' });
    res.json({ success: true });
  } catch (err) {
    console.error('Delete exercise error:', err);
    res.status(500).json({ error: 'Failed to delete exercise' });
  }
});

// ─── Ongoing Projects ───────────────────────────────────────────────
// Features that are planned or partly built. The list lives here in code;
// each project's status (picked on the page) is saved in admin_settings.
const PROJECTS_STATUS_KEY = 'ongoing_projects_status';
const PROJECT_STATUSES = [
  ['planned', 'Planned', '#94a3b8'],
  ['in_progress', 'In progress', '#60a5fa'],
  ['blocked', 'Blocked', '#f59e0b'],
  ['done', 'Done', '#22c55e'],
];
const ONGOING_PROJECTS = [
  {
    id: 'ai-trainer', name: 'AI Trainer', status: 'planned',
    summary: 'A coach that reads your training history and suggests changes — e.g. why bicep sets drop from 12 to 7 to 5 reps at certain rep ranges and rest periods.',
    built: 'AI workout generator (/ai routes, Anthropic key, AI Spend tracking).',
    left: 'Trainer chat/insights screen, prompts over workout + PR history, rest-time data (below) as an input.',
  },
  {
    id: 'rest-time-log', name: 'Rest time between sets', status: 'planned',
    summary: 'Record when each set is checked so the time between sets can be measured. Data for the AI Trainer; can stay hidden from users.',
    built: 'Nothing yet.',
    left: 'Save a timestamp per set on check, handle unchecks/corrections and supersets, optional small "Rest" label under each set.',
  },
  {
    id: 'trainer-central', name: 'Trainer Central', status: 'in_progress',
    summary: 'Trainers join RepLab, take on clients and assign them workouts.',
    built: 'Admin Trainer Central page (/admin/trainers), trainer applications, trainer routes; in-app Trainers card (visible to Wmartin only).',
    left: 'Client-facing trainer flow, request-a-trainer (RequestTrainerTest prototype), launch for everyone.',
  },
  {
    id: 'at-home-starter', name: 'At-home starter program', status: 'in_progress',
    summary: 'A beginner program for people who train at home before joining a gym.',
    built: 'Pre-Gym program screen (/pre-gym, PreGymProgram.jsx) with equipment + body-part filters.',
    left: 'Replace the placeholder exercise list with real at-home exercises from the library, finish the program, open it to everyone.',
  },
  {
    id: 'wills-hypertrophy', name: "Will's Hypertrophy Program (Phase One)", status: 'in_progress',
    summary: 'The flagship featured program and launch marketing hook.',
    built: 'Phase One (8 weeks), videos, printable PDF and the guided session flow; Featured Workouts open to everyone on the website since 2026-12-28.',
    left: 'New iOS and Android builds so the phone apps show it.',
  },
  {
    id: 'challenges', name: 'Challenges', status: 'in_progress',
    summary: 'Time-boxed challenges users can join and track.',
    built: 'Challenges section in Workouts (visible to Wmartin only), TestChallengeSection prototype.',
    left: 'Challenge content, progress tracking, launch for everyone.',
  },
  {
    id: 'video-library', name: 'Exercise demo videos', status: 'in_progress',
    summary: 'Every exercise with a correct demo, from approved channels, eventually self-recorded on the RepLab CDN.',
    built: 'Title check, AI audit script, preferred-channel re-linker, Review column + filters on the Exercise Library page.',
    left: 'Review flagged videos, run the re-linker ranking, record own videos for the CDN.',
  },
  {
    id: 'body-parts-worked', name: 'Body Parts Worked (redesign)', status: 'planned',
    summary: 'Post-workout section showing which muscles were trained.',
    built: 'Original section exists but is switched off pre-launch.',
    left: 'Redesign, then switch it back on.',
  },
  {
    id: 'spanish', name: 'Spanish translation', status: 'blocked',
    summary: 'Spanish version of the app.',
    built: 'Translation setup saved as a git stash ("Spanish i18n infrastructure").',
    left: 'Native Spanish review, then merge.',
  },
  {
    id: 'android', name: 'Android / Google Play release', status: 'blocked',
    summary: 'Ship the Android app on Google Play.',
    built: 'Android project under client/android, signed .aab build steps.',
    left: 'google-services.json for Google sign-in, Play listing, PLAY_STORE_URL on Render.',
  },
  {
    id: 'push', name: 'Push notifications in production', status: 'blocked',
    summary: 'PR celebrations, reminders and weekly summaries as pushes.',
    built: 'Push code and schedulers (dormant).',
    left: 'Add FCM_SERVICE_ACCOUNT_JSON on Render.',
  },
  {
    id: 'loose-ends', name: 'Loose ends', status: 'planned',
    summary: 'Small items noted along the way.',
    built: '—',
    left: 'Resend email issue; remove the temporary diagnostics button on Login; "Sign in to RepLab" on Google\'s account screen (custom auth domain); Video Audit admin page; community feed per-user cap; tighten the share picker at ~50 users; legacy blue cardio cards code (kept for reference).',
  },
];

router.get('/projects', adminAuth, async (req, res) => {
  try {
    let saved = {};
    try { saved = JSON.parse((await db.getAdminSetting(PROJECTS_STATUS_KEY)) || '{}'); } catch { saved = {}; }
    const statusMeta = Object.fromEntries(PROJECT_STATUSES.map(([v, l, c]) => [v, { label: l, color: c }]));
    const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const cards = ONGOING_PROJECTS.map((p) => {
      const st = saved[p.id] || p.status;
      return `
        <div class="glass" style="padding:18px 20px;border-radius:14px;">
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
            <div style="font-size:17px;font-weight:800;flex:1;min-width:180px;">${esc(p.name)}</div>
            <select data-project="${p.id}" onchange="setProjectStatus(this)" aria-label="Status for ${esc(p.name)}"
              style="padding:6px 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.12);background:#111;color:${statusMeta[st]?.color || '#fff'};font-size:12px;font-weight:700;font-family:inherit;cursor:pointer;">
              ${PROJECT_STATUSES.map(([v, l]) => `<option value="${v}" style="background:#111;color:#fff;" ${v === st ? 'selected' : ''}>${l}</option>`).join('')}
            </select>
          </div>
          <p style="color:rgba(255,255,255,0.65);font-size:13px;margin:8px 0 10px;line-height:1.5;">${esc(p.summary)}</p>
          <div style="font-size:12px;line-height:1.55;color:rgba(255,255,255,0.5);">
            <div><span style="color:rgba(255,255,255,0.8);font-weight:700;">Built so far:</span> ${esc(p.built)}</div>
            <div style="margin-top:4px;"><span style="color:rgba(255,255,255,0.8);font-weight:700;">Still to do:</span> ${esc(p.left)}</div>
          </div>
        </div>`;
    }).join('');

    res.send(adminPage('Ongoing Projects', `
      <div class="breadcrumb"><a href="/admin">Dashboard</a> / Ongoing Projects</div>
      <h1 style="font-size:28px;font-weight:800;letter-spacing:-0.5px;">Ongoing Projects</h1>
      <p style="color:rgba(255,255,255,0.4);margin-top:4px;font-size:14px;">Planned and partly built features. Pick a status to keep track — it saves right away.</p>
      <div style="display:grid;gap:12px;margin-top:20px;">${cards}</div>
      <script>
        var PROJECT_COLORS = ${JSON.stringify(Object.fromEntries(PROJECT_STATUSES.map(([v, , c]) => [v, c])))};
        async function setProjectStatus(sel) {
          var prev = sel.dataset.prev || sel.value;
          try {
            var resp = await fetch('/admin/projects/status', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: sel.dataset.project, status: sel.value })
            });
            if (!resp.ok) throw new Error('Save failed');
            sel.dataset.prev = sel.value;
            sel.style.color = PROJECT_COLORS[sel.value] || '#fff';
          } catch (e) { alert(e.message); sel.value = prev; }
        }
      </script>
    `));
  } catch (err) {
    console.error('Projects page error:', err);
    res.status(500).send('Failed to load projects');
  }
});

router.post('/projects/status', adminAuth, express.json(), async (req, res) => {
  try {
    const { id, status } = req.body || {};
    if (!ONGOING_PROJECTS.some((p) => p.id === id)) return res.status(400).json({ error: 'Unknown project' });
    if (!PROJECT_STATUSES.some(([v]) => v === status)) return res.status(400).json({ error: 'Invalid status' });
    let state = {};
    try { state = JSON.parse((await db.getAdminSetting(PROJECTS_STATUS_KEY)) || '{}'); } catch { state = {}; }
    state[id] = status;
    await db.setAdminSetting(PROJECTS_STATUS_KEY, JSON.stringify(state));
    res.json({ ok: true });
  } catch (err) {
    console.error('Project status update failed', err);
    res.status(500).json({ error: 'Failed to save' });
  }
});

// ─── Coding Errors ──────────────────────────────────────────────────
// Distinct errors recorded by errorTracker.js (server console.error + client
// crash reports), grouped with a running count. "Code bug" = a type/SQL/
// syntax-style error in our own code; "Runtime" = timeouts, dropped
// connections and other environment problems. A fixed error that happens
// again reopens itself.
const CODE_ERROR_STATUSES = [
  ['open', 'Open', '#f87171'],
  ['fixed', 'Fixed', '#22c55e'],
  ['ignored', 'Ignored', '#94a3b8'],
];

router.get('/code-errors', adminAuth, async (req, res) => {
  try {
    const status = ['open', 'fixed', 'ignored', 'all'].includes(req.query.status) ? req.query.status : 'open';
    const kind = ['code', 'runtime', 'all'].includes(req.query.kind) ? req.query.kind : 'code';
    const source = ['server', 'client', 'all'].includes(req.query.source) ? req.query.source : 'all';
    const where = [];
    const params = [];
    if (status !== 'all') { params.push(status); where.push(`status = $${params.length}`); }
    if (kind !== 'all') { params.push(kind); where.push(`kind = $${params.length}`); }
    if (source !== 'all') { params.push(source); where.push(`source = $${params.length}`); }
    const { rows } = await pool.query(
      `SELECT * FROM code_errors ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY last_seen DESC LIMIT 300`,
      params
    );
    const { rows: [stats] } = await pool.query(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'open' AND kind = 'code')::int AS open_code,
        COUNT(*) FILTER (WHERE status = 'open' AND kind = 'runtime')::int AS open_runtime,
        COUNT(*) FILTER (WHERE last_seen > NOW() - INTERVAL '24 hours')::int AS last24,
        COUNT(*) FILTER (WHERE reopened AND status = 'open')::int AS reopened
      FROM code_errors`);

    const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const fmt = (d) => new Date(d).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const statusMeta = Object.fromEntries(CODE_ERROR_STATUSES.map(([v, l, c]) => [v, { label: l, color: c }]));
    const pill = (text, color) => `<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;background:${color}22;color:${color};border:1px solid ${color}55;">${text}</span>`;
    const filterLink = (key, value, label) => {
      const q = { status, kind, source, [key]: value };
      const active = q[key] === ({ status, kind, source })[key];
      return `<a href="/admin/code-errors?status=${q.status}&kind=${q.kind}&source=${q.source}" style="padding:5px 12px;border-radius:999px;font-size:12px;font-weight:700;text-decoration:none;border:1px solid rgba(255,255,255,${active ? '0.5' : '0.12'});color:${active ? '#fff' : 'rgba(255,255,255,0.5)'};background:${active ? 'rgba(255,255,255,0.1)' : 'transparent'};">${label}</a>`;
    };

    const cards = rows.map((e) => `
      <div class="glass" style="padding:16px 18px;border-radius:14px;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          ${e.kind === 'code' ? pill('Code bug', '#f87171') : pill('Runtime', '#fbbf24')}
          ${pill(e.source === 'client' ? 'App' : 'Server', e.source === 'client' ? '#60a5fa' : '#a78bfa')}
          ${e.reopened && e.status === 'open' ? pill('Came back after fix', '#f97316') : ''}
          <span style="flex:1;"></span>
          <select data-id="${e.id}" onchange="setErrorStatus(this)" aria-label="Status"
            style="padding:5px 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.12);background:#111;color:${statusMeta[e.status]?.color || '#fff'};font-size:12px;font-weight:700;font-family:inherit;cursor:pointer;">
            ${CODE_ERROR_STATUSES.map(([v, l]) => `<option value="${v}" style="background:#111;color:#fff;" ${v === e.status ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
        </div>
        <div style="margin-top:10px;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px;color:#fca5a5;word-break:break-word;">
          ${esc(e.name)}${e.code ? ` <span style="color:rgba(255,255,255,0.4);">[${esc(e.code)}]</span>` : ''}: ${esc(e.message)}
        </div>
        <div style="display:flex;gap:18px;flex-wrap:wrap;margin-top:8px;font-size:12px;color:rgba(255,255,255,0.55);">
          ${e.location ? `<span><b style="color:rgba(255,255,255,0.8);">Where:</b> <code>${esc(e.location)}</code></span>` : ''}
          ${e.route ? `<span><b style="color:rgba(255,255,255,0.8);">Request:</b> <code>${esc(e.route)}</code></span>` : ''}
          <span><b style="color:rgba(255,255,255,0.8);">Count:</b> ${e.count.toLocaleString()}</span>
          <span><b style="color:rgba(255,255,255,0.8);">First:</b> ${fmt(e.first_seen)}</span>
          <span><b style="color:rgba(255,255,255,0.8);">Last:</b> ${fmt(e.last_seen)}</span>
          ${e.last_user_id ? `<span><b style="color:rgba(255,255,255,0.8);">Last user id:</b> ${e.last_user_id}</span>` : ''}
          ${e.app_version ? `<span><b style="color:rgba(255,255,255,0.8);">App:</b> v${esc(e.app_version)}</span>` : ''}
        </div>
        <details style="margin-top:8px;">
          <summary style="cursor:pointer;font-size:12px;color:rgba(255,255,255,0.45);">Details</summary>
          ${e.context ? `<div style="margin-top:8px;font-size:12px;color:rgba(255,255,255,0.6);"><b>Logged with:</b> ${esc(e.context)}</div>` : ''}
          <pre style="margin-top:8px;padding:10px;border-radius:8px;background:rgba(0,0,0,0.4);font-size:11px;line-height:1.5;color:rgba(255,255,255,0.65);white-space:pre-wrap;word-break:break-word;max-height:320px;overflow:auto;">${esc(e.sample_stack || '(no stack)')}</pre>
          <div style="margin-top:8px;display:flex;gap:8px;align-items:center;">
            <input data-note="${e.id}" value="${esc(e.note || '')}" placeholder="Note (e.g. fixed in a899add)" maxlength="500"
              style="flex:1;padding:7px 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.12);background:#111;color:#fff;font-size:12px;font-family:inherit;">
            <button onclick="saveErrorNote(${e.id})" style="padding:7px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:transparent;color:#fff;font-size:12px;font-weight:700;cursor:pointer;">Save note</button>
          </div>
        </details>
      </div>`).join('');

    res.send(adminPage('Coding Errors', `
      <div class="breadcrumb"><a href="/admin">Dashboard</a> / Coding Errors</div>
      <h1 style="font-size:28px;font-weight:800;letter-spacing:-0.5px;">Coding Errors</h1>
      <p style="color:rgba(255,255,255,0.4);margin-top:4px;font-size:14px;">Errors from RepLab's own code on the server and in the app, grouped so each bug shows once with a count. Mark one Fixed after the fix ships; if it happens again it reopens.</p>
      <div class="stats" style="margin-top:18px;">
        <div class="stat glass"><div class="value" style="color:${stats.open_code ? '#f87171' : '#4ade80'};">${stats.open_code}</div><div class="label">Open code bugs</div></div>
        <div class="stat glass"><div class="value">${stats.open_runtime}</div><div class="label">Open runtime errors</div></div>
        <div class="stat glass"><div class="value">${stats.last24}</div><div class="label">Seen in last 24h</div></div>
        <div class="stat glass"><div class="value" style="color:${stats.reopened ? '#f97316' : 'inherit'};">${stats.reopened}</div><div class="label">Came back after fix</div></div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:18px;align-items:center;">
        ${filterLink('status', 'open', 'Open')}${filterLink('status', 'fixed', 'Fixed')}${filterLink('status', 'ignored', 'Ignored')}${filterLink('status', 'all', 'All statuses')}
        <span style="width:12px;"></span>
        ${filterLink('kind', 'code', 'Code bugs')}${filterLink('kind', 'runtime', 'Runtime')}${filterLink('kind', 'all', 'All types')}
        <span style="width:12px;"></span>
        ${filterLink('source', 'all', 'Server + App')}${filterLink('source', 'server', 'Server')}${filterLink('source', 'client', 'App')}
      </div>
      <div style="display:grid;gap:12px;margin-top:16px;">
        ${cards || '<div class="glass" style="padding:24px;border-radius:14px;text-align:center;color:rgba(255,255,255,0.4);">Nothing here for these filters.</div>'}
      </div>
      ${rows.length === 300 ? '<p style="color:rgba(255,255,255,0.4);font-size:12px;margin-top:10px;">Showing the 300 most recent.</p>' : ''}
      <script>
        var ERROR_COLORS = ${JSON.stringify(Object.fromEntries(CODE_ERROR_STATUSES.map(([v, , c]) => [v, c])))};
        async function postError(body) {
          var resp = await fetch('/admin/code-errors/update', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
          });
          if (!resp.ok) throw new Error('Save failed');
        }
        async function setErrorStatus(sel) {
          var prev = sel.dataset.prev || sel.querySelector('option[selected]').value;
          try {
            await postError({ id: Number(sel.dataset.id), status: sel.value });
            sel.dataset.prev = sel.value;
            sel.style.color = ERROR_COLORS[sel.value] || '#fff';
          } catch (e) { alert(e.message); sel.value = prev; }
        }
        async function saveErrorNote(id) {
          var input = document.querySelector('[data-note="' + id + '"]');
          try { await postError({ id: id, note: input.value }); input.style.borderColor = '#22c55e'; }
          catch (e) { alert(e.message); }
        }
      </script>
    `));
  } catch (err) {
    console.error('Coding Errors page error:', err);
    res.status(500).send('Failed to load coding errors');
  }
});

router.post('/code-errors/update', adminAuth, express.json(), validateBody(codeErrorUpdateBody), async (req, res) => {
  try {
    const { id, status, note } = req.body || {};
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid id' });
    if (status !== undefined) {
      if (!CODE_ERROR_STATUSES.some(([v]) => v === status)) return res.status(400).json({ error: 'Invalid status' });
      // Marking fixed/ignored clears "came back"; a later repeat sets it again.
      await pool.query('UPDATE code_errors SET status = $1, reopened = FALSE WHERE id = $2', [status, id]);
    }
    if (note !== undefined) {
      await pool.query('UPDATE code_errors SET note = $1 WHERE id = $2', [String(note).slice(0, 500), id]);
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('Coding error update failed', err);
    res.status(500).json({ error: 'Failed to save' });
  }
});

// ─── Audit Reports ──────────────────────────────────────────────────
// Persisted status for the launch-readiness audit (2026-04-24).
// Stored as JSON in admin_settings under a single key so the admin can mark
// items todo / in-progress / done / N/A and have it survive across sessions
// and devices. Manual-verification items use the same statuses.
const LAUNCH_AUDIT_KEY = 'audit_launch_2026_04_24_status';

router.post('/audit/status', adminAuth, express.json(), async (req, res) => {
  try {
    const { id, status } = req.body || {};
    if (typeof id !== 'string' || !/^[a-z0-9_-]+$/i.test(id)) {
      return res.status(400).json({ error: 'Invalid id' });
    }
    const valid = ['todo', 'inprogress', 'done', 'na'];
    if (!valid.includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
    const raw = await db.getAdminSetting(LAUNCH_AUDIT_KEY);
    let state = {};
    try { state = raw ? JSON.parse(raw) : {}; } catch { state = {}; }
    state[id] = status;
    await db.setAdminSetting(LAUNCH_AUDIT_KEY, JSON.stringify(state));
    res.json({ ok: true });
  } catch (err) {
    console.error('audit status update failed', err);
    res.status(500).json({ error: 'Update failed' });
  }
});

router.get('/audit', adminAuth, async (req, res) => {
  // Load saved statuses for the launch-readiness audit
  const rawStatus = await db.getAdminSetting(LAUNCH_AUDIT_KEY);
  let auditState = {};
  try { auditState = rawStatus ? JSON.parse(rawStatus) : {}; } catch { auditState = {}; }
  const STATUS_LABEL = { todo: 'TO DO', inprogress: 'IN PROGRESS', done: 'DONE', na: 'N/A' };
  const STATUS_STYLE = {
    todo:        'background:rgba(251,191,36,0.15);color:#fbbf24;border:1px solid rgba(251,191,36,0.3);',
    inprogress:  'background:rgba(59,130,246,0.18);color:#3b82f6;border:1px solid rgba(59,130,246,0.4);',
    done:        'background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);',
    na:          'background:rgba(255,255,255,0.06);color:rgba(255,255,255,0.45);border:1px solid rgba(255,255,255,0.12);',
  };
  const pill = (id) => {
    const s = auditState[id] || 'todo';
    return `<button onclick="cycleStatus('${id}')" id="pill-${id}" style="cursor:pointer;padding:3px 10px;border-radius:6px;font-size:10px;font-weight:700;letter-spacing:0.05em;${STATUS_STYLE[s]}">${STATUS_LABEL[s]}</button>`;
  };
  const checkbox = (id) => {
    const s = auditState[id] || 'todo';
    const checked = s === 'done' ? 'checked' : '';
    return `<input type="checkbox" id="cb-${id}" ${checked} onchange="toggleManual('${id}')" aria-label="Mark audit item ${id} as done" style="width:18px;height:18px;cursor:pointer;accent-color:#22c55e;" />`;
  };

  // Build category sections — array of { id, title, location } for each severity
  const BLOCKERS = [
    { id: 'bk1', title: "Bundle ID still <code>com.willfit.app</code>",                                      desc: 'App is branded RepLab. Decide final ID (e.g. <code>com.replab.fitness</code>) before first TestFlight or Play upload — bundle IDs cannot be changed once shipped.', loc: 'capacitor.config.json:2' },
    { id: 'bk2', title: 'Info.plist has zero usage-description strings',                                   desc: 'Apple will reject. Add NSUserNotificationUsageDescription, NSPhotoLibraryAddUsageDescription / NSPhotoLibraryUsageDescription / NSCameraUsageDescription as applicable.', loc: 'ios/App/App/Info.plist' },
    { id: 'bk3', title: 'AndroidManifest missing POST_NOTIFICATIONS permission',                          desc: 'Android 13+ users will silently never get push.', loc: 'android/app/src/main/AndroidManifest.xml' },
    { id: 'bk4', title: '<code>android:allowBackup="true"</code> on fitness data',                         desc: 'Privacy risk + Play Store data-safety red flag. Set to false unless implementing BackupAgent + encryption.', loc: 'AndroidManifest.xml:5' },
    { id: 'bk5', title: 'iOS push will never deliver — FCM/APNs not wired',                               desc: 'push.js explicitly notes "until FCM is added, iOS registrations sit in DB but never receive sends." Either wire FCM/APNs or strip push UI for v1.0 iOS.', loc: 'client/src/utils/push.js:14' },
    { id: 'bk6', title: 'Account-deletion discoverability (Apple 5.1.1(v))',                              desc: 'Delete-account exists but is buried at bottom of Profile with low contrast. Reviewers specifically test this. Verify server cascade actually wipes sessions/PBs/templates/metrics/tokens/etc.', loc: 'client/src/pages/Profile.jsx:830' },
    { id: 'bk7', title: 'Stripe-only payment will trigger iOS rejection (Apple 3.1.1)',                   desc: 'IAP required for digital content. Three options: implement Capacitor IAP, hide upgrade CTA on iOS builds, or strip premium tiers for v1.0.', loc: 'client/src/pages/Upgrade.jsx, Terms.jsx:34' },
    { id: 'bk8', title: 'No root <code>&lt;ErrorBoundary&gt;</code> wrapping Routes',                      desc: "Any unhandled render error = white screen forever. Component exists, just isn't used at root.", loc: 'client/src/App.jsx' },
  ];
  const HIGH = [
    { id: 'h1', title: 'Open redirect in bridge-token flow',                              desc: '<code>redirectPath</code> from URL goes straight into <code>window.location.replace()</code>. Validate same-origin first.', loc: 'client/src/context/AuthContext.jsx:48,81-82' },
    { id: 'h2', title: 'Admin password fallback accepts plaintext',                       desc: "If <code>ADMIN_PASS</code> doesn't start with <code>$2</code>, comparison silently runs anyway. Reject non-bcrypt at startup.", loc: 'server/routes/admin.js:82-85' },
    { id: 'h3', title: 'Profile photo: no MIME validation',                               desc: 'Accepts <code>data:image/svg+xml</code>, bloats DB with 500KB strings. Restrict to JPEG/PNG; consider object storage instead of base64-in-DB.', loc: 'server/routes/auth.js:464-483' },
    { id: 'h4', title: 'Race condition in WorkoutSession Promise.all',                    desc: 'Rapid session switching can mix data across templates (PBs from A + entries from B). Add AbortController keyed on templateId+date.', loc: 'client/src/pages/WorkoutSession.jsx:591-598' },
    { id: 'h5', title: 'Missing AbortController on bridge-token fetch chain',             desc: '"Set state on unmounted component" if user navigates mid-fetch.', loc: 'client/src/context/AuthContext.jsx:61-78' },
    { id: 'h6', title: 'Console.log / .warn / .error left in prod paths',                 desc: 'Visible in Safari Web Inspector / Chrome DevTools. Gate with <code>if (import.meta.env.DEV)</code>.', loc: 'push.js, Calendar.jsx, AuthContext.jsx, useExercises.js, FeaturedWorkoutSession.jsx' },
    { id: 'h7', title: 'Touch targets below 44pt iOS minimum',                            desc: 'Utilities timer buttons <code>h-9 w-9</code>; ExerciseCard reorder/swap/delete <code>h-10 w-10</code>. Bump to <code>h-12 w-12</code>.', loc: 'Utilities.jsx:432-456, ExerciseCard.jsx:192-215' },
    { id: 'h7b', title: 'Touch targets — secondary buttons (verification follow-up)',     desc: 'Surfaced during H7 verification: Utilities sound-toggle button (<code>w-10 h-10</code> + <code>w-9 h-9</code>) and ExerciseCard "Add Set" / "Delete Set" pill buttons (<code>h-10 px-2.5</code>) were also below the 44pt iOS minimum. Bumped to <code>w-12 h-12</code> / <code>h-12 px-3</code>.', loc: 'Utilities.jsx:403,495, ExerciseCard.jsx:234,253' },
    { id: 'h8', title: 'Featured Workouts held back but UI still references it',          desc: 'Apple rejects visible-but-incomplete features. Confirm zero cards/links route to FeaturedWorkoutSession in v1.0.', loc: 'App.jsx, Workouts.jsx' },
    { id: 'h9', title: 'Sentry disabled in prod (VITE_SENTRY_DSN unset)',                 desc: "Code-side fix DONE: app now logs a loud warning at boot if a production build was shipped without a DSN. <strong style=\"color:#fbbf24;\">Action still required:</strong> in the Render dashboard for the client build, add an environment variable <code>VITE_SENTRY_DSN</code> set to your Sentry project DSN (Sentry → Settings → Client Keys (DSN)), then trigger a redeploy. Once deployed, mark this DONE.", loc: 'client/src/sentry.js' },
  ];
  const MEDIUM = [
    { id: 'm1', title: 'Timezone mixing (parseISO UTC vs isToday local)',                 desc: 'Users near midnight in extreme timezones can see wrong day. Standardize on local YYYY-MM-DD.', loc: 'client/src/pages/WorkoutSession.jsx (multiple)' },
    { id: 'm2', title: 'Trainer sessions stored in in-memory Map',                        desc: 'Every server deploy logs out all trainers. Move to DB-backed sessions.', loc: 'server/routes/trainer.js:13' },
    { id: 'm3', title: 'Password reset token has no audit trail',                         desc: 'Token cleared on use which prevents reuse, but no <code>used_at</code> log for forensics.', loc: 'server/db.js' },
    { id: 'm4', title: 'Rate limit on /auth/refresh is IP-based, general limiter',        desc: 'Multi-device users could theoretically hit the cap. Move to per-userId.', loc: 'server/index.js:120' },
    { id: 'm5', title: 'Landscape orientation permitted on iPhone',                       desc: '<strong style="color:rgba(255,255,255,0.6);">Decision: keep landscape support.</strong> Verified working on Safari. No code change required.', loc: 'ios/App/App/Info.plist:35-40' },
    { id: 'm6', title: 'No deep-link / universal-link config',                            desc: "Code scaffolding DONE: server now serves <code>/.well-known/apple-app-site-association</code> + <code>/.well-known/assetlinks.json</code>; <code>client/src/utils/deepLink.js</code> wires <code>@capacitor/app</code> to React Router; AndroidManifest has the App Link intent-filter. <strong style=\"color:#fbbf24;\">Action still required:</strong> (1) finalize bundle ID (B1) and replace placeholder in both .well-known files; (2) put your Apple Team ID in place of TEAMID; (3) replace the Android SHA-256 placeholder with the fingerprint of your release signing key (Play Console → App signing); (4) edit <code>APP_HOSTS</code> in deepLink.js + the <code>&lt;data android:host=...&gt;</code> entries in AndroidManifest with your real production hostnames; (5) call <code>initDeepLinks(navigate)</code> from App.jsx once at mount; (6) in Xcode, add Associated Domains capability with <code>applinks:yourdomain.com</code>.", loc: 'server/index.js, client/src/utils/deepLink.js, client/android/app/src/main/AndroidManifest.xml' },
    { id: 'm7', title: 'Stale closure risk in WorkoutSession auto-fill',                  desc: 'handleBlur reads completedSets/autoFilled from outer scope; can overwrite a just-completed set.', loc: 'client/src/pages/WorkoutSession.jsx:833-836' },
  ];
  const LOW = [
    { id: 'l2', title: 'Missing Content-Security-Policy header',                          desc: 'Defense in depth.', loc: 'server/index.js' },
    { id: 'l3', title: 'HSTS missing <code>preload</code> directive',                     desc: 'Add <code>; preload</code> if you submit to the HSTS preload list.', loc: 'server/index.js:78' },
    { id: 'l4', title: 'Android minSdkVersion = 24 (Android 7)',                          desc: 'Modern apps target 26+. Bump if dependencies allow.', loc: 'client/android/variables.gradle:2' },
    { id: 'l5', title: 'No version sync automation across files',                         desc: 'Manual bumps in package.json, Info.plist MARKETING_VERSION, and build.gradle. Easy to mis-sync.', loc: 'multiple' },
    { id: 'l6', title: 'Splash <code>launchAutoHide: false</code>',                       desc: 'OK only if SplashScreen.hide() is called on mount. Verify or flip to true.', loc: 'client/capacitor.config.json:7' },
    { id: 'l7', title: 'Adaptive icon assets incomplete for Android',                     desc: 'Generate foreground/background/monochrome layers via capacitor-assets.', loc: 'android/app/src/main/res/' },
    { id: 'l8', title: 'Many <code>// eslint-disable-next-line</code> on hooks deps',     desc: 'Hidden bug surface. Audit each one when time permits.', loc: 'multiple' },
  ];
  const MANUAL = [
    { id: 'mv1',  title: 'Privacy policy URL live and reachable without an account',                  desc: 'Test in incognito.' },
    { id: 'mv2',  title: 'Terms URL live and matches Terms.jsx content',                              desc: 'Same incognito check.' },
    { id: 'mv3',  title: 'Account deletion actually removes all data server-side',                    desc: 'Create test account → log session → set PB → delete → verify zero rows in psql for that user across sessions/PBs/templates/metrics/tokens.' },
    { id: 'mv4',  title: 'App Privacy "nutrition labels" filled out (App Store Connect)',             desc: 'Email, phone, fitness data, photos, usage data (PostHog), diagnostics (Sentry).' },
    { id: 'mv5',  title: 'Google Play Data Safety form completed',                                    desc: 'Same disclosures as App Privacy.' },
    { id: 'mv6',  title: 'Sign in with Apple — only required if you add other social logins',         desc: 'Currently email/phone only, so likely N/A. Mark N/A if sticking with that.' },
    { id: 'mv7',  title: 'Privacy Policy mentions PostHog + Sentry data collection',                  desc: 'Required for Play Data Safety honesty.' },
    { id: 'mv8',  title: 'Screenshots + preview video prepared per spec',                             desc: 'iPhone 6.7", iPad 12.9", Android phone, Android tablet.' },
    { id: 'mv9',  title: 'Icon set complete (1024×1024 iOS, adaptive Android)',                       desc: 'Generate with capacitor-assets.' },
    { id: 'mv10', title: 'FCM / APNs credentials uploaded',                                           desc: 'Firebase console for FCM, Apple Dev portal for APNs.' },
    { id: 'mv11', title: 'All /test/* URLs 404 in production build',                                  desc: 'Verify no sandbox links escape.' },
  ];

  // ─── 2026-04-25 Comprehensive audit ────────────────────────────────
  // Code quality, UX polish, bugs/edge cases, and App Store readiness as of
  // 2026-04-25. The launch-readiness blockers from 2026-04-24 are referenced
  // by ID where still relevant — re-listed here only when status has shifted.
  const A25_CODE = [
    { id: 'a25c1', title: 'Workouts.jsx is ~5,400 lines',                                            desc: 'Single file mixes Browse Library, My Workouts, weekly view, modals, ticker, sticky-header PR list, and ~10 sandbox renderers. Hard to navigate; refactor risk grows weekly. Split into <code>WorkoutsHome.jsx</code>, <code>BrowseLibrary.jsx</code>, <code>WorkoutDetail.jsx</code> as a starter cut.', loc: 'client/src/pages/Workouts.jsx', sev: 'high' },
    { id: 'a25c2', title: 'WorkoutSession.jsx is ~3,700 lines',                                      desc: 'Same problem. The session, summary, share-image generator, swap-exercise modal, and tutorial overlay all live here. <code>WorkoutSummary</code> is already exported — extract it next, then the share-image canvas code, then the swap modal.', loc: 'client/src/pages/WorkoutSession.jsx', sev: 'high' },
    { id: 'a25c3', title: 'Dead code: Original Weekly View + Original My Workouts',                  desc: 'Both gated behind <code>{false &amp;&amp;</code> in Calendar.jsx and Workouts.jsx with "kept so you can swap back" comments. Source of stale-text drift — a "No workout" string was missed in the recent rename because of this. Either delete or move into a documented test page.', loc: 'Calendar.jsx:746-831, Workouts.jsx:4584-4618', sev: 'medium' },
    { id: 'a25c4', title: 'Untracked binary directories in repo root',                               desc: '<code>replab-videos/</code> (5MB) and <code>server/VidLib/</code> (8.5MB) are ignored on every commit. Add to <code>.gitignore</code> so git stops nagging, or move under Git LFS if you want them versioned. Not a real problem but pollutes <code>git status</code>.', loc: '.gitignore', sev: 'low' },
    { id: 'a25c5', title: 'EXERCISE_CARD_TRANSPARENT_TEST renamed but CSS class still says "test"',  desc: 'Toggle is now driven by <code>cardTheme</code> prop; the <code>.exercise-card-transparent-test</code> class in index.css is the dark-mode rule set, not a test. Rename to <code>.exercise-card-dark</code> when you have ten free minutes.', loc: 'client/src/index.css, client/src/components/ExerciseCard.jsx', sev: 'low' },
    { id: 'a25c6', title: 'Browse Library order pinned client-side',                                  desc: 'Hardcoded <code>BROWSE_LIBRARY_ORDER</code> in Workouts.jsx works for today\'s 7-program list. Move to <code>programs.sort_order</code> in the DB before adding the next program — or admin can\'t reorder without a code deploy.', loc: 'client/src/pages/Workouts.jsx:~1509', sev: 'medium' },
    { id: 'a25c7', title: 'WorkoutsWeeklyBarChart component kept but unmounted',                     desc: 'User asked to remove the chart "for now" — component definition + helpers + <code>wf-barRise</code> keyframe still in Workouts.jsx and index.css. Either re-mount or delete the dead code.', loc: 'Workouts.jsx, index.css', sev: 'low' },
    { id: 'a25c8', title: 'seedSummerShred.js is a standalone script not auto-run',                   desc: 'Migrations folder is the canonical place. Either move <code>seedSummerShred.js</code> under <code>server/migrations/</code> with the rest, or document that it must be run manually post-deploy.', loc: 'server/seedSummerShred.js', sev: 'low' },
    { id: 'a25c9', title: 'No automated test suite',                                                  desc: 'Recent changes to cascade autofill, Begin Program scheduling, and migration renaming were ship-and-test-on-phone. A handful of Vitest cases on the autofill/cascade/scheduling logic would catch regressions without leaving the laptop.', loc: '(none)', sev: 'medium' },
    { id: 'a25c10', title: 'Mixed line endings (LF ↔ CRLF) on commits',                              desc: 'Every git commit warns "LF will be replaced by CRLF". Add a <code>.gitattributes</code> with <code>* text=auto eol=lf</code> so collaborators on macOS/Linux don\'t see noise diffs.', loc: '.gitattributes', sev: 'low' },
  ];

  const A25_UX = [
    { id: 'a25u1', title: 'Featured Workouts is a partial feature behind visible UI',                desc: 'User confirmed they\'re "done with the app except Featured Workouts." Apple rejects visible-but-incomplete features. Either hide all entry points (homepage card, Workouts page references) until shipped, or finish before submission. Same root issue as H8 from 2026-04-24.', loc: 'App.jsx, Workouts.jsx, FeaturedWorkoutSession.jsx', sev: 'high' },
    { id: 'a25u2', title: 'Cascade autofill now overwrites manually-entered later sets',             desc: 'Recent change: editing set 4 always overwrites sets 5..N regardless of whether the user manually entered different values earlier. Documented behavior — but if a user does drop sets / pyramid sets, an early-set blur clobbers their plan. Consider undo toast on blur, or skip already-edited sets.', loc: 'WorkoutSession.jsx handleBlur', sev: 'medium' },
    { id: 'a25u3', title: 'Done button visually similar to Save as Template',                        desc: 'Both are full-width, same height tier, and the bottom one (Done) sits just below a red CTA. Users may tap Save thinking it dismisses. Differentiate weight: Save = primary red, Done = ghost/transparent (already done) — verify on phone that hierarchy reads.', loc: 'WorkoutSession.jsx WorkoutSummary', sev: 'low' },
    { id: 'a25u4', title: 'Loading spinner sits on top of skeleton shimmer',                          desc: 'Recent <code>LoadingSpinnerOverlay</code> component renders a center spinner over the skeleton. Some users find the duplication "noisy." Consider dropping the skeleton when the spinner shows, or vice versa.', loc: 'LoadingSpinnerOverlay.jsx + 6 pages', sev: 'low' },
    { id: 'a25u5', title: 'AI "Coming Soon" pill — no tap feedback',                                 desc: 'Disabled button has no onClick, so taps just do nothing. Some users will tap repeatedly assuming it\'s broken. Add a brief toast ("AI coach launches soon") on tap, or give the disabled button a clear visual press feedback.', loc: 'Workouts.jsx renderCreateMenu', sev: 'low' },
    { id: 'a25u6', title: 'Calendar weekly view "Rest Day" for any unscheduled day',                  desc: 'Every empty day now reads "Rest Day". Semantically correct in fitness UX, but a brand-new user with zero schedule sees a full week of "Rest Day" labels — could be confusing onboarding. Consider "Tap to schedule" prompt if user has no programs.', loc: 'Calendar.jsx weekly view', sev: 'low' },
    { id: 'a25u7', title: 'Dark Cards mode page bg is gray (#e8e8e8); BottomNav stays dark',          desc: 'Workout-session toggles to "Dark Cards" → page bg flips to light gray. Bottom nav and sticky header keep dark backgrounds. Visual cohesion is OK but the contrast bands look harsh on iPhone OLED. Consider tinting nav slightly when in dark-card mode, or limit dark-card to within the scrollable content area.', loc: 'WorkoutSession.jsx, Layout.jsx', sev: 'low' },
    { id: 'a25u8', title: 'Profile App Settings split across two subsections',                       desc: 'After moving Bible Verses to "Other Settings", the section is split: Workout Session Defaults (4 toggles) + Other Settings (1 toggle). Looks anemic. Consider folding all toggles into one list, or adding more "Other Settings" candidates (haptics, units, sound).', loc: 'Profile.jsx App Settings card', sev: 'low' },
    { id: 'a25u9', title: 'Workout summary share image: 1080×variable height',                        desc: 'Generated image height grows with exercise count. Long sessions (16-week Nippard week) produce 3000+px tall images that crash some Instagram Story uploads. Cap at 1920px and overflow into "+ N more sets" tail.', loc: 'WorkoutSession.jsx generateSummaryImage', sev: 'medium' },
    { id: 'a25u10', title: '"Personal Records by:" sticky header — only fix is on Workouts page',     desc: '1px sub-pixel sliver fix (top:-1px) was applied to one card. Audit other sticky-headers on the page (StickyHeader component, schedule cards) for the same issue.', loc: 'StickyHeader.jsx, multiple', sev: 'low' },
  ];

  const A25_BUG = [
    { id: 'a25b1', title: 'Athlean-X Summer Shred rename migration not yet run on prod',              desc: 'Migration <code>rename-summer-shred-to-athlean-x.js</code> committed and pushed. Until run against the Render Postgres, prod still shows "Summer Shred" as the program full name. Run: <code>node --env-file=server/.env server/migrations/rename-summer-shred-to-athlean-x.js</code>.', loc: 'server/migrations/rename-summer-shred-to-athlean-x.js', sev: 'blocker' },
    { id: 'a25b2', title: 'Begin Program now schedules every template — conflict modal grows huge',   desc: 'For Nippard 16×7 = 112 days, conflict-detection modal lists every existing scheduled day in that window. If the user already has months of scheduled workouts, the modal becomes unusable. Cap conflict list at first 10 + "and N more".', loc: 'Workouts.jsx tryApply', sev: 'medium' },
    { id: 'a25b3', title: 'Dark-mode swipe-row bg overrides completed-row green tint',                desc: 'Swipe-row in dark mode uses solid <code>#0a0a0a</code> (or dark green for completed). Verify on iPhone Safari that the green completed cue is still visible — the tint is subtle (rgb(11,32,18)).', loc: 'ExerciseCard.jsx isSwipeable', sev: 'low' },
    { id: 'a25b4', title: 'Stale closure risk in cascade autofill (M7 — open from 2026-04-24)',       desc: 'Recent simplification (always overwrite later non-completed sets) reduced surface but the underlying ref pattern still relies on <code>completedSetsRef.current</code>. Verify with rapid blur+complete sequence.', loc: 'WorkoutSession.jsx handleBlur', sev: 'low' },
    { id: 'a25b5', title: 'Profile App Settings icon size — Tailwind w-4.5 was a no-op',              desc: 'Recently fixed: <code>w-4.5</code> isn\'t a Tailwind step, so SVGs were rendering at native size. Audit the rest of the codebase for other w-4.5 / h-4.5 / m-N.5 strings that aren\'t valid steps.', loc: 'codebase-wide grep', sev: 'low' },
    { id: 'a25b6', title: 'replab-spinner-gradient animation duration hardcoded inconsistently',      desc: 'Different pages use 0.91s, 0.8s, defaults — quick standardize prevents subtle visual jank when navigating mid-load.', loc: 'multiple', sev: 'low' },
    { id: 'a25b7', title: 'No production smoke test for Begin Program flow',                          desc: 'Recently fixed bug (slice(0,7) limiting all programs to one week) shipped without a regression test. Recommend a manual checklist or one Playwright test on the next push.', loc: '(test infra)', sev: 'medium' },
    { id: 'a25b8', title: 'Auto-fill toggle behavior on rep range exercises',                          desc: 'Programs prescribe rep ranges (e.g., 8-12 reps). Cascade fill copies the entered value to later sets, but a user might want progressive overload (8, 10, 12). Document the new behavior in onboarding so users know to type each set.', loc: '(docs)', sev: 'low' },
    { id: 'a25b9', title: 'Workout-session settings menu position recalculated on every render',      desc: '<code>document.querySelector</code> + <code>getBoundingClientRect</code> inside style={() => ...}. Works but recomputes the dropdown anchor on every state change. Move into useEffect on showSessionMenu toggle.', loc: 'WorkoutSession.jsx settings menu', sev: 'low' },
    { id: 'a25b10', title: 'Card theme persists across sessions but not across users',                desc: '<code>wf-default-card-theme</code> in localStorage is per-device, not per-account. If a user logs out / logs in another account on the same phone, they inherit the previous user\'s theme. Sync to user record OR clear on logout.', loc: 'WorkoutSession.jsx + AuthContext', sev: 'low' },
  ];

  const A25_STORE = [
    { id: 'a25s1', title: 'Bundle ID still <code>com.willfit.app</code> — must change before TestFlight', desc: 'Same as BK1 from 2026-04-24. Bundle IDs cannot be changed after first upload. Decision blocker — once submitted, you\'re married to it. Recommend <code>com.replab.fitness</code> to match the brand.', loc: 'capacitor.config.json', sev: 'blocker' },
    { id: 'a25s2', title: 'Featured Workouts incomplete UI still surfaces in app',                    desc: 'User explicitly noted Featured Workouts isn\'t done. Hide ALL entry points until shipped. Apple Guideline 2.3.7 — "Show your app in its final form." Inspect homepage card, Workouts page, deep links, push CTAs.', loc: 'codebase-wide', sev: 'blocker' },
    { id: 'a25s3', title: 'IAP not implemented — Stripe-only payment will trigger Apple 3.1.1',       desc: 'Same as BK7. Until IAP via Capacitor or hidden upgrade CTA on iOS builds, App Review will reject. If Featured Workouts is the only premium content, deferring IAP = deferring premium = launch as free-tier-only.', loc: 'Upgrade.jsx', sev: 'blocker' },
    { id: 'a25s4', title: 'Push notifications not delivered on iOS — FCM/APNs not wired',             desc: 'Same as BK5. Code path exists, registrations sit in DB, no sends ever fire on iOS. Either wire APNs or hide push UI for v1.0 iOS build (web/Android still work).', loc: 'client/src/utils/push.js', sev: 'blocker' },
    { id: 'a25s5', title: 'Info.plist usage descriptions — still empty',                              desc: 'Apple rejects on missing NSPhotoLibraryAddUsageDescription / NSCameraUsageDescription / NSUserNotificationUsageDescription. 5-minute fix.', loc: 'ios/App/App/Info.plist', sev: 'blocker' },
    { id: 'a25s6', title: 'AndroidManifest POST_NOTIFICATIONS permission missing',                    desc: 'Same as BK3. Android 13+ silently never gets push without it.', loc: 'android/app/src/main/AndroidManifest.xml', sev: 'blocker' },
    { id: 'a25s7', title: '<code>android:allowBackup="true"</code> still set',                        desc: 'Same as BK4. Privacy + Play Store data-safety red flag. Set to false unless you implement BackupAgent + encryption.', loc: 'AndroidManifest.xml', sev: 'blocker' },
    { id: 'a25s8', title: 'Account deletion — discoverability check still pending',                    desc: 'Same as BK6. Apple 5.1.1(v) requires obvious deletion UX. Verify the Profile delete-account button is visible (low-contrast was the prior concern) and that the server-side cascade actually wipes everything.', loc: 'Profile.jsx', sev: 'blocker' },
    { id: 'a25s9', title: 'No root <code>&lt;ErrorBoundary&gt;</code>',                              desc: 'Same as BK8. Component exists; just isn\'t wrapped around <code>&lt;Outlet/&gt;</code> at App.jsx root. White-screen-of-death on any unhandled render error.', loc: 'client/src/App.jsx', sev: 'blocker' },
    { id: 'a25s10', title: 'Sentry DSN missing in Render env — H9 not yet closed',                    desc: 'Code-side fix is in (loud warning if missing). Action still required: add <code>VITE_SENTRY_DSN</code> in Render dashboard for the client build, redeploy. Without it you\'re shipping without crash reporting.', loc: 'Render dashboard', sev: 'high' },
    { id: 'a25s11', title: '/test/* sandbox routes still served in prod build',                       desc: 'Same as MV11. Verify <code>/test/brainstorm</code>, <code>/test/parallax</code>, <code>/test/cards</code>, etc. all 404 in the deployed bundle. Reviewers (and curious users) will find them.', loc: 'App.jsx routes', sev: 'high' },
    { id: 'a25s12', title: 'Privacy policy + Terms URLs reachable without an account',                desc: 'Same as MV1/MV2. Test in incognito. App Review will visit these URLs from a fresh browser.', loc: 'Privacy.jsx, Terms.jsx routes', sev: 'high' },
    { id: 'a25s13', title: 'Privacy policy must mention PostHog + Sentry + push',                    desc: 'Same as MV7. Required for Play Data Safety honesty + Apple App Privacy form. Walk through the policy line-by-line and confirm every external service is named.', loc: 'Privacy.jsx', sev: 'high' },
    { id: 'a25s14', title: 'Screenshots + preview video not yet prepared',                           desc: 'iPhone 6.7" + iPad 12.9" + Android phone + Android tablet. Use the in-app workout-summary share image as a starting point.', loc: '(asset prep)', sev: 'medium' },
    { id: 'a25s15', title: 'Universal links / deep links not yet finalized',                          desc: 'M6 scaffolding is done. Still needed: real production hostname, real Apple Team ID, real Android signing fingerprint in <code>.well-known/</code> files, then call <code>initDeepLinks(navigate)</code> in App.jsx mount.', loc: 'multiple', sev: 'medium' },
    { id: 'a25s16', title: 'App icon set incomplete (1024×1024 iOS, adaptive Android)',              desc: 'Use <code>capacitor-assets</code> or generate manually. Adaptive Android needs foreground/background/monochrome layers.', loc: 'ios/, android/', sev: 'medium' },
    { id: 'a25s17', title: 'App Store Connect / Play Console listings not drafted',                   desc: 'Title, subtitle, keywords (iOS), short + full description, category, age rating, content rights, advertising-id flag (Android), tax forms, banking. Plan a half-day for this.', loc: '(stores)', sev: 'medium' },
    { id: 'a25s18', title: 'TestFlight / Internal Track release pipeline never run',                  desc: 'No prior ipa or aab has been uploaded. First upload often surfaces signing/provisioning issues. Allow 1-2 days buffer.', loc: '(release tooling)', sev: 'medium' },
  ];

  const sevPill = (sev) => {
    const map = {
      blocker: 'background:rgba(239,68,68,0.15);color:#ef4444;border:1px solid rgba(239,68,68,0.3);',
      high:    'background:rgba(249,115,22,0.15);color:#f97316;border:1px solid rgba(249,115,22,0.3);',
      medium:  'background:rgba(251,191,36,0.15);color:#fbbf24;border:1px solid rgba(251,191,36,0.3);',
      low:     'background:rgba(255,255,255,0.06);color:rgba(255,255,255,0.55);border:1px solid rgba(255,255,255,0.12);',
    };
    return `<span style="padding:1px 6px;border-radius:4px;font-size:9px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;${map[sev] || map.low}">${sev}</span>`;
  };

  // For the new audit we want a Severity pill INSIDE the title cell.
  // Pre-decorate items so renderRow doesn't need a separate code path.
  const a25Decorate = (items) => items.map((it) => ({
    ...it,
    title: `${it.title}  ${sevPill(it.sev)}`,
  }));

  const a25CountBy = (sev, ...lists) => lists.flat().filter((i) => i.sev === sev).length;
  const A25_ALL = [...A25_CODE, ...A25_UX, ...A25_BUG, ...A25_STORE];
  const a25Counts = {
    blocker: a25CountBy('blocker', A25_ALL),
    high:    a25CountBy('high',    A25_ALL),
    medium:  a25CountBy('medium',  A25_ALL),
    low:     a25CountBy('low',     A25_ALL),
  };

  // Grid-based rendering — replaces the previous <table> layout. Strict
  // columns guarantee the Status pill is always on-screen; long location
  // paths or descriptions wrap inside their own column instead of pushing
  // the status off the page. Mobile stacks loc/status under the issue.
  const renderRow = (idx, item) => `
    <div class="audit-row">
      <div class="audit-num">${idx}</div>
      <div class="audit-title">${item.title}</div>
      <div class="audit-desc">${item.desc}</div>
      <div class="audit-loc">${item.loc || ''}</div>
      <div class="audit-status">${pill(item.id)}</div>
    </div>
  `;

  const renderManualRow = (idx, item) => `
    <div class="audit-row audit-row-manual">
      <div class="audit-cb">${checkbox(item.id)}</div>
      <div class="audit-num">${idx}</div>
      <div class="audit-title">${item.title}</div>
      <div class="audit-desc">${item.desc}</div>
      <div class="audit-status">${pill(item.id)}</div>
    </div>
  `;

  const renderTable = (rows, manual = false) => `
    <div class="audit-list ${manual ? 'audit-list-manual' : ''}">
      <div class="audit-row audit-head ${manual ? 'audit-row-manual' : ''}">
        ${manual ? '<div class="audit-cb">Done</div>' : ''}
        <div class="audit-num">#</div>
        <div class="audit-title">Issue</div>
        <div class="audit-desc">Description</div>
        ${manual ? '' : '<div class="audit-loc">Location</div>'}
        <div class="audit-status">Status</div>
      </div>
      ${rows.map((r, i) => manual ? renderManualRow(i + 1, r) : renderRow(i + 1, r)).join('')}
    </div>
  `;

  // ─── 2026-04-25 Comprehensive audit section ────────────────────────
  const a25Section = `
    <!-- ========== AUDIT: April 25, 2026 — Comprehensive (Code · UX · Bug · App Store) ========== -->
    <div class="glass" style="margin-bottom:16px;overflow:hidden;border-left:4px solid #ef4444;">
      <div class="audit-toggle" onclick="toggleAudit(99)" style="padding:16px 20px;display:flex;align-items:center;justify-content:space-between;">
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <span style="font-size:15px;font-weight:700;color:#fff;">Comprehensive Audit — April 25, 2026</span>
          <span style="padding:2px 8px;border-radius:5px;font-size:10px;font-weight:700;background:rgba(239,68,68,0.15);color:#ef4444;border:1px solid rgba(239,68,68,0.3);">${a25Counts.blocker} Blockers</span>
          <span style="padding:2px 8px;border-radius:5px;font-size:10px;font-weight:700;background:rgba(249,115,22,0.15);color:#f97316;border:1px solid rgba(249,115,22,0.3);">${a25Counts.high} High</span>
          <span style="padding:2px 8px;border-radius:5px;font-size:10px;font-weight:700;background:rgba(251,191,36,0.15);color:#fbbf24;border:1px solid rgba(251,191,36,0.3);">${a25Counts.medium} Med</span>
          <span style="padding:2px 8px;border-radius:5px;font-size:10px;font-weight:700;background:rgba(255,255,255,0.08);color:rgba(255,255,255,0.5);border:1px solid rgba(255,255,255,0.1);">${a25Counts.low} Low</span>
        </div>
        <svg id="audit-chev-99" class="audit-chevron open" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.4)" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
      </div>
      <div id="audit-body-99" class="audit-body open" style="padding:0 20px 20px;">

        <p style="color:rgba(255,255,255,0.5);font-size:13px;line-height:1.6;margin:0 0 24px;">
          Full-app audit covering code quality, UX, bugs/edge cases, and App Store readiness.
          User explicitly noted Featured Workouts is the one remaining feature in development.
          Severity pill is inside each row's title; status pill on the right cycles
          <strong style="color:#fbbf24;">TO DO</strong> →
          <strong style="color:#3b82f6;">IN PROGRESS</strong> →
          <strong style="color:#22c55e;">DONE</strong> →
          <strong style="color:rgba(255,255,255,0.6);">N/A</strong>.
          Items still open from the 2026-04-24 launch readiness audit are referenced by ID.
        </p>

        <!-- CODE -->
        <div class="glass" style="padding:24px;margin-bottom:24px;border-left:4px solid #3b82f6;">
          <h2 style="margin:0 0 8px;font-size:16px;color:#3b82f6;display:flex;align-items:center;gap:8px;">
            <span style="width:24px;height:24px;border-radius:50%;background:rgba(59,130,246,0.15);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;">${A25_CODE.length}</span>
            Code Quality
          </h2>
          <p style="color:rgba(255,255,255,0.4);font-size:11px;margin:0 0 12px;">File structure, dead code, dependencies, tech debt.</p>
          ${renderTable(a25Decorate(A25_CODE))}
        </div>

        <!-- UX -->
        <div class="glass" style="padding:24px;margin-bottom:24px;border-left:4px solid #a855f7;">
          <h2 style="margin:0 0 8px;font-size:16px;color:#a855f7;display:flex;align-items:center;gap:8px;">
            <span style="width:24px;height:24px;border-radius:50%;background:rgba(168,85,247,0.15);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;">${A25_UX.length}</span>
            UX & Polish
          </h2>
          <p style="color:rgba(255,255,255,0.4);font-size:11px;margin:0 0 12px;">Layout, hierarchy, copy, onboarding clarity, mobile fit.</p>
          ${renderTable(a25Decorate(A25_UX))}
        </div>

        <!-- BUG -->
        <div class="glass" style="padding:24px;margin-bottom:24px;border-left:4px solid #fbbf24;">
          <h2 style="margin:0 0 8px;font-size:16px;color:#fbbf24;display:flex;align-items:center;gap:8px;">
            <span style="width:24px;height:24px;border-radius:50%;background:rgba(251,191,36,0.15);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;">${A25_BUG.length}</span>
            Bugs & Edge Cases
          </h2>
          <p style="color:rgba(255,255,255,0.4);font-size:11px;margin:0 0 12px;">Things that may surface in real user sessions or recent regressions.</p>
          ${renderTable(a25Decorate(A25_BUG))}
        </div>

        <!-- APP STORE -->
        <div class="glass" style="padding:24px;margin-bottom:0;border-left:4px solid #ef4444;">
          <h2 style="margin:0 0 8px;font-size:16px;color:#ef4444;display:flex;align-items:center;gap:8px;">
            <span style="width:24px;height:24px;border-radius:50%;background:rgba(239,68,68,0.15);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;">${A25_STORE.length}</span>
            App Store / Play Store Readiness
          </h2>
          <p style="color:rgba(255,255,255,0.4);font-size:11px;margin:0 0 12px;">Bundle ID, IAP, push, privacy disclosure, store listings, signing.</p>
          ${renderTable(a25Decorate(A25_STORE))}
        </div>

      </div>
    </div>
  `;

  const launchSection = `
    <!-- ========== AUDIT: April 24, 2026 — Launch Readiness ========== -->
    <div class="glass" style="margin-bottom:16px;overflow:hidden;border-left:4px solid #ef4444;">
      <div class="audit-toggle" onclick="toggleAudit(0)" style="padding:16px 20px;display:flex;align-items:center;justify-content:space-between;">
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <span style="font-size:15px;font-weight:700;color:#fff;">Launch Readiness Audit — April 24, 2026</span>
          <span style="padding:2px 8px;border-radius:5px;font-size:10px;font-weight:700;background:rgba(239,68,68,0.15);color:#ef4444;border:1px solid rgba(239,68,68,0.3);">${BLOCKERS.length} Blockers</span>
          <span style="padding:2px 8px;border-radius:5px;font-size:10px;font-weight:700;background:rgba(249,115,22,0.15);color:#f97316;border:1px solid rgba(249,115,22,0.3);">${HIGH.length} High</span>
          <span style="padding:2px 8px;border-radius:5px;font-size:10px;font-weight:700;background:rgba(251,191,36,0.15);color:#fbbf24;border:1px solid rgba(251,191,36,0.3);">${MEDIUM.length} Med</span>
          <span style="padding:2px 8px;border-radius:5px;font-size:10px;font-weight:700;background:rgba(255,255,255,0.08);color:rgba(255,255,255,0.5);border:1px solid rgba(255,255,255,0.1);">${LOW.length} Low</span>
          <span style="padding:2px 8px;border-radius:5px;font-size:10px;font-weight:700;background:rgba(168,85,247,0.15);color:#a855f7;border:1px solid rgba(168,85,247,0.3);">${MANUAL.length} Manual</span>
        </div>
        <svg id="audit-chev-0" class="audit-chevron open" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.4)" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
      </div>
      <div id="audit-body-0" class="audit-body open" style="padding:0 20px 20px;">

        <p style="color:rgba(255,255,255,0.5);font-size:13px;line-height:1.6;margin:0 0 20px;">
          Pre-submission audit for v1.0 ship to App Store + Google Play. Click any status pill to cycle: <strong style="color:#fbbf24;">TO DO</strong> →
          <strong style="color:#3b82f6;">IN PROGRESS</strong> → <strong style="color:#22c55e;">DONE</strong> → <strong style="color:rgba(255,255,255,0.6);">N/A</strong>. Manual-verify items have a checkbox.
          Status persists in the database.
        </p>

        <!-- BLOCKERS -->
        <div class="glass" style="padding:24px;margin-bottom:20px;border-left:4px solid #ef4444;">
          <h2 style="margin:0 0 16px;font-size:16px;color:#ef4444;display:flex;align-items:center;gap:8px;">
            <span style="width:24px;height:24px;border-radius:50%;background:rgba(239,68,68,0.15);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;">${BLOCKERS.length}</span>
            Blockers — will be rejected / broken at launch
          </h2>
          ${renderTable(BLOCKERS)}
        </div>

        <!-- HIGH -->
        <div class="glass" style="padding:24px;margin-bottom:20px;border-left:4px solid #f97316;">
          <h2 style="margin:0 0 16px;font-size:16px;color:#f97316;display:flex;align-items:center;gap:8px;">
            <span style="width:24px;height:24px;border-radius:50%;background:rgba(249,115,22,0.15);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;">${HIGH.length}</span>
            High — real bugs / polish reviewers will notice
          </h2>
          ${renderTable(HIGH)}
        </div>

        <!-- MEDIUM -->
        <div class="glass" style="padding:24px;margin-bottom:20px;border-left:4px solid #fbbf24;">
          <h2 style="margin:0 0 16px;font-size:16px;color:#fbbf24;display:flex;align-items:center;gap:8px;">
            <span style="width:24px;height:24px;border-radius:50%;background:rgba(251,191,36,0.15);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;">${MEDIUM.length}</span>
            Medium — fix within first weeks after launch
          </h2>
          ${renderTable(MEDIUM)}
        </div>

        <!-- LOW -->
        <div class="glass" style="padding:24px;margin-bottom:20px;border-left:4px solid rgba(255,255,255,0.2);">
          <h2 style="margin:0 0 16px;font-size:16px;color:rgba(255,255,255,0.7);display:flex;align-items:center;gap:8px;">
            <span style="width:24px;height:24px;border-radius:50%;background:rgba(255,255,255,0.08);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;">${LOW.length}</span>
            Low — polish / tech debt
          </h2>
          ${renderTable(LOW)}
        </div>

        <!-- MANUAL VERIFICATION -->
        <div class="glass" style="padding:24px;margin-bottom:20px;border-left:4px solid #a855f7;">
          <h2 style="margin:0 0 16px;font-size:16px;color:#a855f7;display:flex;align-items:center;gap:8px;">
            <span style="width:24px;height:24px;border-radius:50%;background:rgba(168,85,247,0.15);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;">${MANUAL.length}</span>
            Manual Verification — check off as you confirm
          </h2>
          ${renderTable(MANUAL, true)}
        </div>

      </div>
    </div>

    <script>
      const STATUS_LABELS = ${JSON.stringify(STATUS_LABEL)};
      const STATUS_STYLES = ${JSON.stringify(STATUS_STYLE)};
      const STATUS_CYCLE = ['todo', 'inprogress', 'done', 'na'];

      async function setAuditStatus(id, status) {
        try {
          const res = await fetch('/admin/audit/status', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, status }),
            credentials: 'same-origin',
          });
          if (!res.ok) throw new Error('save failed');
          return true;
        } catch (e) {
          alert('Could not save status — please retry.');
          return false;
        }
      }

      function applyPillStyle(pill, status) {
        pill.textContent = STATUS_LABELS[status];
        pill.setAttribute('style',
          'cursor:pointer;padding:3px 10px;border-radius:6px;font-size:10px;font-weight:700;letter-spacing:0.05em;' + STATUS_STYLES[status]
        );
        pill.dataset.status = status;
      }

      async function cycleStatus(id) {
        const pill = document.getElementById('pill-' + id);
        if (!pill) return;
        const cur = pill.dataset.status || (pill.textContent || '').toLowerCase().replace(' ', '').replace('/', '');
        const norm = STATUS_CYCLE.includes(cur) ? cur : 'todo';
        const next = STATUS_CYCLE[(STATUS_CYCLE.indexOf(norm) + 1) % STATUS_CYCLE.length];
        const ok = await setAuditStatus(id, next);
        if (ok) {
          applyPillStyle(pill, next);
          const cb = document.getElementById('cb-' + id);
          if (cb) cb.checked = next === 'done';
        }
      }

      async function toggleManual(id) {
        const cb = document.getElementById('cb-' + id);
        const pill = document.getElementById('pill-' + id);
        if (!cb || !pill) return;
        const next = cb.checked ? 'done' : 'todo';
        const ok = await setAuditStatus(id, next);
        if (ok) {
          applyPillStyle(pill, next);
        } else {
          cb.checked = !cb.checked;
        }
      }

      // Initialize each pill's data-status from its current label
      document.querySelectorAll('[id^="pill-"]').forEach((p) => {
        const txt = (p.textContent || '').trim();
        for (const k of Object.keys(STATUS_LABELS)) {
          if (STATUS_LABELS[k] === txt) { p.dataset.status = k; break; }
        }
      });
    </script>
  `;

  res.send(adminPage('Audit Reports', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Audit Reports</div>
  <h1>Audit Reports</h1>
  <p style="color:rgba(255,255,255,0.5);margin-bottom:24px;">Audit findings — newest first. Click any report to expand.</p>

  <style>
    /* Flat layout — strip the .glass card chrome (background, blur, border,
       radius, left-accent). Audits separate via a thin bottom rule and
       generous spacing instead of nested panels. Status pills, status
       cycling, and collapsibility are unchanged. */
    .audit-flat .glass {
      background: transparent !important;
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
      border: 0 !important;
      border-radius: 0 !important;
      border-left: 0 !important;
    }
    /* Outer audit — divider line between reports */
    .audit-flat > .glass {
      padding-bottom: 12px !important;
      margin-bottom: 32px !important;
      border-bottom: 1px solid rgba(255,255,255,0.08) !important;
    }
    /* Inner severity blocks — keep top spacing for readability, no panel */
    .audit-flat .glass .glass {
      padding: 0 !important;
      margin: 24px 0 0 !important;
      border-bottom: 0 !important;
    }
    /* Section heading — colored bar on the left as the only severity cue */
    .audit-flat .glass .glass h2 {
      padding-left: 10px;
      border-left: 3px solid currentColor;
      line-height: 1.3;
    }
    /* Toggle + body padding adjustments */
    .audit-toggle { cursor:pointer; user-select:none; padding:16px 0 !important; }
    .audit-toggle:hover { background:rgba(255,255,255,0.02); }
    .audit-flat .audit-body { display:none; padding:0 !important; }
    .audit-flat .audit-body.open { display:block; }
    .audit-chevron { transition:transform 0.2s; }
    .audit-chevron.open { transform:rotate(180deg); }
    /* Tables breathe when there's no card around them */
    .audit-flat table { margin-top:8px; }

    /* ===== Grid-based audit rows (replaces &lt;table&gt;) =====
       Strict columns: # (32px) · Issue (220px) · Description (1fr) ·
       Location (200px) · Status (110px). overflow-wrap:anywhere on every
       cell so long titles, descriptions, or paths wrap inside their own
       column instead of shoving Status off-screen. */
    .audit-list { width:100%; margin-top:8px; }
    .audit-row {
      display: grid;
      grid-template-columns: 32px 220px 1fr 200px 110px;
      gap: 14px;
      padding: 12px 4px;
      align-items: start;
      border-bottom: 1px solid rgba(255,255,255,0.05);
    }
    .audit-row.audit-row-manual {
      grid-template-columns: 48px 32px 220px 1fr 110px;
    }
    .audit-row > div {
      min-width: 0;
      overflow-wrap: anywhere;
      word-break: break-word;
      white-space: normal;
    }
    .audit-row .audit-num {
      color: rgba(255,255,255,0.3);
      font-size: 13px;
      font-variant-numeric: tabular-nums;
    }
    .audit-row .audit-cb { display:flex; align-items:center; justify-content:center; }
    .audit-row .audit-title {
      color: #fff;
      font-size: 13px;
      font-weight: 700;
      line-height: 1.35;
    }
    .audit-row .audit-desc {
      color: rgba(255,255,255,0.6);
      font-size: 12px;
      line-height: 1.55;
    }
    .audit-row .audit-loc {
      color: rgba(255,255,255,0.4);
      font-size: 11px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      line-height: 1.5;
    }
    .audit-row .audit-status {
      text-align: right;
      align-self: start;
    }
    /* Header row */
    .audit-row.audit-head {
      border-bottom: 1px solid rgba(255,255,255,0.1);
      padding: 8px 4px;
    }
    .audit-row.audit-head > div {
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 1px;
      color: rgba(255,255,255,0.4);
      font-weight: 600;
    }
    .audit-row.audit-head .audit-status,
    .audit-row.audit-head .audit-cb {
      text-align: right;
    }
    .audit-row.audit-head .audit-cb { text-align: center; }
    /* Mobile: collapse title + description + location into the second
       column, leaving just # · stacked-content · status. Each piece keeps
       its own row so they stay readable. */
    @media (max-width: 720px) {
      .audit-row {
        grid-template-columns: 28px 1fr 90px;
      }
      .audit-row.audit-row-manual {
        grid-template-columns: 32px 28px 1fr 90px;
      }
      .audit-row .audit-desc {
        grid-column: 2 / -1;
        margin-top: 4px;
      }
      .audit-row .audit-loc {
        grid-column: 2 / -1;
        margin-top: 4px;
        font-size: 10px;
      }
      .audit-row.audit-head .audit-desc,
      .audit-row.audit-head .audit-loc { display:none; }
    }
  </style>
  <script>
    function toggleAudit(id) {
      var body = document.getElementById('audit-body-' + id);
      var chev = document.getElementById('audit-chev-' + id);
      body.classList.toggle('open');
      chev.classList.toggle('open');
    }
  </script>

  <div class="audit-flat">
  ${a25Section}
  ${launchSection}

  <!-- ========== AUDIT #1: April 3, 2026 ========== -->
  <div class="glass" style="margin-bottom:16px;overflow:hidden;">
    <div class="audit-toggle" onclick="toggleAudit(1)" style="padding:16px 20px;display:flex;align-items:center;justify-content:space-between;">
      <div style="display:flex;align-items:center;gap:12px;">
        <span style="font-size:15px;font-weight:700;color:#fff;">UX Audit — April 3, 2026</span>
        <span style="padding:2px 8px;border-radius:5px;font-size:10px;font-weight:700;background:rgba(239,68,68,0.15);color:#ef4444;border:1px solid rgba(239,68,68,0.3);">5 Critical</span>
        <span style="padding:2px 8px;border-radius:5px;font-size:10px;font-weight:700;background:rgba(249,115,22,0.15);color:#f97316;border:1px solid rgba(249,115,22,0.3);">3 High</span>
        <span style="padding:2px 8px;border-radius:5px;font-size:10px;font-weight:700;background:rgba(251,191,36,0.15);color:#fbbf24;border:1px solid rgba(251,191,36,0.3);">6 Med</span>
        <span style="padding:2px 8px;border-radius:5px;font-size:10px;font-weight:700;background:rgba(255,255,255,0.08);color:rgba(255,255,255,0.5);border:1px solid rgba(255,255,255,0.1);">4 Low</span>
      </div>
      <svg id="audit-chev-1" class="audit-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.4)" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
    </div>
    <div id="audit-body-1" class="audit-body" style="padding:0 20px 20px;">

  <!-- Critical -->
  <div class="glass" style="padding:24px;margin-bottom:20px;border-left:4px solid #ef4444;">
    <h2 style="margin:0 0 16px;font-size:16px;color:#ef4444;display:flex;align-items:center;gap:8px;">
      <span style="width:24px;height:24px;border-radius:50%;background:rgba(239,68,68,0.15);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;">5</span>
      Critical Issues
    </h2>
    <table style="width:100%;border-collapse:collapse;">
      <thead>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.1);">
          <th style="text-align:left;padding:8px 12px;font-size:10px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.4);">#</th>
          <th style="text-align:left;padding:8px 12px;font-size:10px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.4);">Issue</th>
          <th style="text-align:left;padding:8px 12px;font-size:10px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.4);">Location</th>
          <th style="text-align:left;padding:8px 12px;font-size:10px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.4);">Status</th>
        </tr>
      </thead>
      <tbody>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">1</td>
          <td style="padding:10px 12px;color:#fff;font-size:13px;"><strong>Schedule doesn't refetch when navigating weeks</strong><br><span style="color:rgba(255,255,255,0.4);font-size:11px;">fetchFrom/fetchTo only use monthOffset, not weekOffset. Users switching weeks see stale/missing data.</span></td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">Calendar.jsx:74-75</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">2</td>
          <td style="padding:10px 12px;color:#fff;font-size:13px;"><strong>Create Workout from calendar doesn't assign to date</strong><br><span style="color:rgba(255,255,255,0.4);font-size:11px;">CreateWorkout.jsx ignores the date query param. User creates workout but it's not scheduled on that day.</span></td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">CreateWorkout.jsx</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">3</td>
          <td style="padding:10px 12px;color:#fff;font-size:13px;"><strong>Swipe-to-complete uses exercise.name instead of keyName</strong><br><span style="color:rgba(255,255,255,0.4);font-size:11px;">For duplicate exercises, swipe completion targets the wrong card.</span></td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">ExerciseCard.jsx:111,113</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">4</td>
          <td style="padding:10px 12px;color:#fff;font-size:13px;"><strong>Can't complete workout with bodyweight/zero-weight exercises</strong><br><span style="color:rgba(255,255,255,0.4);font-size:11px;">Validation requires weight > 0 but doesn't account for -1 (BW) or 0.</span></td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">WorkoutSession.jsx:1085</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
        <tr>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">5</td>
          <td style="padding:10px 12px;color:#fff;font-size:13px;"><strong>Begin Program & Add Workout have no error handling</strong><br><span style="color:rgba(255,255,255,0.4);font-size:11px;">No try/catch around API calls. Network failures leave user stuck in modal with no feedback.</span></td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">Workouts.jsx:303-553</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
      </tbody>
    </table>
  </div>

  <!-- High -->
  <div class="glass" style="padding:24px;margin-bottom:20px;border-left:4px solid #f97316;">
    <h2 style="margin:0 0 16px;font-size:16px;color:#f97316;display:flex;align-items:center;gap:8px;">
      <span style="width:24px;height:24px;border-radius:50%;background:rgba(249,115,22,0.15);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;">3</span>
      High Issues
    </h2>
    <table style="width:100%;border-collapse:collapse;">
      <thead>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.1);">
          <th style="text-align:left;padding:8px 12px;font-size:10px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.4);">#</th>
          <th style="text-align:left;padding:8px 12px;font-size:10px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.4);">Issue</th>
          <th style="text-align:left;padding:8px 12px;font-size:10px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.4);">Location</th>
          <th style="text-align:left;padding:8px 12px;font-size:10px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.4);">Status</th>
        </tr>
      </thead>
      <tbody>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">6</td>
          <td style="padding:10px 12px;color:#fff;font-size:13px;"><strong>Day navigation arrows permanently disabled</strong><br><span style="color:rgba(255,255,255,0.4);font-size:11px;">dayNavDisabled set to true but never reset on component re-mount.</span></td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">WorkoutSession.jsx:1356</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">7</td>
          <td style="padding:10px 12px;color:#fff;font-size:13px;"><strong>Copy Workout fails silently if workout data can't be loaded</strong><br><span style="color:rgba(255,255,255,0.4);font-size:11px;">Schedule updated but no session created. Workout appears on calendar but can't be started.</span></td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">Calendar.jsx:344-364</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
        <tr>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">8</td>
          <td style="padding:10px 12px;color:#fff;font-size:13px;"><strong>Bottom "Create New Workout" button doesn't pass date</strong><br><span style="color:rgba(255,255,255,0.4);font-size:11px;">Only the top button includes the date param. Bottom button loses calendar context.</span></td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">Calendar.jsx:906</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
      </tbody>
    </table>
  </div>

  <!-- Medium -->
  <div class="glass" style="padding:24px;margin-bottom:20px;border-left:4px solid #fbbf24;">
    <h2 style="margin:0 0 16px;font-size:16px;color:#fbbf24;display:flex;align-items:center;gap:8px;">
      <span style="width:24px;height:24px;border-radius:50%;background:rgba(251,191,36,0.15);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;">6</span>
      Medium Issues
    </h2>
    <table style="width:100%;border-collapse:collapse;">
      <thead>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.1);">
          <th style="text-align:left;padding:8px 12px;font-size:10px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.4);">#</th>
          <th style="text-align:left;padding:8px 12px;font-size:10px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.4);">Issue</th>
          <th style="text-align:left;padding:8px 12px;font-size:10px;text-transform:uppercase;letter-spacing:1px;color:rgba(255,255,255,0.4);">Location</th>
        </tr>
      </thead>
      <tbody>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">9</td>
          <td style="padding:10px 12px;color:#fff;font-size:13px;">Weight suggestion applies to ALL sets, not just empty ones</td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">WorkoutSession.jsx:1797</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">10</td>
          <td style="padding:10px 12px;color:#fff;font-size:13px;">No loading state during Begin Program / Add Workout API calls</td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">Workouts.jsx:303-326</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">11</td>
          <td style="padding:10px 12px;color:#fff;font-size:13px;">No success feedback after Clear Calendar</td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">Calendar.jsx:231</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">12</td>
          <td style="padding:10px 12px;color:#fff;font-size:13px;">Date parsing in Insert Rest Day is fragile (timezone risk)</td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">Calendar.jsx:207</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">13</td>
          <td style="padding:10px 12px;color:#fff;font-size:13px;">Tapping empty day in week view does nothing (no hint to use edit button)</td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">Calendar.jsx:120-122</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
        <tr>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">14</td>
          <td style="padding:10px 12px;color:#fff;font-size:13px;">Notes lost when undoing an exercise swap</td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.4);font-size:12px;font-family:monospace;">WorkoutSession.jsx:997-1001</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
      </tbody>
    </table>
  </div>

  <!-- Low -->
  <div class="glass" style="padding:24px;margin-bottom:20px;border-left:4px solid rgba(255,255,255,0.2);">
    <h2 style="margin:0 0 16px;font-size:16px;color:rgba(255,255,255,0.5);display:flex;align-items:center;gap:8px;">
      <span style="width:24px;height:24px;border-radius:50%;background:rgba(255,255,255,0.08);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;">4</span>
      Low Issues
    </h2>
    <table style="width:100%;border-collapse:collapse;">
      <tbody>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">15</td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.5);font-size:13px;">Reps input accepts negative numbers on some devices</td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:12px;font-family:monospace;">ExerciseCard.jsx:398</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">16</td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.5);font-size:13px;">Undo toast for deleted exercise can be off-screen</td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:12px;font-family:monospace;">WorkoutSession.jsx:1842</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">17</td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.5);font-size:13px;">Progress bar doesn't guard against missing sets array</td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:12px;font-family:monospace;">WorkoutSession.jsx:1439</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
        <tr>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:13px;">18</td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.5);font-size:13px;">Tutorial weight variations can theoretically go negative</td>
          <td style="padding:10px 12px;color:rgba(255,255,255,0.3);font-size:12px;font-family:monospace;">WorkoutSession.jsx:1047</td>
          <td style="padding:10px 12px;"><span style="padding:3px 8px;border-radius:6px;font-size:10px;font-weight:700;background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">FIXED 4/4</span></td>
        </tr>
      </tbody>
    </table>
  </div>

  <!-- Summary -->
  <div class="glass" style="padding:24px;">
    <h2 style="margin:0 0 16px;font-size:16px;color:#fff;">Fix Priority</h2>
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:16px;">
      <div style="background:rgba(239,68,68,0.08);border:1px solid rgba(239,68,68,0.2);border-radius:12px;padding:16px;">
        <h3 style="margin:0 0 8px;font-size:12px;color:#ef4444;text-transform:uppercase;letter-spacing:1px;">Fix Now</h3>
        <p style="margin:0;font-size:12px;color:rgba(255,255,255,0.5);line-height:1.6;">
          1. Schedule refetch on week nav<br>
          2. Swipe-to-complete keyName<br>
          3. Mark complete for bodyweight<br>
          4. Error handling in Begin/Add flows
        </p>
      </div>
      <div style="background:rgba(249,115,22,0.08);border:1px solid rgba(249,115,22,0.2);border-radius:12px;padding:16px;">
        <h3 style="margin:0 0 8px;font-size:12px;color:#f97316;text-transform:uppercase;letter-spacing:1px;">Fix Next</h3>
        <p style="margin:0;font-size:12px;color:rgba(255,255,255,0.5);line-height:1.6;">
          5. Day navigation reset<br>
          6. Copy workout null check<br>
          7. Bottom create button date<br>
          8. CreateWorkout date param
        </p>
      </div>
      <div style="background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.2);border-radius:12px;padding:16px;">
        <h3 style="margin:0 0 8px;font-size:12px;color:#fbbf24;text-transform:uppercase;letter-spacing:1px;">Fix Later</h3>
        <p style="margin:0;font-size:12px;color:rgba(255,255,255,0.5);line-height:1.6;">
          9. Weight suggestion scope<br>
          10. Loading states<br>
          11. Success feedback<br>
          12-18. Medium &amp; low items
        </p>
      </div>
    </div>
  </div>
    </div><!-- /audit-body-1 -->
  </div><!-- /audit #1 -->
  </div><!-- /audit-flat -->

  `));
});

// ─── URL Conversion ─────────────────────────────────────────────────
// Migration checklist for switching the public domain from will-fit.shop
// to replab-fitness.com, moving the GitHub repo to the company account,
// and the App-Store-related downstream changes (bundle ID, deep links,
// Resend/Stripe/Render config). Status reuses the same admin_settings
// JSON blob as Audit Reports — IDs are namespaced with `urc_` so they
// don't collide with `bk*` / `a25*`.
router.get('/url-conversion', adminAuth, async (req, res) => {
  const rawStatus = await db.getAdminSetting(LAUNCH_AUDIT_KEY);
  let state = {};
  try { state = rawStatus ? JSON.parse(rawStatus) : {}; } catch { state = {}; }

  const STATUS_LABEL = { todo: 'TO DO', inprogress: 'IN PROGRESS', done: 'DONE', na: 'N/A' };
  const STATUS_STYLE = {
    todo:        'background:rgba(251,191,36,0.15);color:#fbbf24;border:1px solid rgba(251,191,36,0.3);',
    inprogress:  'background:rgba(59,130,246,0.18);color:#3b82f6;border:1px solid rgba(59,130,246,0.4);',
    done:        'background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);',
    na:          'background:rgba(255,255,255,0.06);color:rgba(255,255,255,0.45);border:1px solid rgba(255,255,255,0.12);',
  };
  const pill = (id) => {
    const s = state[id] || 'todo';
    return `<button onclick="cycleStatus('${id}')" id="pill-${id}" data-status="${s}" style="cursor:pointer;padding:3px 10px;border-radius:6px;font-size:10px;font-weight:700;letter-spacing:0.05em;${STATUS_STYLE[s]}">${STATUS_LABEL[s]}</button>`;
  };

  const SECTIONS = [
    {
      title: 'A · Code references — replace will-fit.shop with replab-fitness.com',
      items: [
        { id: 'urc_a1', title: 'server/email.js — 5 <code>from:</code> addresses + 4 hardcoded link URLs',                                              loc: 'server/email.js (lines 45, 69, 77, 90, 108, 112, 149, 213, 283)' },
        { id: 'urc_a2', title: 'server/routes/trainer.js — 6 dashboard link instances in copy/HTML',                                                    loc: 'server/routes/trainer.js (lines 277, 329, 513, 520, 575, 583)' },
        { id: 'urc_a3', title: 'server/routes/admin.js:166 — admin password-reset link uses <code>https://will-fit.shop/admin</code>',                  loc: 'server/routes/admin.js:166' },
        { id: 'urc_a4', title: 'server/routes/admin.js:170 — admin email <code>from:</code> address <code>noreply@will-fit.shop</code>',                loc: 'server/routes/admin.js:170' },
        { id: 'urc_a5', title: 'server/routes/billing.js — Stripe Checkout success/cancel URL fallback when <code>APP_URL</code> env unset',           loc: 'server/routes/billing.js:46, 166' },
        { id: 'urc_a6', title: 'client/src/pages/Workouts.jsx — share-text default + Messenger share link both reference will-fit.shop',                loc: 'client/src/pages/Workouts.jsx:1458, 1485' },
        { id: 'urc_a7', title: 'README.md — currently titled "WillFit"; rebrand and update URLs',                                                       loc: 'README.md' },
      ],
    },
    {
      title: 'B · Bundle ID — change from com.willfit.app (must change before first TestFlight upload)',
      items: [
        { id: 'urc_b1', title: 'Decide final bundle ID (recommendation: <code>com.replab.fitness</code>)',                                              loc: 'decision' },
        { id: 'urc_b2', title: 'client/capacitor.config.json:2 — <code>appId</code>',                                                                   loc: 'client/capacitor.config.json:2' },
        { id: 'urc_b3', title: 'iOS — <code>PRODUCT_BUNDLE_IDENTIFIER</code> on both Debug + Release configs',                                          loc: 'client/ios/App/App.xcodeproj/project.pbxproj:308, 329' },
        { id: 'urc_b4', title: 'Android — <code>namespace</code> + <code>applicationId</code>',                                                         loc: 'client/android/app/build.gradle:4, 7' },
        { id: 'urc_b5', title: 'Android — rename <code>com/willfit/app</code> directory + <code>package</code> declaration in MainActivity.java',       loc: 'client/android/app/src/main/java/com/willfit/app/MainActivity.java' },
        { id: 'urc_b6', title: 'Android — <code>package_name</code> + <code>custom_url_scheme</code> in strings.xml',                                   loc: 'client/android/app/src/main/res/values/strings.xml:5, 6' },
        { id: 'urc_b7', title: 'Expo mobile/ — <code>bundleIdentifier</code> + Android <code>package</code> (only relevant if Expo build still used)',  loc: 'mobile/app.json:18, 24' },
      ],
    },
    {
      title: 'C · Resend (transactional email) — DNS + sender addresses',
      items: [
        { id: 'urc_c1', title: 'Decide sender domain — <code>email.replab-fitness.com</code> (subdomain) or apex (<code>replab-fitness.com</code>)',    loc: 'decision' },
        { id: 'urc_c2', title: 'Resend dashboard — Add Domain → enter chosen domain → record the SPF + DKIM + DMARC values it shows',                  loc: 'resend.com/domains' },
        { id: 'urc_c3', title: 'New domain DNS — add SPF TXT (<code>v=spf1 include:_spf.resend.com ~all</code> or per Resend instructions)',           loc: 'DNS at registrar' },
        { id: 'urc_c4', title: 'New domain DNS — add 3 DKIM CNAME/TXT records from Resend',                                                            loc: 'DNS at registrar' },
        { id: 'urc_c5', title: 'New domain DNS — add DMARC TXT (<code>_dmarc</code> with policy <code>p=none</code> to start)',                        loc: 'DNS at registrar' },
        { id: 'urc_c6', title: 'Resend dashboard — click Verify; wait for green checks on all DNS records',                                            loc: 'resend.com/domains' },
        { id: 'urc_c7', title: 'Update sender addresses in code — all 5 instances in server/email.js + the 1 in server/routes/admin.js:170',           loc: 'server/email.js + server/routes/admin.js' },
        { id: 'urc_c8', title: 'Send a test email from each function (welcome, reset, signup notification, daily summary, push) and verify deliverability', loc: 'manual test' },
      ],
    },
    {
      title: 'D · DNS records at the new domain registrar (replab-fitness.com)',
      items: [
        { id: 'urc_d1', title: 'A or CNAME for the apex pointing at Render',                                                                            loc: 'DNS at registrar' },
        { id: 'urc_d2', title: 'CNAME <code>www</code> → Render (or apex CNAME flattening)',                                                            loc: 'DNS at registrar' },
        { id: 'urc_d3', title: 'CNAME for email subdomain (if using <code>email.replab-fitness.com</code>) — typically points at Resend',                loc: 'DNS at registrar' },
        { id: 'urc_d4', title: 'TTL low (300s) during cutover so you can roll back quickly',                                                            loc: 'DNS at registrar' },
      ],
    },
    {
      title: 'E · Render configuration',
      items: [
        { id: 'urc_e1', title: 'Render dashboard → Web Service → Settings → Custom Domains → Add <code>replab-fitness.com</code> + <code>www.replab-fitness.com</code>', loc: 'render.com' },
        { id: 'urc_e2', title: 'Wait for SSL cert provisioning (Let&apos;s Encrypt issuance — usually under 10 min once DNS resolves)',                  loc: 'render.com' },
        { id: 'urc_e3', title: 'Render env vars → set <code>APP_URL=https://replab-fitness.com</code> (overrides will-fit.shop fallback in billing.js)', loc: 'render.com env' },
        { id: 'urc_e4', title: 'Trigger a manual deploy after env var change',                                                                          loc: 'render.com' },
        { id: 'urc_e5', title: 'Smoke-test login, reset, Stripe Checkout, deep link, /admin and /trainer dashboards on the new domain',                  loc: 'manual test' },
        { id: 'urc_e6', title: 'Optional: 301 redirect from will-fit.shop → replab-fitness.com (keep alive 6+ months for old email links)',              loc: 'Render redirect rules' },
      ],
    },
    {
      title: 'F · Stripe',
      items: [
        { id: 'urc_f1', title: 'Stripe dashboard → Webhooks → update endpoint URL to <code>https://replab-fitness.com/billing/webhook</code>',          loc: 'dashboard.stripe.com' },
        { id: 'urc_f2', title: 'Verify <code>STRIPE_WEBHOOK_SECRET</code> in Render env still matches the (unchanged) signing secret',                  loc: 'render.com env' },
        { id: 'urc_f3', title: 'Test Checkout flow on new domain — confirm success and cancel URLs land back on replab-fitness.com',                    loc: 'manual test' },
        { id: 'urc_f4', title: 'Stripe Customer Portal — confirm return URL points to new domain (set in code via APP_URL — verify after deploy)',      loc: 'manual test' },
      ],
    },
    {
      title: 'G · Deep links / Universal Links (App Store readiness)',
      items: [
        { id: 'urc_g1', title: 'server/index.js:200 — replace <code>TEAMID</code> with real Apple Team ID + new bundle ID in apple-app-site-association', loc: 'server/index.js:194-205' },
        { id: 'urc_g2', title: 'server/index.js:218 — update <code>package_name</code> + Android signing SHA-256 fingerprint',                          loc: 'server/index.js:212-225' },
        { id: 'urc_g3', title: 'client/src/utils/deepLink.js:17 — add <code>replab-fitness.com</code> to <code>APP_HOSTS</code>',                       loc: 'client/src/utils/deepLink.js' },
        { id: 'urc_g4', title: 'AndroidManifest.xml — App Link intent-filter <code>&lt;data android:host=&quot;replab-fitness.com&quot;/&gt;</code>',   loc: 'client/android/app/src/main/AndroidManifest.xml' },
        { id: 'urc_g5', title: 'Xcode → Signing &amp; Capabilities → Associated Domains → add <code>applinks:replab-fitness.com</code>',                loc: 'Xcode' },
        { id: 'urc_g6', title: 'Get real Android signing SHA-256 (Play Console → App signing) and replace placeholder',                                  loc: 'play.google.com/console' },
        { id: 'urc_g7', title: 'Verify <code>https://replab-fitness.com/.well-known/apple-app-site-association</code> returns valid JSON over HTTPS',    loc: 'manual test' },
        { id: 'urc_g8', title: 'Verify <code>https://replab-fitness.com/.well-known/assetlinks.json</code> returns valid JSON over HTTPS',                loc: 'manual test' },
      ],
    },
    {
      title: 'H · GitHub repo migration (Wmartin23/WillFit → company account)',
      items: [
        { id: 'urc_h1', title: 'Create new repo under company GitHub org/user',                                                                          loc: 'github.com' },
        { id: 'urc_h2', title: 'Local — <code>git remote set-url origin https://github.com/&lt;NEW_OWNER&gt;/&lt;NEW_REPO&gt;.git</code>',               loc: 'local repo' },
        { id: 'urc_h3', title: 'Local — <code>git config user.name &quot;&lt;Company Name&gt;&quot;</code>',                                            loc: 'local repo' },
        { id: 'urc_h4', title: 'Local — <code>git config user.email &quot;&lt;Company Email&gt;&quot;</code>',                                          loc: 'local repo' },
        { id: 'urc_h5', title: 'Push all branches — <code>git push --all origin</code>',                                                                loc: 'local repo' },
        { id: 'urc_h6', title: 'Push all tags — <code>git push --tags origin</code>',                                                                   loc: 'local repo' },
        { id: 'urc_h7', title: 'Render → Service → Settings → Build &amp; Deploy → reconnect to new GitHub repo',                                       loc: 'render.com' },
        { id: 'urc_h8', title: 'Re-add deploy keys / fine-grained tokens / SSH keys for the new GitHub account',                                         loc: 'github.com / local' },
        { id: 'urc_h9', title: 'Update any GitHub Actions secrets / workflow secrets in the new repo',                                                   loc: 'github.com' },
        { id: 'urc_h10', title: 'Archive (or transfer) the old <code>Wmartin23/WillFit</code> repo so future contributors can&apos;t push to it accidentally', loc: 'github.com' },
        { id: 'urc_h11', title: 'Update any documentation / bookmarks / shared links pointing at the old repo URL',                                      loc: 'docs / external' },
      ],
    },
    {
      title: 'I · PostHog / Sentry (analytics + crash reporting)',
      items: [
        { id: 'urc_i1', title: 'PostHog → Project Settings → Authorized URLs / Allowed Domains → add replab-fitness.com',                                loc: 'app.posthog.com' },
        { id: 'urc_i2', title: 'Sentry → Project Settings → Allowed Domains → add replab-fitness.com',                                                   loc: 'sentry.io' },
        { id: 'urc_i3', title: '(Pending audit item h9 / a25s10) — set <code>VITE_SENTRY_DSN</code> in Render env, redeploy',                            loc: 'render.com env' },
      ],
    },
    {
      title: 'J · App Store Connect / Google Play Console listing URLs',
      items: [
        { id: 'urc_j1', title: 'App Store Connect → App Information → <strong>Privacy Policy URL</strong> → <code>https://replab-fitness.com/privacy</code>', loc: 'appstoreconnect.apple.com' },
        { id: 'urc_j2', title: 'App Store Connect → App Information → <strong>Marketing URL</strong> (optional) → <code>https://replab-fitness.com</code>',  loc: 'appstoreconnect.apple.com' },
        { id: 'urc_j3', title: 'App Store Connect → App Information → <strong>Support URL</strong> → <code>https://replab-fitness.com/support</code> (or contact page)', loc: 'appstoreconnect.apple.com' },
        { id: 'urc_j4', title: 'Play Console → Store Listing → <strong>Privacy Policy URL</strong> → <code>https://replab-fitness.com/privacy</code>',    loc: 'play.google.com/console' },
        { id: 'urc_j5', title: 'Play Console → Store Listing → <strong>Website</strong> → <code>https://replab-fitness.com</code>',                       loc: 'play.google.com/console' },
        { id: 'urc_j6', title: 'Both stores — <strong>Terms URL</strong> if requested → <code>https://replab-fitness.com/terms</code>',                  loc: 'both stores' },
      ],
    },
  ];

  // Render checklist sections
  const renderSection = (s, idx) => {
    const rows = s.items.map((it, i) => `
      <div class="urc-row">
        <div class="urc-num">${i + 1}</div>
        <div class="urc-title">${it.title}</div>
        <div class="urc-loc"><code>${it.loc}</code></div>
        <div class="urc-status">${pill(it.id)}</div>
      </div>
    `).join('');
    return `
      <section class="urc-section glass" style="margin-bottom:18px;">
        <div class="urc-section-head" onclick="toggleUrcSection(${idx})" style="cursor:pointer;padding:14px 18px;display:flex;align-items:center;justify-content:space-between;">
          <span style="font-size:14px;font-weight:700;color:#fff;">${s.title}</span>
          <svg id="urc-chev-${idx}" class="urc-chev open" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.4)" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5"/></svg>
        </div>
        <div id="urc-body-${idx}" class="urc-body open" style="padding:0 18px 16px;">
          <div class="urc-list">
            <div class="urc-row urc-head">
              <div class="urc-num">#</div>
              <div class="urc-title">Action</div>
              <div class="urc-loc">Location</div>
              <div class="urc-status">Status</div>
            </div>
            ${rows}
          </div>
        </div>
      </section>
    `;
  };

  res.send(adminPage('URL Conversion', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / URL Conversion</div>
  <div class="urc-print-area">
    <div class="urc-header glass" style="padding:20px 24px;margin-bottom:20px;border-left:3px solid #ef4444;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;">
        <div>
          <h1 style="font-size:22px;font-weight:800;color:#fff;margin:0 0 6px 0;letter-spacing:-0.01em;">URL Conversion Checklist</h1>
          <p style="font-size:13px;color:rgba(255,255,255,0.6);margin:0;line-height:1.5;">
            <strong style="color:#ef4444;">will-fit.shop</strong> &rarr; <strong style="color:#22c55e;">replab-fitness.com</strong> · GitHub repo migration · Resend / Render / Stripe / Deep-Link reconfiguration · App Store submission prep
          </p>
        </div>
        <div class="urc-no-print" style="display:flex;gap:8px;">
          <button onclick="urcPrint()" style="background:#ef4444;color:#fff;border:none;padding:9px 16px;border-radius:6px;font-size:12px;font-weight:700;letter-spacing:0.05em;cursor:pointer;text-transform:uppercase;">Export PDF</button>
        </div>
      </div>
    </div>

    <div class="urc-print-only" style="display:none;font-size:11px;color:#444;margin-bottom:14px;">
      Generated: <span id="urc-gen-date"></span> · RepLab admin · /admin/url-conversion
    </div>

    ${SECTIONS.map(renderSection).join('')}
  </div>

  <style>
    .urc-list { display:flex; flex-direction:column; gap:0; }
    .urc-row {
      display:grid;
      grid-template-columns: 32px 1fr 200px 110px;
      gap:14px;
      align-items:center;
      padding:11px 4px;
      border-bottom:1px solid rgba(255,255,255,0.05);
    }
    .urc-row:last-child { border-bottom:none; }
    .urc-row.urc-head {
      font-size:10px;
      text-transform:uppercase;
      letter-spacing:0.08em;
      color:rgba(255,255,255,0.4);
      padding:8px 4px;
      border-bottom:1px solid rgba(255,255,255,0.1);
    }
    .urc-num { color:rgba(255,255,255,0.4); font-size:11px; font-variant-numeric:tabular-nums; text-align:right; }
    .urc-title { color:#fff; font-size:13px; line-height:1.45; }
    .urc-title code { background:rgba(255,255,255,0.06); padding:1px 5px; border-radius:3px; font-size:11px; }
    .urc-loc { color:rgba(255,255,255,0.45); font-size:10.5px; font-family:ui-monospace,Menlo,monospace; word-break:break-all; }
    .urc-loc code { background:none; padding:0; }
    .urc-status { text-align:right; }
    .urc-chev { transition: transform 0.2s ease; }
    .urc-chev.open { transform: rotate(0deg); }
    .urc-body { transition: max-height 0.25s ease; }
    .urc-body:not(.open) { display:none; }
    .urc-section-head:hover { background:rgba(255,255,255,0.02); }

    @media (max-width:720px) {
      .urc-row { grid-template-columns: 28px 1fr 110px; }
      .urc-row .urc-loc { display:none; }
      .urc-row.urc-head .urc-loc { display:none; }
    }

    @media print {
      body { background:#fff !important; color:#000 !important; }
      .admin-sidebar, .admin-header, .breadcrumb, .urc-no-print { display:none !important; }
      .main-with-sidebar { margin-left:0 !important; padding:0 !important; }
      .urc-print-only { display:block !important; }
      .urc-print-area { color:#000 !important; }
      .urc-header, .urc-section { background:#fff !important; border:1px solid #ddd !important; box-shadow:none !important; page-break-inside:avoid; }
      .urc-header h1, .urc-section-head span, .urc-title { color:#000 !important; }
      .urc-header p, .urc-loc, .urc-num, .urc-row.urc-head { color:#555 !important; }
      .urc-body { display:block !important; }
      .urc-chev { display:none !important; }
      .urc-row { border-bottom:1px solid #eee !important; page-break-inside:avoid; }
      .urc-title code { background:#f0f0f0 !important; color:#000 !important; }
      [id^="pill-"] {
        background:#fff !important;
        color:#000 !important;
        border:1px solid #999 !important;
      }
      [id^="pill-"][data-status="done"] { background:#dcfce7 !important; border-color:#22c55e !important; color:#15803d !important; }
      [id^="pill-"][data-status="inprogress"] { background:#dbeafe !important; border-color:#3b82f6 !important; color:#1d4ed8 !important; }
      [id^="pill-"][data-status="todo"] { background:#fef3c7 !important; border-color:#fbbf24 !important; color:#92400e !important; }
      [id^="pill-"][data-status="na"] { background:#f3f4f6 !important; border-color:#9ca3af !important; color:#4b5563 !important; }
      a[href]::after { content:""; }
    }
  </style>

  <script>
    function toggleUrcSection(idx) {
      const body = document.getElementById('urc-body-' + idx);
      const chev = document.getElementById('urc-chev-' + idx);
      const open = body.classList.toggle('open');
      chev.style.transform = open ? '' : 'rotate(-90deg)';
    }
    function urcPrint() {
      // Expand every collapsed section so the export captures everything.
      document.querySelectorAll('.urc-body').forEach(b => b.classList.add('open'));
      const dateEl = document.getElementById('urc-gen-date');
      if (dateEl) dateEl.textContent = new Date().toLocaleString();
      window.print();
    }
  </script>
  `));
});

// ─── Database Backup ────────────────────────────────────────────────
router.get('/backup', adminAuth, async (req, res) => {
  const isDownload = req.query.download === '1';
  const isExcel = req.query.excel === '1';

  if (isDownload) {
    try {
      const tables = {};
      const queries = [
        ['users', `SELECT id, email, first_name, last_name, phone, plan, created_at FROM users ORDER BY id`],
        ['programs', `SELECT * FROM programs ORDER BY id`],
        ['templates', `SELECT * FROM templates ORDER BY id`],
        ['template_exercises', `SELECT * FROM template_exercises ORDER BY template_id, sort_order`],
        ['sessions', `SELECT * FROM sessions ORDER BY id`],
        ['session_entries', `SELECT * FROM session_entries ORDER BY session_id, id`],
        ['schedule_days', `SELECT * FROM schedule_days ORDER BY id`],
        ['personal_bests', `SELECT * FROM personal_bests ORDER BY user_id, exercise_name`],
        ['user_metrics', `SELECT * FROM user_metrics ORDER BY user_id`],
      ];

      for (const [name, sql] of queries) {
        try {
          const result = await pool.query(sql);
          tables[name] = result.rows;
        } catch (e) {
          tables[name] = { error: e.message };
        }
      }

      const backup = {
        exportDate: new Date().toISOString(),
        tables,
        counts: Object.fromEntries(
          Object.entries(tables).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0])
        ),
      };

      const ct = new Date().toLocaleString('en-US', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: true }).replace(/[/,:\s]+/g, '-').replace(/-+/g, '-');
      res.setHeader('Content-Disposition', `attachment; filename="replab-backup-${ct}.json"`);
      res.setHeader('Content-Type', 'application/json');
      return res.json(backup);
    } catch (err) {
      console.error('Backup failed:', err);
      return res.status(500).send('Backup failed: ' + err.message);
    }
  }

  if (isExcel) {
    try {

      // Fetch all raw tables
      const usersR = await pool.query(`SELECT id, email, first_name, last_name, phone, plan, created_at FROM users ORDER BY id`);
      const programsR = await pool.query(`SELECT * FROM programs ORDER BY id`);
      const templatesR = await pool.query(`SELECT * FROM templates ORDER BY id`);
      const templateExR = await pool.query(`SELECT * FROM template_exercises ORDER BY template_id, sort_order`);
      const sessionsR = await pool.query(`SELECT id, user_id, template_id, date, completed, notes, created_at FROM sessions ORDER BY id`);
      const entriesR = await pool.query(`SELECT * FROM session_entries ORDER BY session_id, id`);
      const scheduleR = await pool.query(`SELECT * FROM schedule_days WHERE schedule_date IS NOT NULL ORDER BY user_id, schedule_date`);
      const pbsR = await pool.query(`SELECT * FROM personal_bests ORDER BY user_id, exercise_name`);
      const metricsR = await pool.query(`SELECT * FROM user_metrics ORDER BY user_id`);

      // Build joined session report: sessions + entries + user info + template name
      const userMap = {};
      for (const u of usersR.rows) userMap[u.id] = u;
      const tplMap = {};
      for (const t of templatesR.rows) tplMap[t.id] = t;

      const joinedRows = [];
      for (const entry of entriesR.rows) {
        const session = sessionsR.rows.find(s => s.id === entry.session_id);
        if (!session) continue;
        const user = userMap[session.user_id] || {};
        const tpl = tplMap[session.template_id] || {};
        joinedRows.push({
          session_id: session.id,
          date: session.date,
          completed: session.completed,
          user_id: session.user_id,
          user_email: user.email || '',
          user_name: [user.first_name, user.last_name].filter(Boolean).join(' ') || '',
          template_id: session.template_id,
          template_name: tpl.name || '',
          exercise_name: entry.exercise_name,
          set_number: entry.set_number,
          weight: entry.weight,
          reps: entry.reps,
          is_completed: entry.is_completed,
        });
      }

      // Build PBs report with user info
      const pbJoined = pbsR.rows.map(pb => {
        const user = userMap[pb.user_id] || {};
        return {
          user_id: pb.user_id,
          user_email: user.email || '',
          user_name: [user.first_name, user.last_name].filter(Boolean).join(' ') || '',
          exercise_name: pb.exercise_name,
          best_weight: pb.best_weight,
          best_reps: pb.best_reps,
          achieved_at: pb.achieved_at,
        };
      });

      // Claude prompt sheet
      const claudePrompt = [
        { Instructions: 'PROMPT FOR CLAUDE IN EXCEL — Copy this into Claude to analyze your RepLab data:' },
        { Instructions: '' },
        { Instructions: 'You have a RepLab workout app Excel export with these sheets:' },
        { Instructions: '' },
        { Instructions: '1. "Session Report" — The main report. Each row is one set logged by a user. Columns: session_id, date, completed, user_id, user_email, user_name, template_id, template_name, exercise_name, set_number, weight, reps, is_completed.' },
        { Instructions: '' },
        { Instructions: '2. "Personal Bests" — Best weight×reps per exercise per user. Columns: user_id, user_email, user_name, exercise_name, best_weight, best_reps, achieved_at.' },
        { Instructions: '' },
        { Instructions: '3. Raw tables: "Users", "Programs", "Templates", "Template Exercises", "Sessions", "Session Entries", "Schedule", "User Metrics".' },
        { Instructions: '' },
        { Instructions: 'KEY RELATIONSHIPS:' },
        { Instructions: '- Users.id → Programs.user_id (user owns programs)' },
        { Instructions: '- Programs.id → Templates.program_id (program contains templates/workouts)' },
        { Instructions: '- Templates.id → Template_Exercises.template_id (template has exercises)' },
        { Instructions: '- Users.id → Sessions.user_id (user did workout session)' },
        { Instructions: '- Templates.id → Sessions.template_id (session is based on template)' },
        { Instructions: '- Sessions.id → Session_Entries.session_id (session has set entries)' },
        { Instructions: '- Users.id → Personal_Bests.user_id (user holds PR)' },
        { Instructions: '- Users.id → Schedule.user_id (user has scheduled workouts)' },
        { Instructions: '- Users.id → User_Metrics.user_id (user body stats)' },
        { Instructions: '' },
        { Instructions: 'USEFUL REPORTS TO ASK FOR:' },
        { Instructions: '- "Show total volume (weight × reps) per user per week"' },
        { Instructions: '- "Show workout frequency per user (sessions per week)"' },
        { Instructions: '- "Show progressive overload: weight trend per exercise per user over time"' },
        { Instructions: '- "Show most popular exercises across all users"' },
        { Instructions: '- "Show completion rate: % of sets marked completed per session"' },
        { Instructions: '- "Show user retention: last workout date per user"' },
        { Instructions: '- "Compare planned vs actual reps across all sessions"' },
        { Instructions: '- "Show PR history timeline for a specific user"' },
      ];

      const buf = await rowsToXlsxBuffer([
        { name: 'Claude Prompt', rows: claudePrompt },
        { name: 'Session Report', rows: joinedRows },
        { name: 'Personal Bests', rows: pbJoined },
        { name: 'Users', rows: usersR.rows },
        { name: 'Programs', rows: programsR.rows },
        { name: 'Templates', rows: templatesR.rows },
        { name: 'Template Exercises', rows: templateExR.rows },
        { name: 'Sessions', rows: sessionsR.rows },
        { name: 'Session Entries', rows: entriesR.rows },
        { name: 'Schedule', rows: scheduleR.rows },
        { name: 'User Metrics', rows: metricsR.rows },
      ]);
      const ct = new Date().toLocaleString('en-US', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: true }).replace(/[/,:\s]+/g, '-').replace(/-+/g, '-');
      res.setHeader('Content-Disposition', `attachment; filename="replab-report-${ct}.xlsx"`);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      return res.send(Buffer.from(buf));
    } catch (err) {
      console.error('Excel export failed:', err);
      return res.status(500).send('Excel export failed: ' + err.message);
    }
  }

  // Show backup page
  let counts = {};
  try {
    const result = await pool.query(`
      SELECT
        (SELECT COUNT(*) FROM users) AS users,
        (SELECT COUNT(*) FROM programs) AS programs,
        (SELECT COUNT(*) FROM templates) AS templates,
        (SELECT COUNT(*) FROM sessions) AS sessions,
        (SELECT COUNT(*) FROM session_entries) AS session_entries,
        (SELECT COUNT(*) FROM schedule_days WHERE schedule_date IS NOT NULL) AS schedule_days,
        (SELECT COUNT(*) FROM personal_bests) AS personal_bests
    `);
    counts = result.rows[0];
  } catch {}

  res.send(adminPage('Database Backup', `
  <div class="breadcrumb"><a href="/admin">Dashboard</a> / Database Backup</div>
  <h1>Database Backup</h1>
  <p style="color:rgba(255,255,255,0.5);margin-bottom:24px;">Download a full JSON export of all data in the database.</p>

  <div class="glass" style="padding:24px;margin-bottom:24px;">
    <h3 style="margin:0 0 16px 0;font-size:14px;color:rgba(255,255,255,0.5);text-transform:uppercase;letter-spacing:1px;">Current Data</h3>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:12px;">
      <div style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);border-radius:12px;padding:16px;text-align:center;">
        <div style="font-size:24px;font-weight:800;color:#fff;">${counts.users || 0}</div>
        <div style="font-size:11px;color:rgba(255,255,255,0.4);margin-top:4px;">Users</div>
      </div>
      <div style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);border-radius:12px;padding:16px;text-align:center;">
        <div style="font-size:24px;font-weight:800;color:#fff;">${counts.programs || 0}</div>
        <div style="font-size:11px;color:rgba(255,255,255,0.4);margin-top:4px;">Programs</div>
      </div>
      <div style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);border-radius:12px;padding:16px;text-align:center;">
        <div style="font-size:24px;font-weight:800;color:#fff;">${counts.templates || 0}</div>
        <div style="font-size:11px;color:rgba(255,255,255,0.4);margin-top:4px;">Templates</div>
      </div>
      <div style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);border-radius:12px;padding:16px;text-align:center;">
        <div style="font-size:24px;font-weight:800;color:#fff;">${counts.sessions || 0}</div>
        <div style="font-size:11px;color:rgba(255,255,255,0.4);margin-top:4px;">Sessions</div>
      </div>
      <div style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);border-radius:12px;padding:16px;text-align:center;">
        <div style="font-size:24px;font-weight:800;color:#fff;">${counts.session_entries || 0}</div>
        <div style="font-size:11px;color:rgba(255,255,255,0.4);margin-top:4px;">Set Entries</div>
      </div>
      <div style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);border-radius:12px;padding:16px;text-align:center;">
        <div style="font-size:24px;font-weight:800;color:#fff;">${counts.personal_bests || 0}</div>
        <div style="font-size:11px;color:rgba(255,255,255,0.4);margin-top:4px;">Personal Bests</div>
      </div>
    </div>
  </div>

  <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;">
    <a href="/admin/backup?download=1" class="btn" style="display:inline-flex;align-items:center;gap:8px;text-decoration:none;">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3"/></svg>
      Download Full Backup
    </a>
    <a href="/admin/backup?excel=1" class="btn" style="display:inline-flex;align-items:center;gap:8px;text-decoration:none;background:rgba(34,197,94,0.15);border:1px solid rgba(34,197,94,0.3);">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M3.375 19.5h17.25m-17.25 0a1.125 1.125 0 01-1.125-1.125M3.375 19.5h7.5c.621 0 1.125-.504 1.125-1.125m-9.75 0V5.625m0 12.75v-1.5c0-.621.504-1.125 1.125-1.125m18.375 2.625V5.625m0 12.75c0 .621-.504 1.125-1.125 1.125m1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125m0 3.75h-7.5A1.125 1.125 0 0112 18.375m9.75-12.75c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125m19.5 0v1.5c0 .621-.504 1.125-1.125 1.125M2.25 5.625v1.5c0 .621.504 1.125 1.125 1.125m0 0h17.25m-17.25 0h7.5c.621 0 1.125.504 1.125 1.125M3.375 8.25c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125m17.25-3.75h-7.5c-.621 0-1.125.504-1.125 1.125m8.625-1.125c.621 0 1.125.504 1.125 1.125v1.5c0 .621-.504 1.125-1.125 1.125"/></svg>
      Download Excel Report
    </a>
    <button onclick="document.getElementById('restore-file').click()" class="btn" style="display:inline-flex;align-items:center;gap:8px;background:rgba(239,68,68,0.15);border:1px solid rgba(239,68,68,0.3);cursor:pointer;">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5"/></svg>
      Restore from Backup
    </button>
    <input type="file" id="restore-file" accept=".json" aria-label="Select backup JSON file to restore" style="display:none;" onchange="handleRestoreFile(this)" />
  </div>
  <p style="color:rgba(255,255,255,0.3);font-size:12px;margin-top:12px;">Downloads as JSON with timestamp. Run backup before any major updates or migrations.</p>

  <!-- Restore confirmation modal -->
  <div id="restore-modal" style="display:none;position:fixed;inset:0;z-index:1000;background:rgba(0,0,0,0.8);backdrop-filter:blur(4px);display:none;align-items:center;justify-content:center;">
    <div style="background:#1a1a1a;border:1px solid rgba(255,255,255,0.1);border-radius:16px;padding:32px;max-width:480px;width:90%;margin:auto;position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);">
      <div style="width:48px;height:48px;border-radius:50%;background:rgba(239,68,68,0.1);display:flex;align-items:center;justify-content:center;margin:0 auto 16px;">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z"/></svg>
      </div>
      <h3 style="text-align:center;margin:0 0 8px;font-size:18px;">Restore from Backup</h3>
      <p style="text-align:center;color:rgba(255,255,255,0.5);font-size:13px;margin:0 0 8px;">This will <strong style="color:#ef4444;">delete all current data</strong> and replace it with the backup file.</p>
      <div id="restore-info" style="background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);border-radius:10px;padding:12px;margin:16px 0;font-size:12px;color:rgba(255,255,255,0.5);"></div>
      <p style="text-align:center;color:rgba(255,255,255,0.4);font-size:12px;margin:0 0 16px;">Type <strong style="color:#ef4444;">RESTORE</strong> to confirm:</p>
      <input type="text" id="restore-confirm" placeholder="RESTORE" aria-label="Type RESTORE to confirm" style="width:100%;box-sizing:border-box;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:10px;padding:12px;color:#fff;font-size:14px;text-align:center;margin-bottom:16px;outline:none;" />
      <div style="display:flex;gap:12px;">
        <button onclick="closeRestoreModal()" style="flex:1;padding:12px;border-radius:10px;background:rgba(255,255,255,0.1);color:#fff;border:none;font-weight:600;font-size:14px;cursor:pointer;">Cancel</button>
        <button id="restore-btn" onclick="executeRestore()" disabled style="flex:1;padding:12px;border-radius:10px;background:#ef4444;color:#fff;border:none;font-weight:600;font-size:14px;cursor:pointer;opacity:0.4;">Restore</button>
      </div>
      <div id="restore-status" style="text-align:center;margin-top:12px;font-size:13px;display:none;"></div>
    </div>
  </div>

  <script>
    let restoreData = null;

    function handleRestoreFile(input) {
      const file = input.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = function(e) {
        try {
          restoreData = JSON.parse(e.target.result);
          if (!restoreData.tables) { alert('Invalid backup file — missing tables object.'); return; }
          const info = document.getElementById('restore-info');
          info.innerHTML = '<strong style="color:#fff;">File:</strong> ' + file.name + '<br>' +
            '<strong style="color:#fff;">Backup date:</strong> ' + (restoreData.exportDate || 'Unknown') + '<br>' +
            '<strong style="color:#fff;">Rows:</strong> ' + Object.entries(restoreData.counts || {}).map(function(e) { return e[0] + ': ' + e[1]; }).join(', ');
          document.getElementById('restore-modal').style.display = 'block';
          document.getElementById('restore-confirm').value = '';
          document.getElementById('restore-btn').disabled = true;
          document.getElementById('restore-btn').style.opacity = '0.4';
          document.getElementById('restore-status').style.display = 'none';
        } catch(err) { alert('Could not parse backup file: ' + err.message); }
      };
      reader.readAsText(file);
      input.value = '';
    }

    document.addEventListener('input', function(e) {
      if (e.target.id === 'restore-confirm') {
        var ok = e.target.value === 'RESTORE';
        document.getElementById('restore-btn').disabled = !ok;
        document.getElementById('restore-btn').style.opacity = ok ? '1' : '0.4';
      }
    });

    function closeRestoreModal() {
      document.getElementById('restore-modal').style.display = 'none';
      restoreData = null;
    }

    async function executeRestore() {
      if (!restoreData) return;
      var btn = document.getElementById('restore-btn');
      var status = document.getElementById('restore-status');
      btn.disabled = true;
      btn.textContent = 'Restoring...';
      btn.style.opacity = '0.4';
      status.style.display = 'block';
      status.style.color = 'rgba(255,255,255,0.5)';
      status.textContent = 'Uploading and restoring...';
      try {
        var res = await fetch('/admin/backup/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // confirmation: 'RESTORE' mirrors the typed input above. The
          // server enforces the same string check, so direct API calls
          // without going through this form will be rejected.
          body: JSON.stringify(Object.assign({ confirmation: 'RESTORE' }, restoreData)),
        });
        var data = await res.json();
        if (res.ok) {
          status.style.color = '#22c55e';
          status.textContent = 'Restore complete! ' + (data.message || '');
          setTimeout(function() { window.location.reload(); }, 2000);
        } else {
          status.style.color = '#ef4444';
          status.textContent = 'Error: ' + (data.error || 'Unknown error');
          btn.disabled = false;
          btn.textContent = 'Restore';
          btn.style.opacity = '1';
        }
      } catch(err) {
        status.style.color = '#ef4444';
        status.textContent = 'Network error: ' + err.message;
        btn.disabled = false;
        btn.textContent = 'Restore';
        btn.style.opacity = '1';
      }
    }
  </script>
  `));
});

// ─── Restore from Backup ────────────────────────────────────────────
//
// Destructive: TRUNCATE-style wipe of every user's session/PB/schedule data
// before reinserting from the uploaded JSON. The admin UI already gates this
// behind a typed-"RESTORE" input — but a direct API call (curl, leaked admin
// session, mistargeted automation) could skip the UI. Mirror the typed
// confirmation on the server so the gate can't be bypassed, and surface the
// pre-flight row counts in the response so the admin sees exactly what's
// being deleted before it's gone.
router.post('/backup/restore', adminAuth, express.json({ limit: '50mb' }), async (req, res) => {
  const { tables, confirmation } = req.body;
  if (!tables) return res.status(400).json({ error: 'Invalid backup — missing tables' });

  // Server-side typed-confirmation gate. The admin UI sends `confirmation:
  // 'RESTORE'` only after the operator types it into the input. Anything that
  // skips that input is refused with the counts of what would have been
  // wiped, so the operator can see the blast radius and re-issue with
  // intent.
  if (confirmation !== 'RESTORE') {
    try {
      const counts = {};
      const tablesToCount = [
        'session_entries', 'personal_bests', 'schedule_days', 'user_metrics',
        'template_exercises', 'sessions', 'templates', 'programs',
      ];
      for (const t of tablesToCount) {
        const { rows } = await pool.query(`SELECT COUNT(*)::INT AS n FROM ${t}`);
        counts[t] = rows[0]?.n || 0;
      }
      const { rows: [{ n: userCount }] } = await pool.query(
        'SELECT COUNT(DISTINCT user_id)::INT AS n FROM sessions'
      );
      return res.status(400).json({
        error: 'Confirmation required',
        message: 'POST body must include `confirmation: "RESTORE"` to proceed. This call would wipe every user\'s data before reinserting from the backup.',
        wouldDelete: { ...counts, distinctUsersWithSessions: userCount },
      });
    } catch (err) {
      // If the count query itself fails, surface the original gating error
      // rather than leak a 500 — the operator still hasn't confirmed.
      return res.status(400).json({
        error: 'Confirmation required',
        message: 'POST body must include `confirmation: "RESTORE"` to proceed.',
      });
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Delete in reverse dependency order
    const deletions = [
      'session_entries', 'personal_bests', 'schedule_days', 'user_metrics',
      'template_exercises', 'sessions', 'templates', 'programs',
    ];
    for (const table of deletions) {
      await client.query(`DELETE FROM ${table}`);
    }

    // Helper to insert rows, skipping tables with errors or no data
    async function insertRows(table, rows) {
      if (!Array.isArray(rows) || rows.length === 0) return 0;
      let count = 0;
      for (const row of rows) {
        const keys = Object.keys(row);
        const vals = keys.map((_, i) => '$' + (i + 1));
        try {
          await client.query(
            `INSERT INTO ${table} (${keys.join(',')}) VALUES (${vals.join(',')}) ON CONFLICT DO NOTHING`,
            keys.map(k => row[k])
          );
          count++;
        } catch (e) {
          // Skip rows that fail (e.g. FK violations, missing columns)
        }
      }
      return count;
    }

    // Insert in dependency order
    const results = {};
    if (tables.users) {
      // Don't overwrite users table — users have passwords, auth tokens, etc.
      // Only restore non-user tables
      results.users = 'skipped (user accounts preserved)';
    }
    results.programs = await insertRows('programs', tables.programs);
    results.templates = await insertRows('templates', tables.templates);
    results.template_exercises = await insertRows('template_exercises', tables.template_exercises);
    results.sessions = await insertRows('sessions', tables.sessions);
    results.session_entries = await insertRows('session_entries', tables.session_entries);
    results.schedule_days = await insertRows('schedule_days', tables.schedule_days);
    results.personal_bests = await insertRows('personal_bests', tables.personal_bests);
    results.user_metrics = await insertRows('user_metrics', tables.user_metrics);

    // Reset sequences to max id so future inserts don't collide
    const sequences = [
      ['programs', 'programs_id_seq'],
      ['templates', 'templates_id_seq'],
      ['template_exercises', 'template_exercises_id_seq'],
      ['sessions', 'sessions_id_seq'],
      ['session_entries', 'session_entries_id_seq'],
      ['personal_bests', 'personal_bests_id_seq'],
      ['schedule_days', 'schedule_days_id_seq'],
    ];
    for (const [table, seq] of sequences) {
      try {
        await client.query(`SELECT setval('${seq}', COALESCE((SELECT MAX(id) FROM ${table}), 1))`);
      } catch {}
    }

    await client.query('COMMIT');
    res.json({ message: 'Restored successfully', results });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Restore failed:', err);
    res.status(500).json({ error: 'Restore failed: ' + err.message });
  } finally {
    client.release();
  }
});

// Streak-reminder debug runner — fires the same evaluation the scheduler uses
// against a single user, with the time-window and cooldown gates bypassed so
// you can test end-to-end any time of day. Returns a structured trace of
// which gate the user hit so you can see exactly why a push did or didn't
// land. Required only while wiring FCM credentials; can be removed later.
//
//   POST /admin/debug/streak-reminder
//   { "userId": 42, "skipTimeWindow": true, "skipCooldown": true }
router.post('/debug/streak-reminder', adminAuth, express.json(), async (req, res) => {
  try {
    const userId = Number(req.body?.userId);
    if (!Number.isFinite(userId) || userId <= 0) {
      return res.status(400).json({ error: 'userId (number) is required' });
    }
    const result = await evaluateStreakReminder(userId, {
      skipTimeWindow: req.body?.skipTimeWindow !== false,
      skipCooldown:   req.body?.skipCooldown   !== false,
    });
    res.json({ userId, ...result });
  } catch (err) {
    console.error('streak-reminder debug failed:', err);
    res.status(500).json({ error: err.message || 'failed' });
  }
});

export default router;
