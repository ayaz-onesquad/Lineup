-- ============================================================================
-- Streaks Phase 8 tests: hardening edge cases from the build plan.
--   A. A member changes timezone (east and west) mid-streak.
--   B. A member removed mid-day; their queued reminder; re-adding them later.
--   C. Reminders and last calls on both DST change days (Chicago).
--   D. An archived streak: no days, no log, no email, history kept, unarchive.
--   E. A user in two tenants with a streak in each; an RLS sweep of every
--      streak table for a client user and for another tenant's admin.
--   F. Very long and whitespace-only entries.
--   G. A member added after (and before) their reminder time.
-- One transaction, rolled back. Sections run in calendar order (2027).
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
-- One lifecycle run (the 5-minute job) at a given instant.
CREATE FUNCTION streak_test.run(p_ts TIMESTAMPTZ) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE r JSONB;
BEGIN
  PERFORM streak_test.at(p_ts);
  r := public.streak_run_lifecycle(p_ts);
  IF r ->> 'status' <> 'succeeded' THEN RAISE EXCEPTION 'lifecycle run %: %', r ->> 'status', r ->> 'error'; END IF;
END $$;
CREATE FUNCTION streak_test.log(p_streak TEXT, p_user TEXT, p_ts TIMESTAMPTZ, p_content TEXT DEFAULT '<p>Worked on DriveCommand</p>')
RETURNS JSONB LANGUAGE plpgsql AS $$
BEGIN
  PERFORM streak_test.at(p_ts);
  PERFORM streak_test.claims(streak_test.id(p_user));
  RETURN public.streak_log_entry(streak_test.id(p_streak), p_content, NULL);
END $$;
CREATE FUNCTION streak_test.as_admin(p_admin TEXT, p_ts TIMESTAMPTZ) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN PERFORM streak_test.at(p_ts); PERFORM streak_test.claims(streak_test.id(p_admin)); END $$;
CREATE FUNCTION streak_test.day(p_streak TEXT, p_user TEXT, p_date DATE) RETURNS streak_days LANGUAGE sql STABLE AS
$$ SELECT * FROM streak_days WHERE streak_id = streak_test.id(p_streak) AND user_id = streak_test.id(p_user)
     AND period_date = p_date AND deleted_at IS NULL $$;
CREATE FUNCTION streak_test.member(p_streak TEXT, p_user TEXT) RETURNS streak_members LANGUAGE sql STABLE AS
$$ SELECT * FROM streak_members WHERE streak_id = streak_test.id(p_streak) AND user_id = streak_test.id(p_user)
     AND deleted_at IS NULL ORDER BY (removed_at IS NULL) DESC, created_at DESC LIMIT 1 $$;
-- Emails queued for one member's day (any status).
CREATE FUNCTION streak_test.queued(p_streak TEXT, p_kind TEXT, p_user TEXT, p_date DATE) RETURNS INTEGER LANGUAGE sql STABLE AS
$$ SELECT count(*)::int FROM streak_email_outbox o JOIN streak_days d ON d.id = o.streak_day_id
   WHERE o.streak_id = streak_test.id(p_streak) AND o.kind = p_kind
     AND o.user_id = streak_test.id(p_user) AND d.period_date = p_date $$;
CREATE FUNCTION streak_test.outbox(p_streak TEXT, p_kind TEXT, p_user TEXT) RETURNS streak_email_outbox LANGUAGE sql STABLE AS
$$ SELECT * FROM streak_email_outbox WHERE streak_id = streak_test.id(p_streak) AND kind = p_kind
     AND user_id = streak_test.id(p_user) ORDER BY scheduled_at DESC, created_at DESC LIMIT 1 $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA streak_test TO authenticated;

-- Fixtures ----------------------------------------------------------------------
INSERT INTO vault.decrypted_secrets VALUES
  ('lineup_supabase_url', 'https://example.supabase.co'),
  ('lineup_notification_webhook_secret', 'test-secret')
ON CONFLICT (name) DO UPDATE SET decrypted_secret = EXCLUDED.decrypted_secret;

