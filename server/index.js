import * as Sentry from '@sentry/node';
import crypto from 'crypto';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import sanitize from './middleware/sanitize.js';
import path from 'path';
import { fileURLToPath } from 'url';

// Initialize Sentry for server-side error tracking
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || 'development',
    enabled: process.env.NODE_ENV === 'production',
    sampleRate: 1.0,
    tracesSampleRate: 0.1,
  });
}
import initDb from './initDb.js';
import authRoutes from './routes/auth.js';
import firebaseAuthProxy from './firebaseAuthProxy.js';
import programRoutes from './routes/programs.js';
import templateRoutes from './routes/templates.js';
import scheduleRoutes from './routes/schedule.js';
import sessionRoutes from './routes/sessions.js';
import pbRoutes from './routes/pbs.js';
import metricsRoutes from './routes/metrics.js';
import adminRoutes from './routes/admin.js';
import feedbackRoutes from './routes/feedback.js';
import aiRoutes from './routes/ai.js';
import exerciseRoutes from './routes/exercises.js';
import challengeRoutes from './routes/challenges.js';
import trainerRoutes from './routes/trainer.js';
import trainerDirectoryRoutes from './routes/trainers.js';
import billingRoutes from './routes/billing.js';
import shopRoutes from './routes/shop.js';
import workoutDashboardRoutes from './routes/workoutDashboard.js';
import sharingRoutes from './routes/sharing.js';
import pushRoutes from './routes/push.js';
import feedReactionsRoutes from './routes/feedReactions.js';
import communityRoutes from './routes/community.js';
import cardioRoutes from './routes/cardio.js';
import waitlistRoutes from './routes/waitlist.js';
import installRoutes from './routes/installs.js';
import config from './config.js';
import { userGuidePage } from './userGuide.js';
import { startBackgroundJobs } from './backgroundJobs.js';
import { installErrorTracker, requestContext } from './errorTracker.js';
import errorReportRoutes from './routes/errors.js';
import { clientIp } from './clientIp.js';
import { createAuthLimits } from './authLimits.js';

// Record every Error logged with console.error for the admin Coding Errors page.
installErrorTracker();

// In-memory error log for admin dashboard
export const errorLog = [];

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', 1); // trust only the first hop
app.use(clientIp); // req.ip = the visitor, not Cloudflare
// Before the body parsers and security headers: these pages are Firebase's own.
app.use(firebaseAuthProxy());
const PORT = process.env.PORT || 3024;

// In production, client is served from same origin (no CORS needed)
// In development, allow Vite dev server
const corsOptions = process.env.NODE_ENV === 'production'
  ? {}
  : { origin: ['http://localhost:5173', 'http://127.0.0.1:5173'] };
app.use(requestContext); // lets errorTracker name the route/user behind an error
app.use(cors(corsOptions));
app.use((req, res, next) => {
  if (req.originalUrl === '/billing/webhook') {
    express.raw({ type: 'application/json', limit: '1mb' })(req, res, next);
  } else {
    express.json({ limit: '1mb' })(req, res, next);
  }
});
app.use(cookieParser());
app.use(sanitize); // Strip XSS from all request inputs

// YouTube embed shim for the native app. The app's WebView runs on
// capacitor://localhost (iOS) / https://localhost (Android), not a real
// website, so YouTube's embedded player refuses to play there (error 153:
// no valid referrer/origin). The app instead frames this tiny page from
// our real domain, which in turn embeds YouTube — so YouTube sees
// replab-fitness.com. Registered before the security-header middleware:
// it's the one page allowed to be framed, and only by the app's origins.
const YT_ID = /^[\w-]{11}$/;
app.get('/yt-embed/:id', (req, res) => {
  const id = req.params.id;
  if (!YT_ID.test(id)) return res.status(400).send('Invalid video id');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Content-Security-Policy', [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    'frame-src https://www.youtube-nocookie.com https://www.youtube.com',
    "frame-ancestors 'self' capacitor://localhost ionic://localhost https://localhost http://localhost",
  ].join('; '));
  res.setHeader('Cache-Control', 'public, max-age=86400');
  const src = `https://www.youtube-nocookie.com/embed/${id}?playsinline=1&autoplay=1&rel=0&modestbranding=1`;
  res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Video</title><style>html,body{margin:0;height:100%;background:#000}iframe{border:0;width:100%;height:100%;display:block}</style></head><body><iframe src="${src}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></body></html>`);
});

