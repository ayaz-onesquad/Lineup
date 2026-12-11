-- ============================================================================
-- Streaks Phase 6 tests: the email queue. Reminders at each member's own local
-- time (Chicago and Tokyo), never twice, cancelled by logging, last call only
-- for days not done, the mid-day join rule, nudge and milestone emails, the
-- admin test reminder, the sender's claim/complete round trip (retry, timeout)
-- and privileges.
-- One transaction, rolled back. January 2027: Chicago is UTC-6, Tokyo UTC+9.
-- Default reminder 20:00 local, 6h grace, last call on.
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
-- One lifecycle run (the 5-minute job) at a given instant; returns emails queued.
CREATE FUNCTION streak_test.run(p_ts TIMESTAMPTZ) RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE r JSONB;
BEGIN
  PERFORM streak_test.at(p_ts);
  r := public.streak_run_lifecycle(p_ts);
  IF r ->> 'status' <> 'succeeded' THEN RAISE EXCEPTION 'lifecycle run %: %', r ->> 'status', r ->> 'error'; END IF;
  RETURN (r ->> 'reminders_queued')::int;
END $$;
CREATE FUNCTION streak_test.log(p_streak TEXT, p_user UUID, p_ts TIMESTAMPTZ) RETURNS JSONB LANGUAGE plpgsql AS $$
BEGIN
  PERFORM streak_test.at(p_ts);
  PERFORM streak_test.claims(p_user);
  RETURN public.streak_log_entry(streak_test.id(p_streak), '<p>Worked on DriveCommand</p>', NULL);
END $$;
CREATE FUNCTION streak_test.day_id(p_user UUID, p_date DATE) RETURNS UUID LANGUAGE sql STABLE AS
$$ SELECT id FROM streak_days WHERE streak_id = streak_test.id('s') AND user_id = p_user AND period_date = p_date AND deleted_at IS NULL $$;
CREATE FUNCTION streak_test.queued(p_kind TEXT, p_user UUID) RETURNS INTEGER LANGUAGE sql STABLE AS
$$ SELECT count(*)::int FROM streak_email_outbox WHERE streak_id = streak_test.id('s') AND kind = p_kind AND user_id = p_user $$;
CREATE FUNCTION streak_test.row_of(p_kind TEXT, p_user UUID) RETURNS streak_email_outbox LANGUAGE sql STABLE AS
$$ SELECT * FROM streak_email_outbox WHERE kind = p_kind AND user_id = p_user ORDER BY created_at DESC, scheduled_at DESC LIMIT 1 $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA streak_test TO authenticated;

-- Fixtures ----------------------------------------------------------------------
INSERT INTO vault.decrypted_secrets VALUES
  ('lineup_supabase_url', 'https://example.supabase.co'),
  ('lineup_notification_webhook_secret', 'test-secret')
ON CONFLICT (name) DO UPDATE SET decrypted_secret = EXCLUDED.decrypted_secret;
DELETE FROM net.calls;

INSERT INTO streak_test.ids VALUES
  ('t1',    '60000000-0000-0000-0000-000000000006'),
  ('admin', '00000000-0000-0000-0000-0000000006a1'),
  ('m',     '00000000-0000-0000-0000-0000000006b1'),   -- Chicago, logs early
  ('m2',    '00000000-0000-0000-0000-0000000006b2'),   -- Tokyo, never logs
  ('m3',    '00000000-0000-0000-0000-0000000006b3'),   -- Chicago, reminders off
  ('m4',    '00000000-0000-0000-0000-0000000006b4'),   -- Chicago, logs after the reminder is queued
  ('m5',    '00000000-0000-0000-0000-0000000006b5');   -- Chicago, joins after reminder time
INSERT INTO tenants (id, name, slug) VALUES
  (streak_test.id('t1'), 'Email Test Tenant', 'streak-email-' || substr(md5(random()::text), 1, 8));
INSERT INTO auth.users (id, email) SELECT v, k || '@email.test' FROM streak_test.ids WHERE k <> 't1';
INSERT INTO tenant_users (tenant_id, user_id, role)
SELECT streak_test.id('t1'), v, CASE WHEN k = 'admin' THEN 'org_admin' ELSE 'org_user' END
FROM streak_test.ids WHERE k <> 't1';
INSERT INTO user_profiles (user_id, full_name, timezone)
SELECT v, upper(k) || ' Tester', CASE WHEN k = 'm2' THEN 'Asia/Tokyo' ELSE 'America/Chicago' END
FROM streak_test.ids WHERE k <> 't1';