INSERT INTO streak_test.ids VALUES
  ('t1',     '80000000-0000-0000-0000-000000000008'),
  ('t2',     '80000000-0000-0000-0000-000000000009'),
  ('admin',  '00000000-0000-0000-0000-0000000008a1'),   -- org_admin of t1
  ('admin2', '00000000-0000-0000-0000-0000000008a2'),   -- org_admin of t2 only
  ('tzc',    '00000000-0000-0000-0000-0000000008b1'),   -- Chicago, moves to Tokyo
  ('west',   '00000000-0000-0000-0000-0000000008b2'),   -- Tokyo, moves to Chicago
  ('m',      '00000000-0000-0000-0000-0000000008b3'),   -- removed mid-day, re-added
  ('m2',     '00000000-0000-0000-0000-0000000008b4'),
  ('d',      '00000000-0000-0000-0000-0000000008b5'),   -- DST member
  ('dual',   '00000000-0000-0000-0000-0000000008b6'),   -- org_user in t1 and t2
  ('late',   '00000000-0000-0000-0000-0000000008b7'),   -- added after reminder time
  ('early',  '00000000-0000-0000-0000-0000000008b8'),   -- added before reminder time
  ('client', '00000000-0000-0000-0000-0000000008c1');   -- client_user of t1
INSERT INTO tenants (id, name, slug) VALUES
  (streak_test.id('t1'), 'Hardening Tenant One', 'streak-hard1-' || substr(md5(random()::text), 1, 8)),
  (streak_test.id('t2'), 'Hardening Tenant Two', 'streak-hard2-' || substr(md5(random()::text), 1, 8));
INSERT INTO auth.users (id, email) SELECT v, k || '@hardening.test' FROM streak_test.ids WHERE k NOT IN ('t1', 't2');
INSERT INTO tenant_users (tenant_id, user_id, role)
SELECT streak_test.id('t1'), v,
       CASE k WHEN 'admin' THEN 'org_admin' WHEN 'client' THEN 'client_user' ELSE 'org_user' END
FROM streak_test.ids WHERE k NOT IN ('t1', 't2', 'admin2');
INSERT INTO tenant_users (tenant_id, user_id, role) VALUES
  (streak_test.id('t2'), streak_test.id('admin2'), 'org_admin'),
  (streak_test.id('t2'), streak_test.id('dual'), 'org_user');
INSERT INTO user_profiles (user_id, full_name, timezone)
SELECT v, upper(k) || ' Tester', CASE WHEN k = 'west' THEN 'Asia/Tokyo' ELSE 'America/Chicago' END
FROM streak_test.ids WHERE k NOT IN ('t1', 't2');

-- ============================================================================
-- A. Timezone change. Mon Feb 1 2027, 15:00 UTC = 09:00 CST = 00:00 JST Feb 2.
-- ============================================================================
DO $$
BEGIN
  PERFORM streak_test.as_admin('admin', '2027-02-01 15:00+00');
  INSERT INTO streak_test.ids VALUES ('tz', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Timezone moves',
    p_member_user_ids => ARRAY[streak_test.id('tzc'), streak_test.id('west')]));
END $$;

