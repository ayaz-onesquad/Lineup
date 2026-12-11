# Phase 17 - Streaks hardening and acceptance (plan phase 8)

## What changed
- **Migration 082_streaks_hardening.sql** (applied to production 2026-12-11):
  - `streak_email_claim` now joins exactly one membership per outbox row (LATERAL: the
    membership owning the email's day, else the active one). Before, a person removed and
    re-added had two membership rows, so a row came back twice in one claim and could be
    handed to the sender and then marked skipped.
  - Dropped the redundant `idx_streak_inbound_emails_message` (covered by the unique index from 081).
- **Entry size**: the log dialog and the entry editor say "too long" before the database
  limit (100,000 characters of HTML, `STREAK_ENTRY_MAX_HTML` in src/lib/streaks.ts).
  Email replies: `textToEntryHtml` now clips until the escaped HTML fits (escaping can grow
  text up to 6x); before, a 20,000-character reply full of quotes or ampersands failed to save.
  streak-email-inbound redeployed.
- **Soft delete**: every streak read in src/services/api/streaks.ts filters `deleted_at`
  explicitly (RLS already hid those rows; this is defence in depth per CLAUDE.md).
- **New tests**: supabase/tests/streaks/phase8_hardening.test.sql (87 checks) covering a
  timezone change east and west, removal mid-day with a queued reminder, re-adding,
  DST reminders and last calls on both change days, archive and unarchive, a user in two
  tenants, an RLS sweep of all eight streak tables for a client user and another tenant's
  admin, very long and whitespace-only entries, joining before and after the reminder time.
  Unit test for the reply size cap.

## Performance
- Indexes from plan section 4 exist in production: streak_days (member_id, period_date),
  (streak_id, period_date), (status, closes_at).
- Dashboard card: about 6 round trips, batched by streak id (no per-streak queries).
- Review grid: 4 parallel queries plus profiles; entries report one query (limit 1000).
