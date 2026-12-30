# RepLab Community: Report and Block

Built 2026-12-29 and opened to everyone the same day (website; phones get it with the next app builds).

| What | Where |
|---|---|
| Report / Block menu ("…" on other people's activity) | `client/src/components/CommunityItemMenu.jsx` |
| Blocked people list with Unblock | Profile > RepLab Community, `client/src/components/BlockedPeople.jsx` |
| Review reports | `/admin/community-reports` (each new report also emails `ADMIN_EMAIL`) |
| Offensive-word filter | `server/contentFilter.js`: usernames chosen at signup are refused, posts with an offensive exercise or program name are shown only to their owner, and an offensive username shows as "Lifter #123" |
| Server | `server/communityModeration.js`, routes in `server/routes/community.js`, feed rules in `communityAllowedSql` (`server/db.js`) |
| Tables | `community_blocks`, `community_reports`, `community_removed_items`, `users.community_suspended_at` |

Rules:
- A reported item disappears for the reporter right away; everyone else sees it until it's reviewed.
- A block works both ways: neither sees the other in the feed, applause between them is removed, and
  neither can find or share workouts with the other. The blocked person isn't told.
- Admin buttons: Remove activity, Remove person from Community, Leave it up, and Undo.

## Opening checklist

- [x] A filter for offensive usernames and custom exercise names (App Store guideline 1.2 asks for one)
- [x] Terms of Service: no tolerance for objectionable content or abusive users (Will approved the wording 2026-12-29)
- [ ] Apple age rating: redo the Social Media and User-Generated Content answers; check Google Play's
- [x] Put the Community entries back in `client/src/data/helpFaq.js`, with Report and Block, and update the
      help rule in `CLAUDE.md` and the ban in `helpSearch.test.js`
- [x] Remove the `FF_COMMUNITY` gate, and update `workout-library.spec.js`, which checked it was hidden