DO $$
BEGIN
  -- Mon Jan 4 2027, 01:00 in Chicago, 16:00 in Tokyo.
  PERFORM streak_test.at('2027-01-04 07:00+00');
  PERFORM streak_test.claims(streak_test.id('admin'));
  INSERT INTO streak_test.ids VALUES ('s', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Daily DriveCommand work',
    p_member_user_ids => ARRAY[streak_test.id('m'), streak_test.id('m2'), streak_test.id('m3'), streak_test.id('m4')]));
  -- A one-person streak for the milestone emails.
  INSERT INTO streak_test.ids VALUES ('solo', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Solo writing',
    p_member_user_ids => ARRAY[streak_test.id('m')]));
  UPDATE streak_members SET reminders_enabled = FALSE
  WHERE streak_id = streak_test.id('s') AND user_id = streak_test.id('m3');
  -- Keep the solo streak out of the reminder counts below.
  UPDATE streak_members SET reminders_enabled = FALSE WHERE streak_id = streak_test.id('solo');
END $$;

-- 1. Reminders at each member's own local time, never twice ----------------------
DO $$
DECLARE c JSONB;
BEGIN
  PERFORM streak_test.eq(streak_test.run('2027-01-04 10:55+00'), 0, 'nothing queued before anyone''s reminder time');
  PERFORM streak_test.eq(streak_test.run('2027-01-04 11:00+00'), 1, 'Tokyo 20:00 (11:00 UTC): one reminder queued');
  PERFORM streak_test.eq(streak_test.queued('reminder', streak_test.id('m2')), 1, 'it is the Tokyo member''s');
  PERFORM streak_test.eq(streak_test.queued('reminder', streak_test.id('m')), 0, 'Chicago members not yet (05:00 there)');
  PERFORM streak_test.eq((SELECT count(*)::int FROM net.calls), 1, 'the sender was woken once');
  PERFORM streak_test.ok((SELECT url LIKE 'https://example.supabase.co/functions/v1/streak-email-dispatch'
                                 AND headers ->> 'x-webhook-secret' = 'test-secret' FROM net.calls LIMIT 1),
                         'wake-up call goes to streak-email-dispatch with the webhook secret');
  PERFORM streak_test.eq(streak_test.run('2027-01-04 11:05+00'), 0, 'next run queues nothing new');
  PERFORM streak_test.eq(streak_test.queued('reminder', streak_test.id('m2')), 1, 'still exactly one reminder row');

  -- The sender claims it.
  c := public.streak_email_claim(25, '2027-01-04 11:05+00');
  PERFORM streak_test.eq(jsonb_array_length(c), 1, 'claim returns the due reminder');
  PERFORM streak_test.eq(c -> 0 ->> 'kind', 'reminder', 'claimed row is a reminder');
  PERFORM streak_test.eq(c -> 0 ->> 'to_email', 'm2@email.test', 'addressed to the member');
  PERFORM streak_test.eq(c -> 0 ->> 'period_label', 'Mon Jan 4', 'day label for the email');
  PERFORM streak_test.eq((c -> 0 ->> 'team_total')::int, 4, 'team status counts all four members on Jan 4');
  PERFORM streak_test.eq((c -> 0 ->> 'team_logged')::int, 0, 'nobody logged yet');
  PERFORM streak_test.eq((c -> 0 ->> 'minutes_left')::int, 595, 'minutes until the day closes (21:00 UTC)');
  PERFORM streak_test.eq((c -> 0 ->> 'day_id')::uuid, streak_test.day_id(streak_test.id('m2'), '2027-01-04'),
                         'deep link targets the reminder''s day');
  PERFORM streak_test.eq(jsonb_array_length(public.streak_email_claim(25, '2027-01-04 11:05+00')), 0,
                         'a claimed row is not handed out twice');

  PERFORM streak_test.at('2027-01-04 11:05:30+00');
  PERFORM public.streak_email_complete((c -> 0 ->> 'id')::uuid, 'sent', NULL, 'resend-1', 'Day 1 of Daily DriveCommand work - log today', repeat('a', 64));
  PERFORM streak_test.eq((SELECT status FROM streak_email_outbox WHERE id = (c -> 0 ->> 'id')::uuid), 'sent', 'row marked sent');
  PERFORM streak_test.eq((SELECT reply_token_hash FROM streak_email_outbox WHERE id = (c -> 0 ->> 'id')::uuid), repeat('a', 64),
                         'only the token hash is stored');
  PERFORM streak_test.eq((SELECT reminder_sent_at FROM streak_days WHERE id = streak_test.day_id(streak_test.id('m2'), '2027-01-04')),
                         '2027-01-04 11:05:30+00'::timestamptz, 'day reminder_sent_at stamped on send');
  -- A late duplicate result does not flip it.
  PERFORM public.streak_email_complete((c -> 0 ->> 'id')::uuid, 'failed', 'late');
  PERFORM streak_test.eq((SELECT status FROM streak_email_outbox WHERE id = (c -> 0 ->> 'id')::uuid), 'sent', 'settled row is never changed');
  PERFORM streak_test.throws($q$SELECT public.streak_email_complete(gen_random_uuid(), 'sent', NULL, NULL, NULL, 'not-a-hash')$q$,
                             'SHA-256', 'token hash must be SHA-256 hex');