// Smart app link used in shared workout messages (client/src/utils/shareText.js):
// sends whoever taps it to the right store for *their* phone — App Store on
// iPhone/iPad, Google Play on Android, the website everywhere else.
// Google Play listing went public 2026-11-27. Either URL can still be
// overridden on Render with APP_STORE_URL / PLAY_STORE_URL.
const APP_STORE_URL = process.env.APP_STORE_URL || 'https://apps.apple.com/app/replab-fitness/id6772774807';
const PLAY_STORE_URL = process.env.PLAY_STORE_URL || 'https://play.google.com/store/apps/details?id=com.replab.fitness';
app.get('/get', (req, res) => {
  const ua = req.get('user-agent') || '';
  let target = '/';
  if (/iPhone|iPad|iPod/i.test(ua)) target = APP_STORE_URL;
  else if (/Android/i.test(ua) && PLAY_STORE_URL) target = PLAY_STORE_URL;
  res.setHeader('Cache-Control', 'no-store');
  res.redirect(302, target);
});

// Firebase Auth's web sign-in frames https://<authDomain>/__/auth/iframe.
const FIREBASE_AUTH_FRAME = `https://${(process.env.VITE_FIREBASE_AUTH_DOMAIN || 'replabapp-c3a0d.firebaseapp.com').replace(/^https?:\/\//, '').replace(/\/.*$/, '')}`;

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '0'); // Disabled in favor of CSP; legacy header can cause issues
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    // Content Security Policy. Skipped on /admin and /trainer because those
    // are server-rendered pages with inline <style> + <script> blocks that
    // would trip strict CSP. The user-facing SPA gets the policy below.
    //
    // Allowed sources, with reason:
    //   - 'self' for same-origin assets
    //   - data: + blob: for canvas-generated PR share cards (prShare.js) and
    //     base64 profile photos
    //   - https://*.stripe.com for Stripe checkout/redirect
    //   - https://*.youtube.com / *.ytimg.com for the feed's video embeds + thumbnails
    //   - https://*.posthog.com for analytics
    //   - https://*.ingest.sentry.io for error reporting
    //   - https://i.ytimg.com (specifically) for thumbnails
    //   - 'unsafe-inline' on style — required by Tailwind's runtime-injected styles
    //     and inline style attributes; can be tightened with nonces later.
    //   - Google / Apple web sign-in (Firebase Auth JS SDK, popup + redirect):
    //     apis.google.com (gapi loader) + gstatic + Apple's JS in script-src;
    //     identitytoolkit / securetoken / googleapis / installations in
    //     connect-src; the Firebase auth domain (/__/auth/iframe), Google and
    //     Apple sign-in pages in frame-src. FIREBASE_AUTH_FRAME follows
    //     VITE_FIREBASE_AUTH_DOMAIN if it's ever moved to a custom domain.
    if (!req.path.startsWith('/admin') && !req.path.startsWith('/trainer')) {
      res.setHeader('Content-Security-Policy', [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' https://*.stripe.com https://js.stripe.com https://*.youtube.com https://*.posthog.com https://apis.google.com https://www.gstatic.com https://appleid.cdn-apple.com",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' data: blob: https: ",
        "media-src 'self' blob: https:",
        "connect-src 'self' https://*.stripe.com https://*.posthog.com https://*.ingest.sentry.io https://*.sentry.io https://api.resend.com https://api.anthropic.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com https://firebaseinstallations.googleapis.com",
        `frame-src 'self' https://*.stripe.com https://js.stripe.com https://*.youtube.com https://www.youtube-nocookie.com ${FIREBASE_AUTH_FRAME} https://accounts.google.com https://appleid.apple.com`,
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self' https://*.stripe.com",
        "frame-ancestors 'none'",
      ].join('; '));
    }
  }
  next();
});

// Rate limiting
const authLimits = createAuthLimits(); // see authLimits.js

// Per address, and phones on one carrier or gym Wi-Fi can share one.
const apiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 600,
  message: { error: 'Too many requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// AI endpoints are expensive (Anthropic API cost per call). Cap per IP to
// stop scripted abuse — unauthenticated hits are already blocked by auth
// middleware, but an authenticated attacker could still rack up the bill.
const aiLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: process.env.NODE_ENV === 'production' ? 20 : 200,
  message: { error: 'AI rate limit hit. Try again in an hour.' },
  standardHeaders: true,
  legacyHeaders: false,
});