DO $$
DECLARE r JSONB; d streak_days;
BEGIN
  r := streak_test.log('tz', 'tzc', '2027-02-01 16:00+00');
  PERFORM streak_test.eq(r ->> 'period_date', '2027-02-01', 'Chicago member logs Feb 1');
  r := streak_test.log('tz', 'west', '2027-02-01 16:00+00');
  PERFORM streak_test.eq(r ->> 'period_date', '2027-02-02', 'Tokyo member logs their Feb 2');

  -- Both change timezone (Settings -> Profile).
  UPDATE user_profiles SET timezone = 'Asia/Tokyo'      WHERE user_id = streak_test.id('tzc');
  UPDATE user_profiles SET timezone = 'America/Chicago' WHERE user_id = streak_test.id('west');

  d := streak_test.day('tz', 'tzc', '2027-02-01');
  PERFORM streak_test.eq(d.timezone, 'America/Chicago', 'existing day keeps its stored timezone');
  PERFORM streak_test.eq(d.opens_at, '2027-02-01 06:00+00'::timestamptz, 'existing day keeps its stored opening time');
  PERFORM streak_test.eq(d.closes_at, '2027-02-02 12:00+00'::timestamptz, 'existing day keeps its stored closing time');

  -- 20:00 UTC = Feb 2 05:00 in Tokyo: the moved member's next day uses Tokyo.
  PERFORM streak_test.run('2027-02-01 20:00+00');
  d := streak_test.day('tz', 'tzc', '2027-02-02');
  PERFORM streak_test.eq(d.timezone, 'Asia/Tokyo', 'next day uses the new timezone');
  PERFORM streak_test.eq(d.opens_at, '2027-02-01 15:00+00'::timestamptz, 'new day opens at Tokyo midnight');
  PERFORM streak_test.eq(d.due_at, '2027-02-02 15:00+00'::timestamptz, 'new day ends at the next Tokyo midnight');
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_days WHERE streak_id = streak_test.id('tz')
                            AND user_id = streak_test.id('west') AND deleted_at IS NULL), 1,
                         'moving west creates no second day for a date already covered');

  r := streak_test.log('tz', 'tzc', '2027-02-01 21:00+00');
  PERFORM streak_test.eq(r ->> 'period_date', '2027-02-02', 'after moving east the note files under the new day');
  PERFORM streak_test.eq((r ->> 'current_count')::int, 2, 'moving east keeps the streak going');

  -- Feb 3 07:00 UTC = 01:00 CST for the member who moved west.
  PERFORM streak_test.run('2027-02-03 07:00+00');
  PERFORM streak_test.eq((SELECT array_agg(period_date ORDER BY period_date)::text FROM streak_days
                          WHERE streak_id = streak_test.id('tz') AND user_id = streak_test.id('west') AND deleted_at IS NULL),
                         '{2027-02-02,2027-02-03}', 'moving west: next day is Feb 3, no gap and no duplicate');
  PERFORM streak_test.eq((streak_test.day('tz', 'west', '2027-02-03')).timezone, 'America/Chicago',
                         'moving west: the new day uses Chicago');
  r := streak_test.log('tz', 'west', '2027-02-03 07:30+00');
  PERFORM streak_test.eq((r ->> 'current_count')::int, 2, 'moving west keeps the streak going');
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_days WHERE streak_id = streak_test.id('tz')
                            AND status = 'missed'), 0, 'no day was marked missed by a timezone change');

  -- Reminders follow the new timezone: Tokyo 20:00 on Feb 3 is 11:00 UTC.
  PERFORM streak_test.run('2027-02-03 10:55+00');
  PERFORM streak_test.eq(streak_test.queued('tz', 'reminder', 'tzc', '2027-02-03'), 0, 'no reminder before 20:00 in the new timezone');
  PERFORM streak_test.run('2027-02-03 11:00+00');
  PERFORM streak_test.eq(streak_test.queued('tz', 'reminder', 'tzc', '2027-02-03'), 1, 'reminder at 20:00 in the new timezone');

  PERFORM streak_test.as_admin('admin', '2027-02-03 11:01+00');
  PERFORM public.streak_set_status(streak_test.id('tz'), 'archived');
END $$;

-- ============================================================================
-- B. Removed mid-day. Mon Mar 1 2027 (CST, UTC-6), team threshold 100%.
-- ============================================================================
DO $$
BEGIN
  PERFORM streak_test.as_admin('admin', '2027-03-01 15:00+00');
  INSERT INTO streak_test.ids VALUES ('team', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Daily DriveCommand work',
    p_member_user_ids => ARRAY[streak_test.id('m'), streak_test.id('m2')]));
END $$;

