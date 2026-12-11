# Phase 13 - VERIFICATION

| Plan check | How verified | Result |
|---|---|---|
| Log today | phase1 + phase4 SQL (`first note completes the day`) | pass |
| Log a second time | phase1 `a day can hold several entries`, phase4 `second note does not change the count` | pass |
| Edit | phase1 `author can edit before close`; locked after close | pass |
| Delete back to open | phase1 `deleting the last entry returns the day to open` | pass |
| Log for a closed day blocked by DB | phase1 + phase4 `cannot choose a day after it closes` | pass |
| Grace attribution to yesterday | phase1 + phase4 `without a choice the note goes to yesterday` | pass |
| Switch to today during grace | phase4 `explicit day choice files under today during grace` | pass |
| Milestone at 3 days | phase4: log returns it; only owner can mark it seen; not returned again | pass |
| Card reads under RLS | phase4: two open days in grace, own entries, teammate sees 1 of 2 | pass |

- SQL suite (PG17 local, migrations applied twice): 167 checks pass (phase1 113, phase2 33, phase4 21).
- `npx tsc -b` clean; `npm run build` passes; eslint: no new errors.
- Playwright mobile-layout (dashboard + streaks pages): 20/20; screenshots of the card and the dialog at 390x844 reviewed.

## Needs Ayaz (production data)
- Log on "Daily DriveCommand work", add a second note, edit one, delete both (day returns to Due).
