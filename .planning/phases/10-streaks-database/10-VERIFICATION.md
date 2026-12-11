# Phase 10 - VERIFICATION

Command: `./scripts/test-streaks-sql.sh` (local PostgreSQL 15.x, Supabase stub with default privileges)
Result: 113/113 `ok`, "ALL STREAKS PHASE 1 TESTS PASSED". Each migration also re-applied cleanly (idempotent).
`npx tsc -b`: clean.

| Spec check | Covered by |
|---|---|
| Day boundaries America/Chicago | opens/due/closes on 2026-03-07 (CST) |
| DST change date | 2026-03-08 = 23h, 2026-11-01 = 25h |
| Attribution during grace | 02:00 CST note -> yesterday; next note -> today |
| Count reset on miss, best holds | U1 (best 2), A1 (best 7 after miss) |
| Team threshold 100% and 50% | S2: 0/best 1 at 100%, 2 after switching to 50% |
| Milestones 3 and 7 | awarded once each, permanent after a miss, teammate notified |
| Restore | admin only, reason required, recalculates, can earn a milestone |
| Entry rules | edit/delete before close, locked after, whitespace + min length, author-only |
| RLS org_admin | sees all tenant streaks and all entries |
| RLS org_user member | own streaks only; visibility members/admins; cannot write counts/status |
| RLS org_user non-member | sees nothing |
| RLS client_user | sees nothing, cannot create, cannot be added |
| Cross-tenant | other tenant's admin sees nothing, cannot log or manage |
| RLS alone (trigger disabled) | blocks insert into another's day and into a closed day |
| Job idempotency | fingerprint unchanged after a second run |
| Pause / resume / remove | no new days while paused; no back-fill; removed member read-only |
| Privileges | internal functions not executable by anon/authenticated; tables hidden from anon |

Production (2026-12-10): applied in one transaction; read-only post-check confirmed 8 tables with RLS, 12 policies, 36 functions, no internal function executable by anon/authenticated, 5 profiles backfilled with a timezone. The test file was NOT run on production (it inserts fixture users/tenants).