DO $$
DECLARE r JSONB; c JSONB; s streaks;
BEGIN
  PERFORM streak_test.log('team', 'm',  '2027-03-01 16:00+00');
  PERFORM streak_test.log('team', 'm2', '2027-03-01 16:00+00');
  PERFORM streak_test.run('2027-03-02 07:00+00');
  r := streak_test.log('team', 'm2', '2027-03-02 15:00+00');
  PERFORM streak_test.eq(r ->> 'period_date', '2027-03-02', 'teammate logs Mar 2');

  -- 20:00 CST on Mar 2: m has not logged, a reminder is queued.
  PERFORM streak_test.run('2027-03-03 02:00+00');
  PERFORM streak_test.eq(streak_test.queued('team', 'reminder', 'm', '2027-03-02'), 1, 'reminder queued for the member before removal');

  -- The admin removes m one minute later, before the sender picks it up.
  PERFORM streak_test.as_admin('admin', '2027-03-03 02:01+00');
  PERFORM public.streak_remove_member((streak_test.member('team', 'm')).id);
  PERFORM streak_test.ok((streak_test.day('team', 'm', '2027-03-02')).id IS NULL, 'removed member''s open day is withdrawn');

  c := public.streak_email_claim(25, '2027-03-03 02:02+00');
  PERFORM streak_test.eq((SELECT count(*)::int FROM jsonb_array_elements(c) e WHERE e ->> 'to_email' = 'm@hardening.test'), 0,
                         'nothing is handed to the sender for a removed member');
  PERFORM streak_test.eq((streak_test.outbox('team', 'reminder', 'm')).status::text, 'skipped', 'the queued reminder is skipped');
  PERFORM streak_test.eq((streak_test.outbox('team', 'reminder', 'm')).reason::text, 'No longer a member', 'with the reason recorded');

  PERFORM streak_test.run('2027-03-03 06:00+00');
  PERFORM streak_test.eq(streak_test.queued('team', 'last_call', 'm', '2027-03-02'), 0, 'no last call after removal');

  -- Mar 2 closes at 12:00 UTC. The team day counts only the remaining member.
  PERFORM streak_test.run('2027-03-03 12:00+00');
  SELECT * INTO s FROM streaks WHERE id = streak_test.id('team');
  PERFORM streak_test.eq(s.team_current_count, 2, 'team count holds: Mar 2 is 1 of 1 after the removal');
  PERFORM streak_test.eq((streak_test.member('team', 'm2')).current_count, 2, 'teammate count is 2');
  PERFORM streak_test.eq((streak_test.member('team', 'm')).current_count, 1, 'removed member''s count is frozen');
END $$;

SELECT streak_test.throws($$ SELECT streak_test.log('team', 'm', '2027-03-03 13:00+00') $$,
                          'not a member', 'removed member cannot log');

DO $$
BEGIN
  PERFORM streak_test.as_user(streak_test.id('m'));
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_entries WHERE streak_id = streak_test.id('team')
                            AND user_id = streak_test.id('m')), 1, 'removed member still reads their own history');
  PERFORM streak_test.as_owner();

  -- Re-added on Thu Mar 4: a fresh membership that starts that day.
  PERFORM streak_test.as_admin('admin', '2027-03-04 15:00+00');
  PERFORM public.streak_add_members(streak_test.id('team'), ARRAY[streak_test.id('m')]);
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_members WHERE streak_id = streak_test.id('team')
                            AND user_id = streak_test.id('m')), 2, 're-adding keeps the old membership row');
  PERFORM streak_test.eq((streak_test.member('team', 'm')).joined_on, '2027-03-04'::date, 'the new membership starts on the day added');
  PERFORM streak_test.eq((streak_test.member('team', 'm')).current_count, 0, 'the new membership starts at 0');
  PERFORM streak_test.eq((streak_test.day('team', 'm', '2027-03-04')).status::text, 'open', 'the re-added member has an open day');
END $$;

-- A re-added member has two membership rows: the sender must still handle
-- their email exactly once.
DO $$
DECLARE c JSONB; n INTEGER;
BEGIN
  UPDATE streak_email_outbox SET status = 'skipped' WHERE status = 'pending';   -- clear earlier rows
  PERFORM streak_test.run('2027-03-05 02:00+00');   -- 20:00 CST Mar 4
  PERFORM streak_test.eq(streak_test.queued('team', 'reminder', 'm', '2027-03-04'), 1, 'reminder queued for the re-added member');
  c := public.streak_email_claim(25, '2027-03-05 02:01+00');
  SELECT count(*)::int INTO n FROM jsonb_array_elements(c) e WHERE e ->> 'to_email' = 'm@hardening.test';
  PERFORM streak_test.eq(n, 1, 're-added member''s reminder is handed to the sender once');
  PERFORM streak_test.eq((streak_test.outbox('team', 'reminder', 'm')).status::text, 'sending',
                         'and stays marked as sending (not skipped by the old membership)');
  PERFORM streak_test.eq((SELECT (e ->> 'team_total')::int FROM jsonb_array_elements(c) e
                          WHERE e ->> 'to_email' = 'm@hardening.test'), 2, 'team status counts each person once');

  PERFORM streak_test.as_admin('admin', '2027-03-05 02:05+00');
  PERFORM public.streak_set_status(streak_test.id('team'), 'archived');