END $$;

-- 2. Last call at due_at, only for a day not done --------------------------------
DO $$
DECLARE c JSONB;
BEGIN
  PERFORM streak_test.eq(streak_test.run('2027-01-04 14:55+00'), 0, 'no last call before Tokyo midnight');
  PERFORM streak_test.eq(streak_test.run('2027-01-04 15:00+00'), 1, 'Tokyo midnight: last call queued');
  PERFORM streak_test.eq(streak_test.queued('last_call', streak_test.id('m2')), 1, 'for the Tokyo member who has not logged');
  c := public.streak_email_claim(25, '2027-01-04 15:00+00');
  PERFORM streak_test.eq(c -> 0 ->> 'kind', 'last_call', 'claimed a last call');
  PERFORM streak_test.eq((c -> 0 ->> 'minutes_left')::int, 360, 'six hours of grace left');
  PERFORM streak_test.eq((c -> 0 ->> 'grace_minutes')::int, 360, 'grace period passed to the email');
  PERFORM public.streak_email_complete((c -> 0 ->> 'id')::uuid, 'sent', NULL, 'resend-2', 'x', repeat('b', 64));
  PERFORM streak_test.ok((SELECT last_call_sent_at IS NOT NULL FROM streak_days
                          WHERE id = streak_test.day_id(streak_test.id('m2'), '2027-01-04')), 'last_call_sent_at stamped');
  PERFORM streak_test.eq(streak_test.run('2027-01-04 15:05+00'), 0, 'last call never queued twice');
END $$;

-- 3. Logging before the reminder time cancels it; logging after queueing too -----
DO $$
DECLARE c JSONB; o streak_email_outbox;
BEGIN
  PERFORM streak_test.log('s', streak_test.id('m'), '2027-01-04 20:00+00');   -- 14:00 in Chicago
  PERFORM streak_test.as_owner();
  PERFORM streak_test.eq(streak_test.run('2027-01-05 02:00+00'), 1, 'Chicago 20:00: one reminder queued');
  PERFORM streak_test.eq(streak_test.queued('reminder', streak_test.id('m4')), 1, 'for the member who has not logged');
  PERFORM streak_test.eq(streak_test.queued('reminder', streak_test.id('m')), 0, 'none for the member who already logged');
  PERFORM streak_test.eq(streak_test.queued('reminder', streak_test.id('m3')), 0, 'none for the member with reminders off');

  -- m4 logs in the gap between queueing and sending.
  PERFORM streak_test.log('s', streak_test.id('m4'), '2027-01-05 02:01+00');
  PERFORM streak_test.as_owner();
  c := public.streak_email_claim(25, '2027-01-05 02:02+00');
  PERFORM streak_test.eq(jsonb_array_length(c), 0, 'reminder for a day completed meanwhile is not sent');
  o := streak_test.row_of('reminder', streak_test.id('m4'));
  PERFORM streak_test.eq(o.status::text, 'skipped', 'it is marked skipped');
  PERFORM streak_test.eq(o.reason, 'Day already completed', 'with the reason');
END $$;

