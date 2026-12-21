// Rebuild Will's Hypertrophy Program (Featured) from data/willsHypertrophyPhase1.js.
//
// Builds the weeks in BUILT_WEEKS (Week 1 for now): 6 workouts + a Rest day per
// week, phase 'Phase 1', group_id wills_hypertrophy_<day>. Keeps the program id.
// Week 1's existing templates are updated in place (their sessions, schedule
// days and PRs stay linked); templates past the built weeks are deleted
// (schedule_days / personal_bests on them cascade, sessions keep their data
// with template_id set to NULL) — the dry run prints those counts first.
//
//   node --env-file=.env scripts/rebuild-wills-hypertrophy.js --dry-run
//   node --env-file=.env scripts/rebuild-wills-hypertrophy.js
// Production (only with Will's OK):
//   node --env-file=.env --env-file=.env.production-db scripts/rebuild-wills-hypertrophy.js --dry-run

import pool from '../dbPool.js';
import { rebuildWillsHypertrophy } from '../willsHypertrophySeed.js';

const dryRun = process.argv.includes('--dry-run');

try {
  const host = (process.env.DATABASE_URL || '').replace(/^.*@/, '').replace(/\/.*$/, '');
  console.log(`Database: ${host}${dryRun ? '  (DRY RUN — nothing is written)' : ''}`);
  const report = await rebuildWillsHypertrophy(pool, { dryRun, log: console.log });
  console.log(JSON.stringify(report, null, 2));
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