END $$;

-- ============================================================================
-- C. DST. Spring forward Sun Mar 14 2027 (23-hour day), fall back Sun Nov 7
--    2027 (25-hour day; section G2 below). Reminder 20:00, last call at midnight.
-- ============================================================================
DO $$
DECLARE d streak_days;
BEGIN
  PERFORM streak_test.as_admin('admin', '2027-03-13 18:00+00');
  INSERT INTO streak_test.ids VALUES ('dst', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Spring forward',
    p_member_user_ids => ARRAY[streak_test.id('d')]));
  PERFORM streak_test.log('dst', 'd', '2027-03-13 18:30+00');

  PERFORM streak_test.run('2027-03-14 06:00+00');
  d := streak_test.day('dst', 'd', '2027-03-14');
  PERFORM streak_test.eq(d.due_at - d.opens_at, INTERVAL '23 hours', 'spring-forward day is 23 hours');

  PERFORM streak_test.run('2027-03-15 00:00+00');   -- 19:00 CDT = 20:00 if the old offset were used
  PERFORM streak_test.eq(streak_test.queued('dst', 'reminder', 'd', '2027-03-14'), 0, 'DST day: not sent on the old (CST) offset');
  PERFORM streak_test.run('2027-03-15 00:55+00');   -- 19:55 CDT
  PERFORM streak_test.eq(streak_test.queued('dst', 'reminder', 'd', '2027-03-14'), 0, 'DST day: no reminder at 19:55 local');
  PERFORM streak_test.run('2027-03-15 01:00+00');   -- 20:00 CDT
  PERFORM streak_test.eq(streak_test.queued('dst', 'reminder', 'd', '2027-03-14'), 1, 'DST day: reminder at 20:00 local (CDT)');
  PERFORM streak_test.run('2027-03-15 04:55+00');
  PERFORM streak_test.eq(streak_test.queued('dst', 'last_call', 'd', '2027-03-14'), 0, 'DST day: no last call before local midnight');
  PERFORM streak_test.run('2027-03-15 05:00+00');   -- 00:00 CDT Mar 15
  PERFORM streak_test.eq(streak_test.queued('dst', 'last_call', 'd', '2027-03-14'), 1, 'DST day: last call at local midnight');
END $$;

-- ============================================================================
-- D. Archive the DST streak while Mar 14 is in grace and Mar 15 is open.
-- ============================================================================
DO $$
DECLARE c JSONB;
BEGIN
  PERFORM streak_test.as_admin('admin', '2027-03-15 06:00+00');
  PERFORM public.streak_set_status(streak_test.id('dst'), 'archived');
  PERFORM streak_test.eq((SELECT status FROM streaks WHERE id = streak_test.id('dst'))::text, 'archived', 'streak is archived');
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_days WHERE streak_id = streak_test.id('dst')
                            AND status = 'open' AND deleted_at IS NULL), 0, 'archiving withdraws open days');

  c := public.streak_email_claim(25, '2027-03-15 06:01+00');
  PERFORM streak_test.eq((streak_test.outbox('dst', 'last_call', 'd')).status::text, 'skipped', 'a queued last call is not sent once archived');

  PERFORM streak_test.run('2027-03-17 12:00+00');
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_days WHERE streak_id = streak_test.id('dst')
                            AND period_date > '2027-03-15' AND deleted_at IS NULL), 0, 'an archived streak creates no new days');
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_email_outbox WHERE streak_id = streak_test.id('dst')
                            AND scheduled_at > '2027-03-15 06:00+00'), 0, 'an archived streak queues no email');
  PERFORM streak_test.eq((streak_test.member('dst', 'd')).current_count, 1, 'archiving freezes the count');

  PERFORM streak_test.as_user(streak_test.id('d'));
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_entries WHERE streak_id = streak_test.id('dst')), 1,
                         'the member still reads the archived streak''s history');
  PERFORM streak_test.as_owner();
END $$;

SELECT streak_test.throws($$ SELECT streak_test.log('dst', 'd', '2027-03-17 13:00+00') $$,
                          'no open day|archived|paused|not active', 'cannot log to an archived streak');
SELECT streak_test.throws($$ SELECT streak_test.as_admin('d', '2027-03-17 13:00+00'),
                                    public.streak_set_status(streak_test.id('dst'), 'active') $$,
                          'Only an admin', 'a member cannot unarchive');