-- 4. A member who joins after reminder time gets no reminder that day -------------
DO $$
DECLARE c JSONB;
BEGIN
  PERFORM streak_test.at('2027-01-05 03:00+00');    -- 21:00 Jan 4 in Chicago
  PERFORM streak_test.claims(streak_test.id('admin'));
  PERFORM public.streak_add_members(streak_test.id('s'), ARRAY[streak_test.id('m5')]);
  -- created_at defaults to the real clock; place it at the simulated join time
  -- (bypassing the audit trigger that keeps created_at fixed).
  SET LOCAL session_replication_role = replica;
  UPDATE streak_members SET created_at = '2027-01-05 03:00+00'
  WHERE streak_id = streak_test.id('s') AND user_id = streak_test.id('m5');
  SET LOCAL session_replication_role = origin;
  PERFORM streak_test.ok(streak_test.day_id(streak_test.id('m5'), '2027-01-04') IS NOT NULL, 'late joiner has a Jan 4 day');
  PERFORM streak_test.eq(streak_test.run('2027-01-05 03:05+00'), 0, 'no reminder: their 20:00 had already passed');

  -- Chicago midnight: last call only for days not done.
  PERFORM streak_test.eq(streak_test.run('2027-01-05 06:00+00'), 1, 'Chicago midnight: one last call');
  PERFORM streak_test.eq(streak_test.queued('last_call', streak_test.id('m5')), 1, 'to the late joiner who has not logged');
  PERFORM streak_test.eq(streak_test.queued('last_call', streak_test.id('m')), 0, 'not to a member who logged');
  PERFORM streak_test.eq(streak_test.queued('last_call', streak_test.id('m4')), 0, 'not to the member who logged late');
  PERFORM streak_test.eq(streak_test.queued('last_call', streak_test.id('m3')), 0, 'not to the member with reminders off');

  c := public.streak_email_claim(25, '2027-01-05 06:00+00');
  PERFORM streak_test.eq(jsonb_array_length(c), 1, 'the late joiner''s last call is claimable');
  PERFORM public.streak_email_complete((c -> 0 ->> 'id')::uuid, 'sent', NULL, 'resend-3', 'x', repeat('c', 64));
END $$;

-- 5. Nudge email --------------------------------------------------------------------
DO $$
DECLARE c JSONB; o streak_email_outbox;
BEGIN
  PERFORM streak_test.run('2027-01-05 12:00+00');   -- 06:00 Jan 5 in Chicago
  PERFORM streak_test.claims(streak_test.id('m'));
  PERFORM public.streak_send_nudge(streak_test.id('s'), streak_test.id('m4'));
  PERFORM streak_test.as_owner();
  o := streak_test.row_of('nudge', streak_test.id('m4'));
  PERFORM streak_test.ok(o.id IS NOT NULL, 'nudge queues an email to the teammate');
  PERFORM streak_test.eq(o.streak_day_id, streak_test.day_id(streak_test.id('m4'), '2027-01-05'), 'linked to their open day');

  c := public.streak_email_claim(25, '2027-01-05 12:00+00');
  PERFORM streak_test.eq((SELECT count(*)::int FROM jsonb_array_elements(c) e WHERE e ->> 'kind' = 'nudge'), 1, 'nudge claimed');
  PERFORM streak_test.eq((SELECT e ->> 'nudge_from_name' FROM jsonb_array_elements(c) e WHERE e ->> 'kind' = 'nudge'),
                         'M Tester', 'email names who nudged');
  PERFORM public.streak_email_complete((e ->> 'id')::uuid, 'sent', NULL, 'r', 'x') FROM jsonb_array_elements(c) e;
END $$;

-- 7. Admin test reminder -------------------------------------------------------------
DO $$
DECLARE r JSONB; o streak_email_outbox;
BEGIN
  PERFORM streak_test.at('2027-01-06 16:00+00');
  PERFORM streak_test.as_user(streak_test.id('admin'));
  r := public.streak_send_test_reminder(streak_test.id('s'));
  PERFORM streak_test.eq(r ->> 'email', 'admin@email.test', 'test reminder goes to the admin''s own address');
  PERFORM streak_test.throws($q$SELECT public.streak_send_test_reminder(streak_test.id('s'))$q$,
                             'wait a minute', 'one test reminder per minute');
  PERFORM streak_test.as_user(streak_test.id('m'));
  PERFORM streak_test.throws($q$SELECT public.streak_send_test_reminder(streak_test.id('s'))$q$,
                             'manage', 'a member who cannot manage the streak cannot send one');
  PERFORM streak_test.as_owner();
  o := streak_test.row_of('test', streak_test.id('admin'));
  PERFORM streak_test.ok(o.streak_day_id IS NULL, 'admin is not a member, so no day link');
END $$;

