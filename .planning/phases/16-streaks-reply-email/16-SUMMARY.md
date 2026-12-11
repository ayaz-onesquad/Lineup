# Phase 16 (plan phase 7): Reply by email - SUMMARY

Replying to a reminder or last-call email logs the reply as an entry on that email's day, and the member gets
"Logged for Mon Dec 8. Your streak: 13 days." or the reason it was not logged.

## Built
- `supabase/migrations/081_streaks_inbound_email.sql` (applied to production 2026-12-10)
  - Extends `streak_inbound_emails` from 076 (was empty): message_id, to_address, subject, outbox_id, streak_id,
    user_id, reason_code, content_length, processed_at, reply_sent_at, reply_error. Status adds `ignored`.
    Unique `provider_message_id` (the Resend email_id) is the webhook dedupe key. RLS widened from SysAdmin-only
    to also the tenant's admins; unattributed rows stay SysAdmin-only.
  - `streak_inbound_receive(...)` (service_role): token hash -> sent reminder/last_call; sender must equal the
    member's auth email; inserts the entry with source 'email' so the 077 entry trigger enforces the window,
    membership, streak status and minimum length; maps failures to codes (sender_mismatch, window_closed,
    too_short, empty, not_member, streak_inactive, not_allowed, duplicate, auto_reply, no_token, unknown_token).
    Says whether to answer: never for no/unknown token (no spam reflection); a rejection once per reminder+code.
  - `streak_inbound_mark_replied(id, ok, error)` (service_role).
- `supabase/functions/streak-email-inbound/` (deployed, --no-verify-jwt)
  - `inbound.ts`: Svix signature verification (5 min tolerance, multi-signature), address/token parsing,
    quoted-text and signature stripping (Gmail, wrapped Gmail, Outlook, "Sent from", `-- `, FR/ES/DE/NL/IT/PT),
    HTML-to-text fallback, escaped entry HTML (max 20,000 chars), auto-reply detection, answer emails.
  - `index.ts`: verify -> token -> fetch body (GET /emails/receiving/:id) -> RPC -> answer threaded with
    In-Reply-To/References and `Auto-Submitted: auto-replied`; logged in notification_send_log with body.
    503 until RESEND_WEBHOOK_SECRET, RESEND_API_KEY and STREAK_REPLY_ADDRESS are set; 502/500 on transient
    failures before anything is committed (Resend retries; dedupe makes it safe).
- `streak-email-dispatch/email.ts`: layout extracted to `emailLayout()` and reused (redeployed, same output).

## Decisions
- Provider facts from Resend docs via web search (WebFetch is blocked by the context-mode hook): webhook is
  metadata only; body via the received-email API; Svix signing. Signature code checked against the Svix
  reference vector. Header and `received_for` shapes are handled defensively (string, list or objects).
- Automatic replies (Auto-Submitted, Precedence, X-Autoreply, out-of-office subjects, mailer-daemon) are
  recorded as ignored and never logged or answered.
- Bodies are not stored in the inbound log; the entry holds the member's text.
- tenant_id on streak_inbound_emails stays nullable (as in 076): an email with no valid token has no tenant.
  This is the one deliberate exception to "every table has tenant_id NOT NULL".

## Not yet done
- Live end-to-end test: needs the Resend receiving domain, webhook, RESEND_WEBHOOK_SECRET and
  STREAK_REPLY_ADDRESS. Until then the function answers 503 and reminders carry no reply token.