DO $$
BEGIN
  PERFORM streak_test.as_admin('admin', '2027-03-20 15:00+00');
  PERFORM public.streak_set_status(streak_test.id('dst'), 'active');
  PERFORM streak_test.eq((SELECT array_agg(period_date ORDER BY period_date)::text FROM streak_days
                          WHERE streak_id = streak_test.id('dst') AND deleted_at IS NULL),
                         '{2027-03-13,2027-03-20}', 'unarchive starts today and never back-fills');
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_days WHERE streak_id = streak_test.id('dst')
                            AND status = 'missed'), 0, 'archived dates are not counted as missed');
  PERFORM public.streak_set_status(streak_test.id('dst'), 'archived');
END $$;

-- ============================================================================
-- E. One user, two tenants. Mon May 3 2027 (CDT, UTC-5).
-- ============================================================================
DO $$
BEGIN
  PERFORM streak_test.as_admin('admin', '2027-05-03 15:00+00');
  INSERT INTO streak_test.ids VALUES ('s1', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Tenant one streak',
    p_member_user_ids => ARRAY[streak_test.id('dual')]));
  PERFORM streak_test.as_admin('admin2', '2027-05-03 15:00+00');
  INSERT INTO streak_test.ids VALUES ('s2', public.streak_create(
    p_tenant_id => streak_test.id('t2'), p_title => 'Tenant two streak',
    p_member_user_ids => ARRAY[streak_test.id('dual')]));
END $$;

DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.log('s1', 'dual', '2027-05-03 16:00+00');
  PERFORM streak_test.eq((r ->> 'current_count')::int, 1, 'logs in tenant one');
  PERFORM streak_test.eq((streak_test.member('s2', 'dual')).current_count, 0, 'the other tenant''s streak is untouched');
  PERFORM streak_test.eq((SELECT tenant_id FROM streak_entries WHERE streak_id = streak_test.id('s1')),
                         streak_test.id('t1'), 'the entry belongs to tenant one');

  -- 20:00 CDT: only the unlogged tenant-two day gets a reminder, tagged to tenant two.
  PERFORM streak_test.run('2027-05-04 01:00+00');
  PERFORM streak_test.eq(streak_test.queued('s1', 'reminder', 'dual', '2027-05-03'), 0, 'no reminder for the logged tenant-one day');
  PERFORM streak_test.eq(streak_test.queued('s2', 'reminder', 'dual', '2027-05-03'), 1, 'reminder for the tenant-two day');
  PERFORM streak_test.eq((streak_test.outbox('s2', 'reminder', 'dual')).tenant_id, streak_test.id('t2'), 'the reminder is tagged to tenant two');

  r := streak_test.log('s2', 'dual', '2027-05-04 01:30+00');
  PERFORM streak_test.eq((SELECT tenant_id FROM streak_entries WHERE streak_id = streak_test.id('s2')),
                         streak_test.id('t2'), 'the entry belongs to tenant two');

  PERFORM streak_test.as_user(streak_test.id('dual'));
  PERFORM streak_test.eq((SELECT count(*)::int FROM streaks WHERE id IN (streak_test.id('s1'), streak_test.id('s2'))), 2,
                         'the two-tenant member sees both of their streaks');
  PERFORM streak_test.as_owner();
END $$;

-- RLS sweep across every streak table.
CREATE FUNCTION streak_test.visible(p_tenant UUID) RETURNS INTEGER LANGUAGE sql STABLE AS $$
  SELECT (SELECT count(*) FROM streaks              WHERE tenant_id = p_tenant)
       + (SELECT count(*) FROM streak_members       WHERE tenant_id = p_tenant)
       + (SELECT count(*) FROM streak_days          WHERE tenant_id = p_tenant)
       + (SELECT count(*) FROM streak_entries       WHERE tenant_id = p_tenant)
       + (SELECT count(*) FROM streak_milestones    WHERE tenant_id = p_tenant)
       + (SELECT count(*) FROM streak_nudges        WHERE tenant_id = p_tenant)
       + (SELECT count(*) FROM streak_email_outbox  WHERE tenant_id = p_tenant)
       + (SELECT count(*) FROM streak_inbound_emails WHERE tenant_id = p_tenant)
