-- ============================================================================
-- Streaks Phase 7 tests: reply by email (streak_inbound_receive).
-- A reply from the member's own address logs on the reminder's day and
-- completes it; a second reply adds to the same day; a retried webhook is a
-- no-op; other senders, closed days, unknown or missing tokens, too-short and
-- empty replies are refused with the right code, and a rejection is answered
-- only once. Privileges and RLS last.
-- One transaction, rolled back. January 2027: Chicago is UTC-6, Tokyo UTC+9.
-- Default reminder 20:00 local, 6h grace.
-- ============================================================================
\set ON_ERROR_STOP 1
SET client_min_messages = notice;

BEGIN;
SET LOCAL TIME ZONE 'UTC';

CREATE SCHEMA streak_test;
GRANT USAGE ON SCHEMA streak_test TO authenticated;
CREATE TABLE streak_test.ids (k TEXT PRIMARY KEY, v UUID NOT NULL);
GRANT SELECT ON streak_test.ids TO authenticated;
CREATE FUNCTION streak_test.id(p_k TEXT) RETURNS UUID LANGUAGE sql STABLE AS $$ SELECT v FROM streak_test.ids WHERE k = p_k $$;
CREATE FUNCTION streak_test.ok(p_cond BOOLEAN, p_name TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL - %', p_name; END IF; RAISE NOTICE 'ok - %', p_name; END $$;
CREATE FUNCTION streak_test.eq(p_got ANYELEMENT, p_want ANYELEMENT, p_name TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN RAISE EXCEPTION 'FAIL - % (got %, want %)', p_name, p_got, p_want; END IF;
  RAISE NOTICE 'ok - %', p_name;
END $$;
CREATE FUNCTION streak_test.throws(p_sql TEXT, p_pattern TEXT, p_name TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ~* p_pattern THEN RAISE NOTICE 'ok - %', p_name; RETURN; END IF;
    RAISE EXCEPTION 'FAIL - % (wrong error: %)', p_name, SQLERRM;
  END;
  RAISE EXCEPTION 'FAIL - % (no error)', p_name;
END $$;
CREATE FUNCTION streak_test.at(p_ts TIMESTAMPTZ) RETURNS VOID LANGUAGE sql AS $$ SELECT set_config('streaks.now', p_ts::text, true); $$;
CREATE FUNCTION streak_test.claims(p_user UUID) RETURNS VOID LANGUAGE sql AS
$$ SELECT set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true); $$;
CREATE FUNCTION streak_test.as_user(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN PERFORM streak_test.claims(p_user); PERFORM set_config('role', 'authenticated', true); END $$;
CREATE FUNCTION streak_test.as_owner() RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN PERFORM set_config('role', 'none', true); PERFORM set_config('request.jwt.claims', '', true); END $$;
CREATE FUNCTION streak_test.hash(p_token TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS
$$ SELECT encode(sha256(convert_to(p_token, 'UTF8')), 'hex') $$;
-- Run the lifecycle at an instant, then "send" everything queued: claim it and
-- record it as sent with the reply token hash 'tok-<user key>'.
CREATE FUNCTION streak_test.send_due(p_ts TIMESTAMPTZ) RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE r JSONB; item JSONB; n INTEGER := 0; k TEXT;
BEGIN
  PERFORM streak_test.at(p_ts);
  r := public.streak_run_lifecycle(p_ts);
  IF r ->> 'status' <> 'succeeded' THEN RAISE EXCEPTION 'lifecycle run %: %', r ->> 'status', r ->> 'error'; END IF;
  FOR item IN SELECT * FROM jsonb_array_elements(public.streak_email_claim(50, p_ts)) LOOP
    SELECT i.k INTO k FROM streak_test.ids i
    WHERE i.v = (SELECT user_id FROM streak_email_outbox WHERE id = (item ->> 'id')::uuid);
    PERFORM public.streak_email_complete((item ->> 'id')::uuid, 'sent', NULL, 'resend-' || n, 'subject',
                                         streak_test.hash('tok-' || k), NULL);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
-- One inbound email at an instant.
CREATE FUNCTION streak_test.reply(p_id TEXT, p_from TEXT, p_token TEXT, p_content TEXT, p_ts TIMESTAMPTZ)
RETURNS JSONB LANGUAGE plpgsql AS $$
BEGIN
  PERFORM streak_test.at(p_ts);
  RETURN public.streak_inbound_receive(
    p_id, '<' || p_id || '@mail.test>', p_from, 'reply+x@in.example.com', 'Re: Day 1',
    CASE WHEN p_token IS NULL THEN NULL ELSE streak_test.hash(p_token) END, p_content, p_ts);
END $$;
CREATE FUNCTION streak_test.day_of(p_user UUID, p_date DATE) RETURNS streak_days LANGUAGE sql STABLE AS
$$ SELECT * FROM streak_days WHERE streak_id = streak_test.id('s') AND user_id = p_user AND period_date = p_date $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA streak_test TO authenticated;

-- Fixtures ----------------------------------------------------------------------
INSERT INTO vault.decrypted_secrets VALUES
  ('lineup_supabase_url', 'https://example.supabase.co'),
  ('lineup_notification_webhook_secret', 'test-secret')
ON CONFLICT (name) DO UPDATE SET decrypted_secret = EXCLUDED.decrypted_secret;

INSERT INTO streak_test.ids VALUES
  ('t1',    '70000000-0000-0000-0000-000000000007'),
  ('admin', '00000000-0000-0000-0000-0000000007a1'),
  ('m',     '00000000-0000-0000-0000-0000000007b1'),   -- Chicago
  ('m2',    '00000000-0000-0000-0000-0000000007b2');   -- Tokyo
INSERT INTO tenants (id, name, slug) VALUES
  (streak_test.id('t1'), 'Inbound Test Tenant', 'streak-inbound-' || substr(md5(random()::text), 1, 8));
INSERT INTO auth.users (id, email) SELECT v, k || '@inbound.test' FROM streak_test.ids WHERE k <> 't1';
INSERT INTO tenant_users (tenant_id, user_id, role)
SELECT streak_test.id('t1'), v, CASE WHEN k = 'admin' THEN 'org_admin' ELSE 'org_user' END
FROM streak_test.ids WHERE k <> 't1';
INSERT INTO user_profiles (user_id, full_name, first_name, timezone)
SELECT v, upper(k) || ' Tester', upper(k), CASE WHEN k = 'm2' THEN 'Asia/Tokyo' ELSE 'America/Chicago' END
FROM streak_test.ids WHERE k <> 't1';

DO $$
BEGIN
  PERFORM streak_test.at('2027-01-04 07:00+00');
  PERFORM streak_test.claims(streak_test.id('admin'));
  INSERT INTO streak_test.ids VALUES ('s', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Daily DriveCommand work',
    p_member_user_ids => ARRAY[streak_test.id('m'), streak_test.id('m2')]));
  PERFORM set_config('request.jwt.claims', '', true);
  -- Tokyo's Mon Jan 4 reminder (20:00 there = 11:00 UTC).
  PERFORM streak_test.eq(streak_test.send_due('2027-01-04 11:00+00'), 1, 'Tokyo reminder sent with a token');
  -- Chicago's Mon Jan 4 reminder (20:00 there = 02:00 UTC Tue).
  PERFORM streak_test.eq(streak_test.send_due('2027-01-05 02:00+00'), 1, 'Chicago reminder sent with a token');
END $$;

-- 1. A reply from the member logs on the reminder's day and completes it ----------
DO $$
DECLARE r JSONB; d streak_days;
BEGIN
  r := streak_test.reply('em-1', 'M@Inbound.Test', 'tok-m', '<p>Shipped the DriveCommand export.</p>', '2027-01-05 03:00+00');
  PERFORM streak_test.eq(r ->> 'status', 'accepted', 'reply from the member (any letter case) is logged');
  PERFORM streak_test.eq(r ->> 'period_label', 'Mon Jan 4', 'on the reminder''s day, in the member''s timezone');
  PERFORM streak_test.eq((r ->> 'current_count')::int, 1, 'the count is returned for the confirmation');
  PERFORM streak_test.eq(r ->> 'reply_to', 'm@inbound.test', 'confirmation goes to the member''s address');
  PERFORM streak_test.eq(r ->> 'first_name', 'M', 'with their first name');
  PERFORM streak_test.eq((r ->> 'reply')::boolean, true, 'a confirmation is wanted');
  d := streak_test.day_of(streak_test.id('m'), '2027-01-04');
  PERFORM streak_test.eq(d.status::text, 'completed', 'the day is completed');
  PERFORM streak_test.eq(d.completed_via::text, 'email', 'completed via email');
  PERFORM streak_test.eq((SELECT source::text FROM streak_entries WHERE id = (SELECT streak_entry_id FROM streak_inbound_emails WHERE provider_message_id = 'em-1')),
                         'email', 'the entry is marked as from email');
  PERFORM streak_test.eq((SELECT tenant_id FROM streak_inbound_emails WHERE provider_message_id = 'em-1'),
                         streak_test.id('t1'), 'the inbound row is tied to the tenant');
  PERFORM streak_test.ok((SELECT content_length FROM streak_inbound_emails WHERE provider_message_id = 'em-1') > 0,
                         'its length is recorded (not the text)');
END $$;

-- 2. A retried webhook does nothing new ----------------------------------------------
DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.reply('em-1', 'm@inbound.test', 'tok-m', '<p>Shipped the DriveCommand export.</p>', '2027-01-05 03:01+00');
  PERFORM streak_test.eq((r ->> 'duplicate')::boolean, true, 'same provider id is reported as a duplicate');
  PERFORM streak_test.eq((r ->> 'reply')::boolean, false, 'and is not answered again');
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_entries WHERE streak_day_id = (streak_test.day_of(streak_test.id('m'), '2027-01-04')).id),
                         1, 'still one entry');
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_inbound_emails WHERE provider_message_id = 'em-1'), 1, 'and one inbound row');
END $$;

