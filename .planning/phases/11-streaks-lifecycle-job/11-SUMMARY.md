# Phase 11 (Streaks plan Phase 2): Day lifecycle job - SUMMARY

Date: 2026-12-10 · Branch: `feat/streaks` · Status: built, tested locally (PG17), applied to production

## Delivered
| File | What |
|---|---|
| `supabase/migrations/078_streaks_lifecycle_job.sql` | `streak_job_runs` log table, `streak_run_lifecycle(p_now)`, `streak_queue_reminders(p_now)` stub (Phase 6 hook), pg_cron job `streaks-lifecycle` every 5 minutes |
| `supabase/tests/streaks/phase2_lifecycle_job.test.sql` | 33 checks |
| `scripts/test-streaks-sql.sh` | now defaults to PostgreSQL 17 (production version), includes 078 |

## How the job works
1. Advisory lock: one run at a time (a concurrent run records `skipped`).
2. Every active member of every active streak: `streak_ensure_member_days` (today + catch-up of skipped dates). Each member in its own sub-transaction; failures counted, run becomes `partial`.
3. `streak_close_overdue_days`: open days past `closes_at` with no entry -> missed; recalc member + team counts; award milestones.
4. `streak_queue_reminders` (returns 0 until Phase 6).
5. Writes the run row (counts, duration, first error, up to 20 member errors). `partial`/`failed` also go to `log_app_error` (SysAdmin error log). Run history older than 30 days is pruned.

## Production
- 075-078 applied via `supabase db query --remote -f` in single transactions (NOT `db push`: remote migration history stops at 053 because 054-074 were applied in the SQL Editor; `db push` would re-run them).
- cron job `streaks-lifecycle` `*/5 * * * *` active; manual run succeeded.
