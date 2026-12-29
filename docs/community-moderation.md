# RepLab Community: Report and Block

Built 2026-12-29. The Community is still owner-only (`FF_COMMUNITY` in
`client/src/utils/featureFlags.js`).

| What | Where |
|---|---|
| Report / Block menu ("…" on other people's activity) | `client/src/components/CommunityItemMenu.jsx` |
| Blocked people list with Unblock | Profile > RepLab Community, `client/src/components/BlockedPeople.jsx` |
| Review reports | `/admin/community-reports` (each new report also emails `ADMIN_EMAIL`) |
| Server | `server/communityModeration.js`, routes in `server/routes/community.js`, feed rules in `communityAllowedSql` (`server/db.js`) |
| Tables | `community_blocks`, `community_reports`, `community_removed_items`, `users.community_suspended_at` |

Rules:
- A reported item disappears for the reporter right away; everyone else sees it until it's reviewed.
- A block works both ways: neither sees the other in the feed, applause between them is removed, and
  neither can find or share workouts with the other. The blocked person isn't told.
- Admin buttons: Remove activity, Remove person from Community, Leave it up, and Undo.

## Before opening the Community to everyone

- [ ] A filter for offensive usernames and custom exercise names (App Store guideline 1.2 asks for one)
- [ ] Terms of Service: no tolerance for objectionable content or abusive users (Will to approve the wording)
- [ ] Apple age rating: redo the Social Media and User-Generated Content answers; check Google Play's
- [ ] Put the Community entries back in `client/src/data/helpFaq.js`, with Report and Block, and update the
      help rule in `CLAUDE.md` and the ban in `helpSearch.test.js`
- [ ] Remove the `FF_COMMUNITY` gate, and update `workout-library.spec.js`, which checks it's hidden
