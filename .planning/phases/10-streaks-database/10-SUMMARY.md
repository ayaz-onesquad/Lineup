# Phase 10 (Streaks plan Phase 1): Database foundation - SUMMARY

Date: 2026-12-10 · Branch: `feat/streaks` · Status: built, verified locally (PG15 + PG17), applied to production 2026-12-10

## Delivered
| File | What |
|---|---|
| `supabase/migrations/075_user_timezone_and_in_app_notifications.sql` | `user_profiles.timezone` (validated IANA name, backfilled from auth metadata, NULL = UTC), `user_timezone()`, generic `user_notifications` table + `create_user_notification()` + `mark_all_notifications_read()` |
| `supabase/migrations/076_streaks_schema.sql` | 7 tables (streaks, streak_members, streak_days, streak_entries, streak_milestones, streak_nudges, streak_inbound_emails), `streak_now()`, permission helpers, RLS, column-level grants, indexes |
| `supabase/migrations/077_streaks_functions.sql` | Day lifecycle, attribution, counts, milestones, entry triggers, app RPCs |
| `supabase/tests/streaks/phase1_foundation.test.sql` | 113 assertions in one rolled-back transaction |
| `supabase/tests/streaks/local_supabase_stub.sql` + `scripts/test-streaks-sql.sh` | Local PG15 harness incl. Supabase default privileges |
| `src/types/database.ts` | Streak*, UserNotification, CreateStreakInput, StreakLogEntryResult types; `UserProfile.timezone` |

## Functions
Internal (service_role only): `streak_ensure_day`, `streak_ensure_member_days` (catch-up), `streak_ensure_all_days`,
`streak_resolve_entry_day`, `streak_close_overdue_days`, `streak_recalc_member`, `streak_recalc_team`,
`streak_recalc_streak` (full), `streak_award_milestones`.

App RPCs (authenticated, self-checking): `streak_create`, `streak_add_members`, `streak_remove_member`,
`streak_set_status`, `streak_log_entry`, `streak_update_entry`, `streak_delete_entry`, `streak_restore_day`,
`streak_send_nudge`, `streak_mark_milestones_celebrated`.

## Key decisions
- Day boundaries: `local_date::timestamp AT TIME ZONE tz`; each day row stores its zone and boundaries.
- Counts walk the member's own day rows; dates with no row (paused) are skipped, `open` never breaks.
- Pause/archive/remove soft-delete open, empty days; resume never back-fills paused dates (`resumed_at`).
- Writes: settings via column grants; everything else via SECURITY DEFINER RPCs; entries also have an
  INSERT policy (own, open day, active streak) and a BEFORE trigger enforcing the window/content for all paths.
- Clock override `streaks.now` honoured only when `session_user <> 'authenticator'` (never via API).
- display_id: per-tenant trigger on `streaks`; identity column on high-volume child tables.
- Visibility: non-member org_users cannot see a streak at all; admins see all in tenant.
- Milestones after 365 are 400, 500, ... ; nudge limit is per sender/recipient/day across streaks (spec literal).
- Grace or timezone changes apply to new days only; existing rows keep stored boundaries.
