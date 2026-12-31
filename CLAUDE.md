# RepLab

Monorepo: `client/` (React 18 + Vite + Tailwind, Capacitor iOS/Android) and `server/` (Express + PostgreSQL on Render). `npm run dev` at the root runs both.

Local development uses the Docker database `replab-dev-db` (port 5435), not production — see
`docs/local-dev-database.md`. Production's URL is in `server/.env.production-db`; never point
`server/.env` back at production, and production database reads/writes need Will's OK.

## Branch rule

Commit and push everything to `main` (which deploys the live site) unless Will says to use
another branch. Don't commit to `tanstack-query` or other feature branches on your own.

## Active project: TanStack Query migration

The migration was done on the `tanstack-query` branch (now merged; new work goes on `main`). The save point before it is tag `pre-tanstack-query` (commit `0e5bb7f`).
Read `docs/tanstack-query-migration.md` before touching data loading, saving or offline code — it holds the
decisions already made with Will, the phase plan, and the behavior that must keep working. Record new
questions and answers in its decision log.

Its **To-do** section lists what's left after the 2026-10-11 website release (all improvement-plan
branches merged by 2026-11-20; still open: manual and device checks). Remind Will of open items there.

## iOS releases

iOS builds come from Xcode Cloud: push a `testflight-*` tag (`docs/ios-release.md`; the cloud Mac is the backup).
Version and build numbers are kept in the repo's `project.pbxproj`.

## Keep in sync: trainer workout template

The trainer spreadsheet template (Excel/Google Sheets), the app's workout fields (workout session,
Create/Edit Workout), the Trainer Central upload importer, and the future Trainer Central
"Create a Workout / Program" web page must always match, so a filled-out sheet uploads straight into
the app. When you change workout/exercise/program fields or options in any of them, update all of
them — see `docs/trainer-workout-template.md`.

## Rule: link every CDN video to its exercise

Every time a video is added to the RepLab CDN, link it to its exercise in production (Will's standing
OK, 2026-12-27; it covers only the video link and the bookmark below). From `server/`:
`node --env-file=.env --env-file=.env.production-db scripts/link-cdn-video.js <id>-<name>.mp4` to preview,
then add `--apply`. Check that the exercise name matches the video's title. If the exercise is unclear, or
it already has a different CDN video, ask Will.

## Rule: bookmark every CDN video for Will

Will tracks which exercises still need his own recording through the bookmarks (Saved exercises)
on his account: username `Wmartin` (id 37, exact case — id 58 `wmartin` is a different account).
Whenever you link a RepLab CDN video (`replab-media.onrender.com`) to an exercise, also bookmark that
exercise for him by running, from `server/`:
`node --env-file=.env --env-file=.env.production-db scripts/bookmark-cdn-videos.js` (add `--dry-run`
to preview). It is idempotent and never removes a bookmark. It writes to production, which is
covered by Will's OK for the video link itself. The admin Exercise Library's
"Needs CDN Video" filter shows what is left to record.

## Keep in sync: help FAQ

The in-app Help chat (`client/src/components/HelpChat.jsx`, opened from the "?" header icons,
Profile > Help & FAQ and the Support page) answers from `client/src/data/helpFaq.js` — offline, no AI.
When a user-facing flow, button label or route changes, update the matching FAQ answers (and any
"Show me" route) in that file too, then run `npm test` in `client/` (every question must still find itself).
Don't mention owner-only features (Challenges, Trainer Central, Community, Will's Beginner Program) there.

## Community: before opening it to everyone

Report and Block are built; Community is still owner-only. `docs/community-moderation.md` has how they work
and the checklist to finish first.

## Next project: functionality improvement plan

`docs/functionality-improvement-plan.md` — replace hand-built backend code with tested libraries,
in order: audit fix + Dependabot → Playwright → pg-boss → node-pg-migrate → finish Zod. Read it
before starting any of those steps and keep its Status table current.
