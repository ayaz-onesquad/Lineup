# Phase 16 - VERIFICATION

| Plan check | How verified | Result |
|---|---|---|
| Reply from the member's address creates an entry on the right day and completes it | phase7_inbound.test.sql 1 | pass |
| A second reply is added to the same day | phase7 3 | pass |
| A reply after close is rejected with an explanation | phase7 5 + inbound_test "answers" | pass |
| A reply from a different address is rejected | phase7 4 (answered once only) | pass |
| A duplicated webhook delivery creates only one entry | phase7 2 (same email_id) | pass |
| Quoted text and signatures are stripped, HTML is sanitized | inbound_test extractReply / htmlToText / textToEntryHtml | pass |
| The confirmation email arrives | Live 2026-12-11 03:26 UTC: Gmail reply replayed from Resend -> streak_inbound_emails accepted/logged, entry (source email) on day fe327353, confirmation sent (notification_send_log streak.reply_logged) | PASS |
| Webhook signature verified | inbound_test (Svix reference vector, tamper, version, tolerance) | pass |
| Auto-replies never logged | phase7 6 + inbound_test | pass |
| Privileges / RLS | phase7 9 | pass |

Suites: `bash scripts/test-streaks-sql.sh` 318 checks (all phases, migrations applied twice);
`node --test supabase/functions/streak-email-inbound/inbound_test.ts supabase/functions/streak-email-dispatch/email_test.ts` 18/18.
Production: 081 applied (27 columns, 2 functions, authenticated cannot execute, unique index present);
streak-email-inbound returns 503 "Not configured"; streak-email-dispatch returns 200.

## Live test notes (2026-12-11)
- The first delivery failed 5 times with 401 "bad secret": RESEND_WEBHOOK_SECRET held the wrong value. Ayaz re-set it with a guarded command that only accepts values starting with whsec_. The replay then succeeded.
- Reply-To now shows "LineUp Streaks <reply+16-char-code@in.lineupco.io>". Older 40-hex tokens are still accepted.
