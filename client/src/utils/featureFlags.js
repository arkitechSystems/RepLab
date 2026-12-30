import { useEffect } from 'react';
import { useAuth } from '../context/AuthContext';

// Pre-launch feature gates for Challenges, Trainers and Will's Beginner Program.
// (Featured Workouts opened to everyone on 2026-12-28.)
// They're account-based: only the owner's account sees these sections, on
// any device. Everyone else — including the Apple App Review demo account —
// sees them locked/hidden.
//
// To open every section to someone else, add their username to
// PREVIEW_USERNAMES; for just one section, add it to that section's set in
// SECTION_PREVIEW_USERNAMES (lowercase) — or their email to
// SECTION_PREVIEW_EMAILS when the username isn't known. To launch a section for everyone, remove its gate at the call
// site.
//
// Replaced the old per-device `?ff=<key>` URL unlock (2026-10-04), which
// worked for whoever opened the link regardless of account.

export const FF_CHALLENGES = 'challenges';
export const FF_TRAINERS = 'trainers';
// Will's Beginner Program (inside Featured Workouts): owner only for now.
export const FF_BEGINNER = 'beginner';
// Community feed: hidden 2026-12-29 until it has Report and Block (Apple guideline
// 1.2 and Google's user-content rule require them).
// Report, Block and the word filter are built. Opened on the website for a few hours on
// 2026-12-29, then hidden again by Will (Apple age rating). To reopen: docs/community-moderation.md.
export const FF_COMMUNITY = 'community';

// Owner accounts see every gated section.
const PREVIEW_USERNAMES = new Set(['wmartin']);

// Extra accounts that can see only some sections (lowercase usernames).
const SECTION_PREVIEW_USERNAMES = {
  [FF_TRAINERS]: new Set(['dfowler11', 'jmartin']),
  [FF_CHALLENGES]: new Set(),
};

// Same, by account email (lowercase).
const SECTION_PREVIEW_EMAILS = {
  [FF_TRAINERS]: new Set(['jetseyjalenm23@gmail.com']),
};

// Leftover localStorage keys from the retired ?ff= unlock.
const LEGACY_STORAGE_PREFIX = 'rl_ff_';

export function useFeatureFlag(key) {
  const { user } = useAuth();

  useEffect(() => {
    try { localStorage.removeItem(LEGACY_STORAGE_PREFIX + key); } catch {}
  }, [key]);

  // Always unlocked under `vite dev` (npm run dev) so gated features can be
  // built locally. import.meta.env.DEV is baked in at build time, so
  // production web and the native apps are unaffected.
  if (import.meta.env.DEV) return true;
  const username = String(user?.username || '').trim().toLowerCase();
  const email = String(user?.email || '').trim().toLowerCase();
  return PREVIEW_USERNAMES.has(username)
    || !!SECTION_PREVIEW_USERNAMES[key]?.has(username)
    || (!!email && !!SECTION_PREVIEW_EMAILS[key]?.has(email));
}