-- 3. A second reply adds to the same day -----------------------------------------------
DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.reply('em-2', 'm@inbound.test', 'tok-m', '<p>Also fixed the CSV bug.</p>', '2027-01-05 04:00+00');
  PERFORM streak_test.eq(r ->> 'status', 'accepted', 'a second reply is logged');
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_entries WHERE streak_day_id = (streak_test.day_of(streak_test.id('m'), '2027-01-04')).id),
                         2, 'two entries on the same day');
  PERFORM streak_test.eq((r ->> 'current_count')::int, 1, 'the count does not double');
END $$;

-- 4. Another address is refused, and answered only once --------------------------
DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.reply('em-3', 'someone@else.test', 'tok-m', '<p>Hello there, logging this.</p>', '2027-01-05 04:10+00');
  PERFORM streak_test.eq(r ->> 'status', 'rejected', 'a different sender is rejected');
  PERFORM streak_test.eq(r ->> 'code', 'sender_mismatch', 'as sender_mismatch');
  PERFORM streak_test.eq((r ->> 'reply')::boolean, true, 'the first rejection is answered');
  PERFORM streak_test.eq(r ->> 'reply_to', 'someone@else.test', 'to the sender');
  PERFORM public.streak_inbound_mark_replied((r ->> 'id')::uuid, true, NULL);
  r := streak_test.reply('em-4', 'someone@else.test', 'tok-m', '<p>Hello again, logging this.</p>', '2027-01-05 04:20+00');
  PERFORM streak_test.eq(r ->> 'code', 'sender_mismatch', 'a second attempt is rejected too');
  PERFORM streak_test.eq((r ->> 'reply')::boolean, false, 'but not answered again');
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_entries WHERE streak_day_id = (streak_test.day_of(streak_test.id('m'), '2027-01-04')).id),
                         2, 'no entry was added');