app.use('/auth/login', authLimits.loginAddress, authLimits.loginAccount);
app.use(['/auth/signup', '/auth/social'], authLimits.signup);
app.use(['/auth/request-reset', '/admin/login'], authLimits.strict);
app.post('/trainer/login', express.urlencoded({ extended: false }), authLimits.trainerAddress, authLimits.trainerAccount);
// Refresh limiter is keyed on the refresh token (hashed) rather than IP.
// Per-token = effectively per-user-per-device, which is what we want — a heavy
// multi-device user behind a shared IP (coffee shop / VPN / family) won't get
// throttled by another user's traffic. A valid refresh token is required, so
// this endpoint is not an auth-bypass surface.
const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: process.env.NODE_ENV === 'production' ? 30 : 200,
  message: { error: 'Too many refresh attempts. Please log in again.' },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const token = req.body?.refreshToken;
    if (typeof token === 'string' && token.length > 10) {
      return 'rf:' + crypto.createHash('sha256').update(token).digest('hex').slice(0, 32);
    }
    return 'ip:' + ipKeyGenerator(req.ip || '');
  },
});
app.use('/auth/refresh', refreshLimiter);
// Data export is expensive (many joined queries) and nothing legitimate runs
// it more than a handful of times per day — cap it aggressively.
app.use('/auth/export-data', rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: process.env.NODE_ENV === 'production' ? 5 : 50,
  message: { error: 'Too many export requests. Try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
}));

// Universal Link / App Link discovery files. Both iOS and Android verify
// these endpoints are reachable (no auth, plain JSON, no redirect) before
// they'll route external HTTPS links into the app.
//
// All identity-coupled values (Apple Team ID, bundle ID, Android signing
// SHA-256) come from server/config.js, which reads them from env. Set the
// real values in Render env vars at LLC cutover — see MIGRATION.md.
app.get('/.well-known/apple-app-site-association', (_req, res) => {
  res.type('application/json').json({
    applinks: {
      apps: [],
      details: [{
        appID: `${config.APPLE_TEAM_ID}.${config.APP_BUNDLE_ID}`,
        paths: [
          '/session/*',
          '/featured-session/*',
          '/exercises/*',
          '/history/*',
        ],
      }],
    },
  });
});

app.get('/.well-known/assetlinks.json', (_req, res) => {
  res.type('application/json').json([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: config.APP_BUNDLE_ID,
      sha256_cert_fingerprints: [config.ANDROID_SIGNING_SHA256],
    },
  }]);
});

// Public user guide. Linked from the welcome email and footer.
app.get('/userguide', (_req, res) => {
  res.send(userGuidePage());
});

// Apply general limiter to all API routes
app.use('/programs', apiLimiter);
app.use('/templates', apiLimiter);
app.use('/schedule', apiLimiter);
app.use('/sessions', apiLimiter);
app.use('/pbs', apiLimiter);
app.use('/metrics', apiLimiter);
app.use('/feedback', apiLimiter);
app.use('/exercises', apiLimiter);
app.use('/challenges', apiLimiter);
app.use('/ai', aiLimiter);

// API Routes
app.use('/auth', authRoutes);
app.use('/programs', programRoutes);
app.use('/templates', templateRoutes);
app.use('/schedule', scheduleRoutes);
app.use('/sessions', sessionRoutes);
app.use('/pbs', pbRoutes);
app.use('/metrics', metricsRoutes);
app.use('/admin', adminRoutes);
app.use('/trainer', trainerRoutes);
app.use('/trainers', apiLimiter, trainerDirectoryRoutes);
app.use('/feedback', feedbackRoutes);
app.use('/ai', aiRoutes);
app.use('/exercises', exerciseRoutes);
app.use('/challenges', challengeRoutes);
// Rate-limit /billing routes but leave the Stripe webhook unlimited so we
// never reject legitimate Stripe deliveries during a burst.
app.use('/billing', (req, res, next) => {
  if (req.path === '/webhook') return next();
  return apiLimiter(req, res, next);
}, billingRoutes);
app.use('/shop', shopRoutes);
app.use('/workouts', workoutDashboardRoutes);
app.use('/sharing', apiLimiter, sharingRoutes);
app.use('/push', pushRoutes);
app.use('/feed/reactions', apiLimiter, feedReactionsRoutes);
app.use('/community', apiLimiter, communityRoutes);
app.use('/cardio', cardioRoutes);
app.use('/waitlist', apiLimiter, waitlistRoutes);
// Browser crash reports for the admin Coding Errors page. Sent at most once
// per distinct error per page load, so a low per-IP cap is plenty.
app.use('/errors', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 30 : 300,
  message: { error: 'Too many requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
}), errorReportRoutes);
// Unauthenticated install reporting — a real device hits this once or twice
// per install (report + link), so a tight per-IP cap is plenty.
app.use('/installs', rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: process.env.NODE_ENV === 'production' ? 20 : 200,
  message: { error: 'Too many requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
}), installRoutes);

