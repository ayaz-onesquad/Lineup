# Phase 14 - VERIFICATION

Plan: "with 3 test members and a week of seeded data, check the grid, the filters, visibility in both
modes, the nudge limit, and that a restore recalculates counts."

`supabase/tests/streaks/phase5_review_social.test.sql` (3 members, Jul 1-7, a members streak and an admins streak):

| Check | Result |
|---|---|
| Grid reads all 21 member-days; missed day shown; admins-mode members still see statuses | pass |
| Every member earned the 3-day milestone (member summary) | pass |
| Timeline: all entries (members mode), member filter, date range by period_date | pass |
| Admins mode: member sees only own entries; teammate's day shows no content; admin sees all | pass |
| Nudge limit per sender/recipient/day; cannot nudge someone who logged; second sender allowed | pass |
| Nudge visible to sender only; recipient gets 2 unread notifications linking to the log dialog | pass |
| Mark one read, mark all read; cannot rewrite text; others cannot read them | pass |
| Restore: member count 3 -> 7, team streak 3 -> 7, team 7-day milestone + announcement | pass |
| Members can read the restore reason | pass |

- Full SQL suite on PG17 (migrations applied twice): phase1, phase2, phase4, phase5 all pass.
- `npx tsc -b` clean, `npm run build` passes, no new lint errors.
- Playwright mobile-layout full suite: 294/294 (the bell is on every page).
- Screenshots reviewed: detail page at 1280 and 390, day Quick-View with restore, bell open.

## Needs Ayaz (production)
- Grid/timeline on the real streak after a few days of logs; a nudge between two real users; one restore.