END $$;

-- 5. A reply after the day closed -----------------------------------------------------
DO $$
DECLARE r JSONB;
BEGIN
  -- Tokyo's Mon Jan 4 closes at 21:00 UTC Jan 4 (midnight Tokyo + 6h grace).
  r := streak_test.reply('em-5', 'm2@inbound.test', 'tok-m2', '<p>Late note for Monday.</p>', '2027-01-05 03:00+00');
  PERFORM streak_test.eq(r ->> 'code', 'window_closed', 'a reply after close is rejected as window_closed');
  PERFORM streak_test.ok(r ->> 'reason' ILIKE '%closed%', 'with an explanation');
  PERFORM streak_test.eq((r ->> 'reply')::boolean, true, 'which is sent back');
  PERFORM streak_test.eq(r ->> 'period_label', 'Mon Jan 4', 'naming the day');
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_entries WHERE user_id = streak_test.id('m2')), 0, 'nothing logged');
END $$;

-- 6. Unknown and missing tokens are ignored without a reply ------------------------
DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.reply('em-6', 'm@inbound.test', 'not-a-real-token', '<p>Hello</p>', '2027-01-05 04:30+00');
  PERFORM streak_test.eq(r ->> 'code', 'unknown_token', 'unknown token');
  PERFORM streak_test.eq(r ->> 'status', 'ignored', 'is ignored');
  PERFORM streak_test.eq((r ->> 'reply')::boolean, false, 'and never answered (no spam reflection)');
  PERFORM streak_test.ok((SELECT tenant_id IS NULL FROM streak_inbound_emails WHERE provider_message_id = 'em-6'), 'and not tied to a tenant');
  r := streak_test.reply('em-7', 'm@inbound.test', NULL, '<p>Hello</p>', '2027-01-05 04:31+00');
  PERFORM streak_test.eq(r ->> 'code', 'no_token', 'no token');
  PERFORM streak_test.eq((r ->> 'reply')::boolean, false, 'is not answered either');
  r := public.streak_inbound_receive('em-10', NULL, 'm@inbound.test', NULL, 'Out of office',
                                     streak_test.hash('tok-m'), '<p>I am away until Monday.</p>', '2027-01-05 04:32+00', 'auto_reply');
  PERFORM streak_test.eq(r ->> 'code', 'auto_reply', 'an automatic reply is recognised');
  PERFORM streak_test.eq(r ->> 'status', 'ignored', 'is not logged');
  PERFORM streak_test.eq((r ->> 'reply')::boolean, false, 'and is not answered');
  PERFORM streak_test.eq((SELECT tenant_id FROM streak_inbound_emails WHERE provider_message_id = 'em-10'),
                         streak_test.id('t1'), 'but is kept on the tenant''s log');
  -- A test reminder (no token) can never be used: tokens only exist on reminders / last calls.
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_email_outbox WHERE reply_token_hash IS NOT NULL AND kind NOT IN ('reminder', 'last_call')),
                         0, 'only reminders and last calls carry tokens');