// Health check — pinged by UptimeRobot to prevent Render free-tier sleep
app.get('/health', (req, res) => res.json({
  status: 'ok',
  uptime: process.uptime(),
  timestamp: new Date().toISOString(),
}));

// Public landing-page stats — exercise count + featured (Pro Coach) program
// count. No auth, lightweight read. Used by the public marketing landing
// page (LandingPageTest) to render live numbers instead of hard-coded
// ones. Wrapped in a try/catch so a transient DB hiccup degrades to the
// last-known fallback values the client ships with (no 500 to the
// public root). Caches lightly at the CDN layer — counts move slowly.
app.get('/api/public/stats', async (_req, res) => {
  try {
    const { default: pool } = await import('./dbPool.js');
    const [exRes, progRes] = await Promise.all([
      pool.query('SELECT COUNT(*)::int AS n FROM exercises WHERE created_by IS NULL'),
      pool.query('SELECT COUNT(*)::int AS n FROM programs WHERE is_featured = TRUE'),
    ]);
    res.setHeader('Cache-Control', 'public, max-age=300'); // 5-minute CDN cache
    res.json({
      exercises: exRes.rows[0]?.n ?? 0,
      programs: progRes.rows[0]?.n ?? 0,
    });
  } catch (err) {
    res.status(500).json({ error: 'stats_unavailable' });
  }
});

// Printable program PDFs (Featured > Download PDF). Not in client/public, so they
// don't add to the size of the iOS / Android apps.
app.use('/downloads', express.static(path.join(__dirname, 'downloads'), {
  fallthrough: false,
  setHeaders(res) {
    res.setHeader('Content-Disposition', 'attachment; filename="Wills Hypertrophy Program (Phase One).pdf"');
  },
}));

// Serve exercise demo videos
app.use('/videos', express.static(path.join(__dirname, 'VidLib')));

// Serve built client in production.
//   - /assets/* files are content-hashed by Vite (index-CgIhV5KL.js, etc.)
//     so they're safe to cache aggressively forever (immutable).
//   - index.html must NOT be cached — it references those hashed assets and
//     a new deploy changes which hashes are valid. Without no-cache here,
//     browsers serve stale HTML pointing at chunks that no longer exist on
//     the server, which produces the dreaded "Failed to load module script:
//     Expected JavaScript-or-Wasm module script but server responded with
//     MIME type of text/html" error.
const clientDist = path.join(__dirname, '..', 'client', 'dist');
app.use(express.static(clientDist, {
  setHeaders(res, filePath) {
    if (filePath.endsWith('index.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  },
}));
// Catch-all for React SPA — skip server-rendered pages (/admin, /trainer).
// Critically, /assets/* requests must NEVER fall through to index.html: if a
// hashed chunk is missing, return a clean 404 so the browser surfaces it
// (and our lazyWithRetry / SW recovery can react) instead of "successfully"
// loading HTML as JavaScript.
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/admin') || req.path.startsWith('/trainer') || req.path.startsWith('/workouts')) {
    return next();
  }
  if (req.path.startsWith('/assets/')) {
    return res.status(404).send('Asset not found');
  }
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(clientDist, 'index.html'));
});

// Error capture middleware — stores last 50 errors in memory for admin dashboard + Sentry
app.use((err, req, res, next) => {
  // A broken address such as /%c0 (bots try these): the request is wrong, not
  // RepLab, so answer 400 and don't record it as an error.
  if (err instanceof URIError) return res.status(400).json({ error: 'Bad request' });
  errorLog.unshift({
    message: err.message,
    stack: err.stack,
    method: req.method,
    url: req.originalUrl,
    timestamp: new Date().toISOString(),
  });
  if (errorLog.length > 50) errorLog.length = 50;
  // console.error records it for Coding Errors and reports it to Sentry
  // (errorTracker.js).
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

export { app };

// Initialize database then start server (skip when imported for testing)
if (process.env.NODE_ENV !== 'test') {
  initDb()
    .then(() => {
      app.listen(PORT, '0.0.0.0', () => {
        console.log(`RepLab server running on http://localhost:${PORT}`);

        // Daily summary email, idle-session auto-complete + reminder, daily
        // workout reminder, weekly summary push, Community applause pushes.
        startBackgroundJobs();
      });
    })
    .catch((err) => {
      console.error('Failed to initialize database:', err);
      process.exit(1);
    });
}
