# Phase 11 - VERIFICATION

Command: `./scripts/test-streaks-sql.sh` (PostgreSQL 17, matches production 17.6)
Result: Phase 1 113/113, Phase 2 33/33. All four migrations re-apply cleanly.

| Spec check | Result |
|---|---|
| One member, 3 days: complete, miss, complete | Jun 1 completed, Jun 2 missed, Jun 3 completed; count 1 -> 0 -> 1, best 1 |
| Grace edge | open at 10:59Z, missed at 11:00Z (closes_at) |
| Idempotent | second run at the same time: 0 created/closed, fingerprint unchanged |
| Catch-up after downtime | 36h gap: Jun 4 + Jun 5 created, Jun 4 closed missed in one run |
| Catch-up after a skipped hour | 10:55Z then 12:05Z: overdue day closed |
| Error isolation | broken timezone on one member -> run `partial`, others still get days, error logged |
| Failure | failing step -> run `failed`, work rolled back, run row + error kept |
| Log access | sys_admin reads `streak_job_runs`; org_admin cannot; app users cannot run the job |
| Pruning | rows older than 30 days removed |

Production checks: migrations applied in a transaction; tables have RLS; internal functions not
executable by anon/authenticated; `cron.job` shows `streaks-lifecycle */5 * * * *` active;
manual `SELECT streak_run_lifecycle()` -> succeeded.