END $$;

-- 7. Too short and empty replies -------------------------------------------------------
DO $$
DECLARE r JSONB;
BEGIN
  UPDATE streaks SET min_entry_chars = 40 WHERE id = streak_test.id('s');
  r := streak_test.reply('em-8', 'm@inbound.test', 'tok-m', '<p>Short one.</p>', '2027-01-05 05:00+00');
  PERFORM streak_test.eq(r ->> 'code', 'too_short', 'below the minimum length is too_short');
  PERFORM streak_test.ok(r ->> 'reason' ILIKE '%40 characters%', 'and says how long it must be');
  UPDATE streaks SET min_entry_chars = 0 WHERE id = streak_test.id('s');
  r := streak_test.reply('em-9', 'm@inbound.test', 'tok-m', '', '2027-01-05 05:01+00');
  PERFORM streak_test.eq(r ->> 'code', 'empty', 'an empty reply is rejected as empty');
END $$;

-- 8. Recording the reply ---------------------------------------------------------------
DO $$
DECLARE v UUID := (SELECT id FROM streak_inbound_emails WHERE provider_message_id = 'em-2');
BEGIN
  PERFORM public.streak_inbound_mark_replied(v, false, 'Resend 500');
  PERFORM streak_test.eq((SELECT reply_error FROM streak_inbound_emails WHERE id = v), 'Resend 500', 'a failed reply is recorded');
  PERFORM public.streak_inbound_mark_replied(v, true, NULL);
  PERFORM streak_test.ok((SELECT reply_sent_at IS NOT NULL AND reply_error IS NULL FROM streak_inbound_emails WHERE id = v),
                         'a sent reply clears the error');
END $$;

-- 9. Privileges and RLS -------------------------------------------------------------------
DO $$
BEGIN
  PERFORM streak_test.as_user(streak_test.id('m'));
  PERFORM streak_test.throws(
    $q$ SELECT public.streak_inbound_receive('x', NULL, 'm@inbound.test', NULL, NULL, NULL, '<p>x</p>', NULL, NULL) $q$,
    'permission denied', 'members cannot call streak_inbound_receive');
  PERFORM streak_test.throws(
    $q$ SELECT public.streak_inbound_mark_replied(gen_random_uuid(), true, NULL) $q$,
    'permission denied', 'members cannot call streak_inbound_mark_replied');
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_inbound_emails), 0, 'members see no inbound rows');
  PERFORM streak_test.throws($q$ INSERT INTO streak_inbound_emails (provider_message_id, status) VALUES ('y', 'error') $q$,
    'permission denied', 'members cannot write inbound rows');
  PERFORM streak_test.as_user(streak_test.id('admin'));
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_inbound_emails), 8, 'the tenant admin sees the tenant''s rows (not the unattributed ones)');
  PERFORM streak_test.as_owner();
END $$;

ROLLBACK;