$$;
GRANT EXECUTE ON FUNCTION streak_test.visible(UUID) TO authenticated;

DO $$
BEGIN
  PERFORM streak_test.ok(streak_test.visible(streak_test.id('t1')) > 0 AND streak_test.visible(streak_test.id('t2')) > 0,
                         'both tenants have streak data (as owner)');

  PERFORM streak_test.as_user(streak_test.id('client'));
  PERFORM streak_test.eq(streak_test.visible(streak_test.id('t1')), 0, 'client_user sees nothing in any streak table of their tenant');
  PERFORM streak_test.eq(streak_test.visible(streak_test.id('t2')), 0, 'client_user sees nothing of another tenant');

  PERFORM streak_test.as_user(streak_test.id('admin2'));
  PERFORM streak_test.eq(streak_test.visible(streak_test.id('t1')), 0, 'another tenant''s admin sees nothing in any streak table');

  PERFORM streak_test.as_user(streak_test.id('admin'));
  PERFORM streak_test.eq((SELECT count(*)::int FROM streaks WHERE id = streak_test.id('s2')), 0,
                         'tenant-one admin cannot see the tenant-two streak of a shared member');
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_entries WHERE streak_id = streak_test.id('s2')), 0,
                         'nor its entries');
  PERFORM streak_test.as_owner();
END $$;

SELECT streak_test.throws($$ SELECT streak_test.as_admin('admin', '2027-05-04 02:00+00'),
                                    public.streak_remove_member((streak_test.member('s2', 'dual')).id) $$,
                          'Only an admin', 'tenant-one admin cannot remove the shared member from tenant two');
SELECT streak_test.throws($$ SELECT streak_test.as_admin('admin', '2027-05-04 02:00+00'),
                                    public.streak_set_status(streak_test.id('s2'), 'paused') $$,
                          'Only an admin', 'tenant-one admin cannot pause the tenant-two streak');

-- ============================================================================
-- F. Long and whitespace-only entries (on the tenant-one streak, May 4).
-- ============================================================================
DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.log('s1', 'dual', '2027-05-04 16:00+00', '<p>' || repeat('a', 99990) || '</p>');
  PERFORM streak_test.eq(r ->> 'period_date', '2027-05-04', 'a very long entry (just under the limit) is saved');
  PERFORM streak_test.eq((SELECT max(plain_text_length) FROM streak_entries WHERE streak_id = streak_test.id('s1')),
                         99990, 'its plain-text length is recorded');
END $$;

SELECT streak_test.throws($$ SELECT streak_test.log('s1', 'dual', '2027-05-04 16:05+00', '<p>' || repeat('a', 100000) || '</p>') $$,
                          'content_size', 'an entry over 100,000 characters is refused');
SELECT streak_test.throws($$ SELECT streak_test.log('s1', 'dual', '2027-05-04 16:05+00', '<p><br></p><p><br></p>') $$,
                          'Write something', 'empty paragraphs are rejected');
SELECT streak_test.throws($$ SELECT streak_test.log('s1', 'dual', '2027-05-04 16:05+00', E'<p>\t \n </p>') $$,
                          'Write something', 'tabs and newlines only are rejected');
SELECT streak_test.throws($$ SELECT streak_test.log('s1', 'dual', '2027-05-04 16:05+00', '<ul><li> </li></ul>') $$,
                          'Write something', 'an empty list is rejected');
SELECT streak_test.throws(
  $$ SELECT streak_test.at('2027-05-04 16:06+00'), streak_test.claims(streak_test.id('dual')),
            public.streak_update_entry((SELECT e.id FROM streak_entries e JOIN streak_days d ON d.id = e.streak_day_id
                                        WHERE e.streak_id = streak_test.id('s1') AND d.period_date = '2027-05-04'), '<p>&nbsp;</p>') $$,
  'Write something', 'editing an entry down to whitespace is rejected');