-- 8. Sender round trip: retry, give up after 3 attempts, stuck rows ----------------
DO $$
DECLARE c JSONB; o streak_email_outbox;
BEGIN
  c := public.streak_email_claim(25, '2027-01-06 16:00+00');
  PERFORM streak_test.eq(c -> 0 ->> 'kind', 'test', 'test reminder claimed');
  PERFORM public.streak_email_complete((c -> 0 ->> 'id')::uuid, 'failed', 'Resend 503', NULL, NULL, NULL, '2027-01-06 16:02+00');
  o := streak_test.row_of('test', streak_test.id('admin'));
  PERFORM streak_test.eq(o.status::text, 'pending', 'transient failure goes back to the queue');
  PERFORM streak_test.eq(jsonb_array_length(public.streak_email_claim(25, '2027-01-06 16:01+00')), 0, 'not before its retry time');
  c := public.streak_email_claim(25, '2027-01-06 16:02+00');
  PERFORM public.streak_email_complete((c -> 0 ->> 'id')::uuid, 'failed', 'Resend 503', NULL, NULL, NULL, '2027-01-06 16:04+00');
  c := public.streak_email_claim(25, '2027-01-06 16:04+00');
  PERFORM public.streak_email_complete((c -> 0 ->> 'id')::uuid, 'failed', 'Resend 503', NULL, NULL, NULL, '2027-01-06 16:06+00');
  o := streak_test.row_of('test', streak_test.id('admin'));
  PERFORM streak_test.eq(o.status::text, 'failed', 'after three attempts it stays failed');
  PERFORM streak_test.eq(o.attempts, 3, 'three attempts recorded');

  -- A row claimed but never confirmed is failed, not re-sent.
  UPDATE streak_email_outbox SET status = 'sending', claimed_at = '2027-01-06 15:00+00' WHERE id = o.id;
  PERFORM public.streak_email_claim(25, '2027-01-06 16:00+00');
  PERFORM streak_test.eq((SELECT status FROM streak_email_outbox WHERE id = o.id)::text, 'failed', 'stuck sending row is failed after 15 minutes');
END $$;

-- 9. Skips at send time: reminders turned off, streak paused --------------------
DO $$
DECLARE o streak_email_outbox;
BEGIN
  -- Tokyo Jan 6 reminder (11:00 UTC Jan 6), queued, then the member turns reminders off.
  PERFORM streak_test.run('2027-01-06 11:00+00');
  UPDATE streak_members SET reminders_enabled = FALSE WHERE streak_id = streak_test.id('s') AND user_id = streak_test.id('m2');
  PERFORM public.streak_email_claim(25, '2027-01-06 11:01+00');
  o := streak_test.row_of('reminder', streak_test.id('m2'));
  PERFORM streak_test.eq(o.reason, 'Member turned reminders off', 'reminders turned off after queueing: skipped');
END $$;

-- 10. Privileges and RLS ---------------------------------------------------------
DO $$
BEGIN
  PERFORM streak_test.ok(NOT has_function_privilege('authenticated', 'public.streak_email_claim(integer,timestamptz)', 'EXECUTE'),
                         'users cannot claim emails');
  PERFORM streak_test.ok(NOT has_function_privilege('authenticated',
                           'public.streak_email_complete(uuid,text,text,text,text,text,timestamptz)', 'EXECUTE'),
                         'users cannot complete emails');
  PERFORM streak_test.ok(NOT has_function_privilege('authenticated', 'public.streak_email_kick()', 'EXECUTE'),
                         'users cannot wake the sender');
  PERFORM streak_test.ok(NOT has_function_privilege('anon', 'public.streak_send_test_reminder(uuid)', 'EXECUTE'),
                         'anon cannot send a test reminder');
  PERFORM streak_test.ok(NOT has_table_privilege('authenticated', 'streak_email_outbox', 'INSERT'),
                         'users cannot write to the outbox');

  PERFORM streak_test.as_user(streak_test.id('m'));
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_email_outbox), 0, 'members cannot read the outbox');
  PERFORM streak_test.as_user(streak_test.id('admin'));
  PERFORM streak_test.ok((SELECT count(*) FROM streak_email_outbox) > 0, 'tenant admin can read the outbox');
  PERFORM streak_test.as_owner();
END $$;

-- 11. Milestone emails (member and team) -------------------------------------------
DO $$
BEGIN
  PERFORM streak_test.log('solo', streak_test.id('m'), '2027-01-06 20:00+00');
  PERFORM streak_test.log('solo', streak_test.id('m'), '2027-01-07 20:00+00');
  PERFORM streak_test.log('solo', streak_test.id('m'), '2027-01-08 20:00+00');
  PERFORM streak_test.as_owner();
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_email_outbox
                          WHERE streak_id = streak_test.id('solo') AND kind = 'milestone' AND user_id = streak_test.id('m')
                            AND (data ->> 'milestone_value')::int = 3), 1, '3-day milestone emails the member who earned it');
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_email_outbox WHERE streak_id = streak_test.id('solo') AND kind = 'team_milestone'),
                         (SELECT count(*)::int FROM streak_milestones WHERE streak_id = streak_test.id('solo') AND member_id IS NULL),
                         'each team milestone emails every active member (one member here)');
END $$;

DO $$ BEGIN RAISE NOTICE 'ALL STREAKS PHASE 6 TESTS PASSED'; END $$;
ROLLBACK;
