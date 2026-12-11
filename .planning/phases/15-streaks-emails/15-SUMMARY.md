# Phase 15 (plan Phase 6) - Reminder and notification emails: SUMMARY

Status: complete (migration 079 applied to production, edge function deployed, secrets set). 2026-12-10.

## Built
- Migration `079_streaks_emails.sql`:
  - `streak_email_outbox`: one row per email (reminder, last_call, nudge, milestone, team_milestone, test),
    unique `dedupe_key`, status pending/sending/sent/skipped/failed, attempts, reason, `reply_token_hash`.
    RLS: read-only for tenant admins / SysAdmin; no client writes.
  - `streak_queue_reminders(now)` (replaces the Phase 2 stub, called by the 5-minute job): reminders from the
    member's local reminder time until due_at; last calls from due_at until closes_at (if the streak has them on).
    Needs: streak active, member active with reminders on, day open, and the member joined before that time.
  - Triggers: nudge -> nudge email; member milestone -> that member; team milestone -> every active member.
  - `streak_send_test_reminder(streak)`: managers email themselves; one a minute; no reply token.
  - `streak_email_claim` / `streak_email_complete` (service_role only): claim re-checks each row (logged meanwhile,
    reminders turned off, paused, closed -> skipped with a reason); `sending` rows older than 15 min are failed,
    never re-sent; transient failures retry up to 3 attempts; on send, stamps reminder_sent_at / last_call_sent_at.
  - `streak_email_kick()`: one pg_net call per transaction to the sender, using Vault secrets.
- Edge function `streak-email-dispatch` (deployed `--no-verify-jwt`; authenticates with x-webhook-secret or the
  service key): claims batches, builds the email, sends via Resend (sender from notification_email_config), records
  the result, writes notification_send_log (`streak.<kind>`). Network errors are never retried (avoid duplicates);
  429/5xx retry after 2 minutes.
- `email.ts` (pure, unit-tested): subjects ("Day 13 of X - log today", "6 hours left to save your 12-day streak"),
  HTML in the existing template look + plain text, team status, deep link `/streaks/:id?log=1&day=:day`,
  reply token (160-bit hex, SHA-256 stored), `reply+<token>@<domain>` from `STREAK_REPLY_ADDRESS`.
- Streak page Settings card: "Send me a test reminder" (managers, not archived).

## Production configuration done
- Vault: `lineup_supabase_url`, `lineup_notification_webhook_secret`; function secret `WEBHOOK_SECRET` (same value).
  These also activate migration 072's new-lead emails.
- `STREAK_REPLY_ADDRESS` intentionally NOT set until Phase 7 handles replies.

## Decisions
- Reply token hash lives on the outbox row (a day can have two tokens: reminder + last call);
  `streak_days.reply_token_hash` stays unused.
- reminders_enabled off stops reminder, last-call and nudge emails; milestone emails still go out.
- No last call with a 0-hour grace (the day is already closed at due_at).
- Test reminders carry no reply token, so replying can never log a real entry.

## Found, left alone (needs Ayaz)
- A Vault secret is NAMED with the service-role key (name/value swapped; intended `supabase_service_role_key`),
  so scheduled lead automations get no key. Not repaired: fixing it could start dormant Apify automations.
- `notify_discussion_post`, `notify_task_assigned`, `notify_user_welcome` embed the service-role key in their source.

## Feedback round 1 (2026-12-10)

Ayaz: member details were not visible, the Milestones column gave no hint of how milestones work, and the
email send log could not be opened to read an email.

- Members grid: a click on a member opens `StreakMemberSheet` (counts, today, reminder, timezone, joined,
  30-day logged/restored/missed, milestone ladder with progress to the next one, last 14 days that open the
  day Quick-View). The Milestones column now reads "First at 3 days (1/3)" until one is earned.
- `src/lib/streaks.ts`: `streakMilestoneLadder`, `nextStreakMilestone`, `STREAK_MILESTONE_HELP` mirror
  `streak_milestone_values()` (077).
- Migration 080 (applied): `notification_send_log.from_address`, `body_html`, `body_text`. Nullable; rows
  logged before it have no content. Reply-To is deliberately not stored (it carries the reply token).
- `streak-email-dispatch` (redeployed) stores the content. `send-notification` and `send-waitlist-welcome`
  store it in source but were NOT deployed: the live send-notification predates the October auth hardening
  in the repo, so deploying it belongs with the service-role key follow-up. send-waitlist-welcome is not
  deployed at all.
- SysAdmin > Notifications: any row opens `EmailLogDetailSheet` (headers, status, error, the HTML in a
  sandboxed iframe, plain text tab). Bodies load on open; the list query no longer selects `*`.
- Checked: production had no milestones yet because every member was on day 1 (first milestone is 3).

## Feedback round 2 (2026-12-10)

Ayaz: needs a report of every entry ("node") each member completed, in order, with date ranges.

- The Entries card in `StreakReviewSection` is now an "Entries report" DataGrid: Day (primary), Member,
  Day # (days since that membership joined + 1), Entry (plain text), ID (display_id), Logged at, Source,
  Edited. Every column sorts; default is Day ascending. Excel export via DataGrid `exportOptions`.
- Filters: member (kept in the URL as `?entriesMember=`), From/To, presets 7/30/90 days and All time
  (the default). Row click opens the day in the Quick-View panel for the full entry.
- `getTimeline` returns the day's `member_id` and loads up to `STREAK_TIMELINE_LIMIT` (1000, was 200).
- Member panel: "See all their entries" filters the report to that member and scrolls to it.
- No database change.
