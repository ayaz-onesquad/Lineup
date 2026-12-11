# Phase 15 - VERIFICATION

## Automated (local, scripts/test-streaks-sql.sh, PG17, migrations 075-079 applied twice)
- phase6_emails.test.sql (plus phases 1, 2, 4, 5 unchanged): all pass, 265 checks total.
  - Tokyo member queued at 20:00 JST (11:00 UTC), Chicago at 20:00 CST (02:00 UTC); never queued twice.
  - Logging before reminder time: no reminder. Logging after queueing: skipped at claim ("Day already completed").
  - Last call only for days not done; member with reminders off gets nothing.
  - Member who joined after reminder time: no reminder that day, still gets the last call.
  - Nudge email linked to the recipient's open day; member and team milestone emails.
  - Test reminder: own address, one per minute, managers only.
  - Retry x3 then failed; stuck `sending` -> failed; settled rows never change; privileges and RLS.
- `node --test supabase/functions/streak-email-dispatch/email_test.ts`: 9/9.
- tsc clean; build passes; mobile-layout streaks 12/12.

## Production
- 079 applied in one transaction; 6 functions, 2 triggers, RLS on, authenticated cannot claim; lifecycle job succeeded.
- Wake-up: `streak_email_kick()` -> streak-email-dispatch answered 200 `{"claimed":0,...}` (secret, Resend key and
  sender all found).
- Not yet observed: a real email arriving. No streaks exist in production yet; Ayaz to create one and use
  "Send me a test reminder", then set a reminder 5 minutes ahead.