-- ============================================================================
-- G. Joining after vs before the reminder time (tenant-one streak, May 4 CDT).
-- ============================================================================
DO $$
BEGIN
  -- 19:00 CDT: before the 20:00 reminder.
  PERFORM streak_test.as_admin('admin', '2027-05-05 00:00+00');
  PERFORM public.streak_add_members(streak_test.id('s1'), ARRAY[streak_test.id('early')]);
  -- 21:30 CDT: after it.
  PERFORM streak_test.as_admin('admin', '2027-05-05 02:30+00');
  PERFORM public.streak_add_members(streak_test.id('s1'), ARRAY[streak_test.id('late')]);

  -- created_at is the real clock inside this transaction; set it to the test clock
  -- (the reminder rule compares it with the reminder time), as phase 6 does.
  SET LOCAL session_replication_role = replica;
  UPDATE streak_members SET created_at = '2027-05-05 00:00+00'
  WHERE streak_id = streak_test.id('s1') AND user_id = streak_test.id('early');
  UPDATE streak_members SET created_at = '2027-05-05 02:30+00'
  WHERE streak_id = streak_test.id('s1') AND user_id = streak_test.id('late');
  SET LOCAL session_replication_role = origin;
  PERFORM streak_test.ok((streak_test.day('s1', 'late', '2027-05-04')).id IS NOT NULL, 'late joiner starts on the day they were added');
  PERFORM streak_test.run('2027-05-05 02:35+00');
  PERFORM streak_test.eq(streak_test.queued('s1', 'reminder', 'early', '2027-05-04'), 1, 'joined before reminder time: reminder that day');
  PERFORM streak_test.eq(streak_test.queued('s1', 'reminder', 'late', '2027-05-04'), 0, 'joined after reminder time: no reminder that day');
  PERFORM streak_test.run('2027-05-05 05:00+00');   -- 00:00 CDT May 5
  PERFORM streak_test.eq(streak_test.queued('s1', 'last_call', 'late', '2027-05-04'), 1, 'late joiner still gets the last call');
  PERFORM streak_test.run('2027-05-06 01:00+00');   -- 20:00 CDT May 5
  PERFORM streak_test.eq(streak_test.queued('s1', 'reminder', 'late', '2027-05-05'), 1, 'late joiner gets the next day''s reminder');

  PERFORM streak_test.as_admin('admin', '2027-05-06 01:05+00');
  PERFORM public.streak_set_status(streak_test.id('s1'), 'archived');
  PERFORM streak_test.as_admin('admin2', '2027-05-06 01:05+00');
  PERFORM public.streak_set_status(streak_test.id('s2'), 'archived');
END $$;

-- ============================================================================
-- G2. Fall back, Sun Nov 7 2027 (25-hour day): 20:00 CST = 02:00 UTC Nov 8.
-- ============================================================================
DO $$
DECLARE d streak_days;
BEGIN
  PERFORM streak_test.as_admin('admin', '2027-11-06 18:00+00');
  INSERT INTO streak_test.ids VALUES ('dst2', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Fall back',
    p_member_user_ids => ARRAY[streak_test.id('d')]));
  PERFORM streak_test.log('dst2', 'd', '2027-11-06 18:30+00');

  PERFORM streak_test.run('2027-11-07 05:00+00');
  d := streak_test.day('dst2', 'd', '2027-11-07');
  PERFORM streak_test.eq(d.due_at - d.opens_at, INTERVAL '25 hours', 'fall-back day is 25 hours');

  PERFORM streak_test.run('2027-11-08 01:00+00');   -- 19:00 CST = 20:00 on the old (CDT) offset
  PERFORM streak_test.eq(streak_test.queued('dst2', 'reminder', 'd', '2027-11-07'), 0, 'fall-back day: not sent on the old (CDT) offset');
  PERFORM streak_test.run('2027-11-08 02:00+00');   -- 20:00 CST
  PERFORM streak_test.eq(streak_test.queued('dst2', 'reminder', 'd', '2027-11-07'), 1, 'fall-back day: reminder at 20:00 local (CST)');
  PERFORM streak_test.run('2027-11-08 05:55+00');
  PERFORM streak_test.eq(streak_test.queued('dst2', 'last_call', 'd', '2027-11-07'), 0, 'fall-back day: no last call an hour early');
  PERFORM streak_test.run('2027-11-08 06:00+00');   -- 00:00 CST Nov 8
  PERFORM streak_test.eq(streak_test.queued('dst2', 'last_call', 'd', '2027-11-07'), 1, 'fall-back day: last call at local midnight');
END $$;

DO $$ BEGIN RAISE NOTICE 'ALL STREAKS PHASE 8 TESTS PASSED'; END $$;
ROLLBACK;
