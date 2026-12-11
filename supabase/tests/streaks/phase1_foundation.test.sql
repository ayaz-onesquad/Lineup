-- ============================================================================
-- Streaks Phase 1 tests: day boundaries (incl. DST), attribution in grace,
-- counts, team threshold, milestones, entry rules and RLS by role/tenant.
--
-- Runs inside ONE transaction that is rolled back, so it leaves no data.
-- Local:     scripts/test-streaks-sql.sh
-- Supabase:  psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/streaks/phase1_foundation.test.sql
--            (only on a non-production project)
--
-- Every check prints "ok - <name>"; the first failure aborts with "FAIL - ...".
-- The clock is pinned with streaks.now (honoured for direct DB sessions only).
-- ============================================================================
\set ON_ERROR_STOP 1
SET client_min_messages = notice;

BEGIN;
SET LOCAL TIME ZONE 'UTC';

-- ----------------------------------------------------------------------------
-- Test helpers (dropped by the rollback)
-- ----------------------------------------------------------------------------
CREATE SCHEMA streak_test;
GRANT USAGE ON SCHEMA streak_test TO authenticated;

CREATE TABLE streak_test.ids (k TEXT PRIMARY KEY, v UUID NOT NULL);
GRANT SELECT, INSERT ON streak_test.ids TO authenticated;

CREATE FUNCTION streak_test.id(p_k TEXT) RETURNS UUID LANGUAGE sql STABLE AS
$$ SELECT v FROM streak_test.ids WHERE k = p_k $$;

CREATE FUNCTION streak_test.ok(p_cond BOOLEAN, p_name TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL - %', p_name; END IF;
  RAISE NOTICE 'ok - %', p_name;
END $$;

CREATE FUNCTION streak_test.eq(p_got ANYELEMENT, p_want ANYELEMENT, p_name TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION 'FAIL - % (got %, want %)', p_name, p_got, p_want;
  END IF;
  RAISE NOTICE 'ok - %', p_name;
END $$;

CREATE FUNCTION streak_test.throws(p_sql TEXT, p_pattern TEXT, p_name TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ~* p_pattern THEN
      RAISE NOTICE 'ok - % [%]', p_name, SQLERRM;
      RETURN;
    END IF;
    RAISE EXCEPTION 'FAIL - % (wrong error: %)', p_name, SQLERRM;
  END;
  RAISE EXCEPTION 'FAIL - % (no error raised)', p_name;
END $$;

-- Pin the clock.
CREATE FUNCTION streak_test.at(p_ts TIMESTAMPTZ) RETURNS VOID LANGUAGE sql AS
$$ SELECT set_config('streaks.now', p_ts::text, true); $$;

-- Act as a user for auth.uid() (role unchanged).
CREATE FUNCTION streak_test.claims(p_user UUID) RETURNS VOID LANGUAGE sql AS
$$ SELECT set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true); $$;

-- Switch to the API role so RLS and grants apply.
CREATE FUNCTION streak_test.as_user(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  PERFORM streak_test.claims(p_user);
  PERFORM set_config('role', 'authenticated', true);
END $$;

CREATE FUNCTION streak_test.as_owner() RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('role', 'none', true);
  PERFORM set_config('request.jwt.claims', '', true);
END $$;

-- What the scheduled job will do (Phase 2): open today's days, close overdue.
CREATE FUNCTION streak_test.tick(p_ts TIMESTAMPTZ) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  PERFORM streak_test.at(p_ts);
  PERFORM public.streak_ensure_all_days(p_ts);
  PERFORM public.streak_close_overdue_days(p_ts);
END $$;

-- Log an app entry as p_user at p_ts.
CREATE FUNCTION streak_test.log(
  p_user UUID, p_streak UUID, p_ts TIMESTAMPTZ,
  p_content TEXT DEFAULT '<p>Shipped the onboarding flow</p>', p_day UUID DEFAULT NULL
) RETURNS JSONB LANGUAGE plpgsql AS $$
BEGIN
  PERFORM streak_test.at(p_ts);
  PERFORM streak_test.claims(p_user);
  RETURN public.streak_log_entry(p_streak, p_content, p_day);
END $$;

CREATE FUNCTION streak_test.day(p_streak UUID, p_user UUID, p_date DATE) RETURNS streak_days LANGUAGE sql STABLE AS
$$ SELECT d.* FROM streak_days d WHERE d.streak_id = p_streak AND d.user_id = p_user
     AND d.period_date = p_date AND d.deleted_at IS NULL $$;

CREATE FUNCTION streak_test.member(p_streak UUID, p_user UUID) RETURNS streak_members LANGUAGE sql STABLE AS
$$ SELECT m.* FROM streak_members m WHERE m.streak_id = p_streak AND m.user_id = p_user
     ORDER BY m.created_at DESC LIMIT 1 $$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA streak_test TO authenticated;

-- ----------------------------------------------------------------------------
-- Fixtures: two tenants, every role
-- ----------------------------------------------------------------------------
INSERT INTO streak_test.ids VALUES
  ('t1', '10000000-0000-0000-0000-000000000001'),
  ('t2', '20000000-0000-0000-0000-000000000002'),
  ('a1', '00000000-0000-0000-0000-0000000000a1'),  -- org_admin T1, America/Chicago
  ('u1', '00000000-0000-0000-0000-0000000000b1'),  -- org_user  T1, America/Chicago
  ('u2', '00000000-0000-0000-0000-0000000000b2'),  -- org_user  T1, (UTC)
  ('u3', '00000000-0000-0000-0000-0000000000b3'),  -- org_user  T1, member of nothing
  ('u4', '00000000-0000-0000-0000-0000000000b4'),  -- org_user  T1, (UTC)
  ('c1', '00000000-0000-0000-0000-0000000000c1'),  -- client_user T1
  ('b1', '00000000-0000-0000-0000-0000000000d1');  -- org_admin T2

INSERT INTO tenants (id, name, slug) VALUES
  (streak_test.id('t1'), 'Streak Test Tenant One', 'streak-test-one-' || substr(md5(random()::text), 1, 8)),
  (streak_test.id('t2'), 'Streak Test Tenant Two', 'streak-test-two-' || substr(md5(random()::text), 1, 8));

INSERT INTO auth.users (id, email, raw_user_meta_data)
SELECT v, k || '@streaks.test', CASE WHEN k IN ('a1', 'u1') THEN '{"timezone":"America/Chicago"}'::jsonb ELSE '{}'::jsonb END
FROM streak_test.ids WHERE k NOT IN ('t1', 't2');

INSERT INTO tenant_users (tenant_id, user_id, role) VALUES
  (streak_test.id('t1'), streak_test.id('a1'), 'org_admin'),
  (streak_test.id('t1'), streak_test.id('u1'), 'org_user'),
  (streak_test.id('t1'), streak_test.id('u2'), 'org_user'),
  (streak_test.id('t1'), streak_test.id('u3'), 'org_user'),
  (streak_test.id('t1'), streak_test.id('u4'), 'org_user'),
  (streak_test.id('t1'), streak_test.id('c1'), 'client_user'),
  (streak_test.id('t2'), streak_test.id('b1'), 'org_admin');

INSERT INTO user_profiles (user_id, full_name, timezone)
SELECT v, upper(k) || ' Tester', CASE WHEN k IN ('a1', 'u1') THEN 'America/Chicago' END
FROM streak_test.ids WHERE k NOT IN ('t1', 't2');

-- ----------------------------------------------------------------------------
-- 0. Profile timezone validation
-- ----------------------------------------------------------------------------
SELECT streak_test.throws(
  format('UPDATE user_profiles SET timezone = %L WHERE user_id = %L', 'Mars/Olympus', streak_test.id('u2')),
  'Unknown timezone', 'invalid timezone rejected');
SELECT streak_test.eq(public.user_timezone(streak_test.id('u2')), 'UTC'::text, 'missing timezone falls back to UTC');

-- ----------------------------------------------------------------------------
-- 1. Create streaks at 2026-03-07 18:00Z (noon in Chicago, the day before DST)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  PERFORM streak_test.at('2026-03-07 18:00+00');
  PERFORM streak_test.claims(streak_test.id('a1'));

  INSERT INTO streak_test.ids VALUES ('s1', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Daily DriveCommand work',
    p_member_user_ids => ARRAY[streak_test.id('a1'), streak_test.id('u1')]));

  INSERT INTO streak_test.ids VALUES ('s2', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Team standup notes',
    p_member_user_ids => ARRAY[streak_test.id('u2'), streak_test.id('u4')]));

  INSERT INTO streak_test.ids VALUES ('s3', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Private reflections',
    p_member_user_ids => ARRAY[streak_test.id('a1'), streak_test.id('u1')],
    p_visibility => 'admins'));
END $$;

DO $$
DECLARE s streaks;
BEGIN
  SELECT * INTO s FROM streaks WHERE id = streak_test.id('s1');
  PERFORM streak_test.eq(s.grace_minutes, 360, 'default grace is 6 hours');
  PERFORM streak_test.eq(s.default_reminder_time, '20:00'::time, 'default reminder is 8 PM');
  PERFORM streak_test.eq(s.team_threshold_pct, 100, 'default team threshold is 100%');
  PERFORM streak_test.eq(s.start_date, '2026-03-07'::date, 'start date defaults to creator''s local today');
  PERFORM streak_test.ok(s.display_id IS NOT NULL, 'streak has a display_id');
  PERFORM streak_test.eq(
    (SELECT COUNT(*)::int FROM streak_days WHERE streak_id = s.id), 2,
    'creating a streak creates today''s day rows immediately');
END $$;

-- Day 2026-03-07 in Chicago (CST, UTC-6).
DO $$
DECLARE d streak_days;
BEGIN
  d := streak_test.day(streak_test.id('s1'), streak_test.id('a1'), '2026-03-07');
  PERFORM streak_test.eq(d.opens_at,  '2026-03-07 06:00+00'::timestamptz, 'opens_at = local midnight (CST)');
  PERFORM streak_test.eq(d.due_at,    '2026-03-08 06:00+00'::timestamptz, 'due_at = next local midnight');
  PERFORM streak_test.eq(d.closes_at, '2026-03-08 12:00+00'::timestamptz, 'closes_at = due_at + 6h grace');
END $$;

-- t0 entries
SELECT streak_test.log(streak_test.id('a1'), streak_test.id('s1'), '2026-03-07 18:00+00');
SELECT streak_test.log(streak_test.id('u2'), streak_test.id('s2'), '2026-03-07 18:00+00');
SELECT streak_test.log(streak_test.id('u4'), streak_test.id('s2'), '2026-03-07 18:00+00');
SELECT streak_test.log(streak_test.id('a1'), streak_test.id('s3'), '2026-03-07 18:00+00', '<p>Admin-only reflection</p>');

-- ----------------------------------------------------------------------------
-- 2. Attribution during grace (2026-03-08 08:00Z = 02:00 CST on Mar 8)
-- ----------------------------------------------------------------------------
SELECT streak_test.tick('2026-03-08 08:00+00');

DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.log(streak_test.id('u1'), streak_test.id('s1'), '2026-03-08 08:00+00');
  PERFORM streak_test.eq(r ->> 'period_date', '2026-03-07', 'note in grace goes to yesterday (still open)');

  r := streak_test.log(streak_test.id('u1'), streak_test.id('s1'), '2026-03-08 08:05+00');
  PERFORM streak_test.eq(r ->> 'period_date', '2026-03-08', 'once yesterday is done the next note goes to today');
END $$;

-- S2 (UTC members): U2 logs Mar 8, U4 does not.
SELECT streak_test.log(streak_test.id('u2'), streak_test.id('s2'), '2026-03-08 08:00+00');
SELECT streak_test.log(streak_test.id('a1'), streak_test.id('s1'), '2026-03-08 18:00+00');

-- DST: 2026-03-08 is 23 hours long in Chicago.
DO $$
DECLARE d streak_days;
BEGIN
  d := streak_test.day(streak_test.id('s1'), streak_test.id('a1'), '2026-03-08');
  PERFORM streak_test.eq(d.opens_at, '2026-03-08 06:00+00'::timestamptz, 'DST day opens at CST midnight');
  PERFORM streak_test.eq(d.due_at,   '2026-03-09 05:00+00'::timestamptz, 'DST day ends at CDT midnight');
  PERFORM streak_test.eq(d.due_at - d.opens_at, interval '23 hours', 'spring-forward day is 23 hours');
END $$;

-- Fall back: 2026-11-01 is 25 hours long (checked, then undone).
SAVEPOINT dst_fall;
DO $$
DECLARE v UUID; d streak_days;
BEGIN
  v := public.streak_ensure_day((streak_test.member(streak_test.id('s1'), streak_test.id('a1'))).id, '2026-11-01');
  SELECT * INTO d FROM streak_days WHERE id = v;
  PERFORM streak_test.eq(d.due_at - d.opens_at, interval '25 hours', 'fall-back day is 25 hours');
  PERFORM streak_test.eq(public.streak_ensure_day((streak_test.member(streak_test.id('s1'), streak_test.id('a1'))).id, '2026-11-01'),
                         v, 'ensure_day is idempotent');
END $$;
ROLLBACK TO SAVEPOINT dst_fall;

-- ----------------------------------------------------------------------------
-- 3. Team threshold (S2: U2 + U4, both UTC)
-- ----------------------------------------------------------------------------
SELECT streak_test.tick('2026-03-09 07:00+00');   -- Mar 8 UTC closed at 06:00Z

DO $$
DECLARE s streaks;
BEGIN
  PERFORM streak_test.eq((streak_test.day(streak_test.id('s2'), streak_test.id('u4'), '2026-03-08')).status::text,
                         'missed', 'day with no entry is missed after closes_at');
  SELECT * INTO s FROM streaks WHERE id = streak_test.id('s2');
  PERFORM streak_test.eq(s.team_current_count, 0, 'team count resets when a closed day is below 100%');
  PERFORM streak_test.eq(s.team_best_count, 1, 'team best count holds');
  PERFORM streak_test.eq((streak_test.member(streak_test.id('s2'), streak_test.id('u2'))).current_count, 2,
                         'member who logged keeps their own count');
END $$;

-- org_user who did not create S2 cannot edit it (RLS: 0 rows).
SELECT streak_test.as_user(streak_test.id('u2'));
UPDATE streaks SET title = 'Hijacked' WHERE id = streak_test.id('s2');
SELECT streak_test.as_owner();
SELECT streak_test.eq((SELECT title FROM streaks WHERE id = streak_test.id('s2'))::text, 'Team standup notes',
                      'org_user cannot edit a streak they did not create');

-- Admin lowers the threshold to 50%: Mar 8 (1 of 2) now qualifies.
SELECT streak_test.as_user(streak_test.id('a1'));
UPDATE streaks SET team_threshold_pct = 50 WHERE id = streak_test.id('s2');
SELECT streak_test.as_owner();
SELECT streak_test.eq((SELECT team_current_count FROM streaks WHERE id = streak_test.id('s2')), 2,
                      'team count at 50% threshold counts a half-logged day');
SELECT streak_test.as_user(streak_test.id('u2'));
SELECT streak_test.throws(
  format('UPDATE streaks SET team_current_count = 99 WHERE id = %L', streak_test.id('s2')),
  'permission denied', 'counts cannot be written by app users');
SELECT streak_test.as_owner();

-- ----------------------------------------------------------------------------
-- 4. Counts, milestone at 3, miss + restore
-- ----------------------------------------------------------------------------
SELECT streak_test.log(streak_test.id('a1'), streak_test.id('s1'), '2026-03-09 18:00+00');

DO $$
BEGIN
  PERFORM streak_test.eq((streak_test.member(streak_test.id('s1'), streak_test.id('a1'))).current_count, 3, 'three days in a row = 3');
  PERFORM streak_test.ok(EXISTS (
    SELECT 1 FROM streak_milestones WHERE streak_id = streak_test.id('s1')
      AND user_id = streak_test.id('a1') AND milestone_value = 3), 'milestone 3 awarded');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM user_notifications
    WHERE user_id = streak_test.id('u1') AND type = 'streak_milestone'), 1,
    'teammate notified of the milestone (members visibility)');
END $$;

SELECT streak_test.tick('2026-03-10 12:00+00');   -- U1's Mar 9 closed at 11:00Z with no entry

DO $$
DECLARE m streak_members;
BEGIN
  m := streak_test.member(streak_test.id('s1'), streak_test.id('u1'));
  PERFORM streak_test.eq(m.current_count, 0, 'a missed day resets the count to 0');
  PERFORM streak_test.eq(m.best_count, 2, 'best count holds after a miss');
END $$;

SELECT streak_test.claims(streak_test.id('u1'));
SELECT streak_test.throws(
  format('SELECT public.streak_log_entry(%L, %L, %L)', streak_test.id('s1'), '<p>late</p>',
         (streak_test.day(streak_test.id('s1'), streak_test.id('u1'), '2026-03-09')).id),
  'closed', 'cannot log into a closed day (database enforced)');
SELECT streak_test.throws(
  format('SELECT public.streak_restore_day(%L, %L)',
         (streak_test.day(streak_test.id('s1'), streak_test.id('u1'), '2026-03-09')).id, 'please'),
  'Only an admin', 'org_user cannot restore days');

SELECT streak_test.claims(streak_test.id('a1'));
SELECT streak_test.throws(
  format('SELECT public.streak_restore_day(%L, %L)',
         (streak_test.day(streak_test.id('s1'), streak_test.id('u1'), '2026-03-09')).id, '  '),
  'reason is required', 'restore requires a reason');
SELECT public.streak_restore_day((streak_test.day(streak_test.id('s1'), streak_test.id('u1'), '2026-03-09')).id,
                                 'Reminder email outage');

DO $$
DECLARE m streak_members; d streak_days;
BEGIN
  d := streak_test.day(streak_test.id('s1'), streak_test.id('u1'), '2026-03-09');
  PERFORM streak_test.eq(d.status::text, 'restored', 'restored day is marked restored');
  PERFORM streak_test.eq(d.restored_by, streak_test.id('a1'), 'restore records who did it');
  m := streak_test.member(streak_test.id('s1'), streak_test.id('u1'));
  PERFORM streak_test.eq(m.current_count, 3, 'restore recalculates the count');
  PERFORM streak_test.ok(EXISTS (SELECT 1 FROM streak_milestones WHERE member_id = m.id AND milestone_value = 3),
                         'restore can earn a milestone');
END $$;

-- ----------------------------------------------------------------------------
-- 5. Milestone at 7, then a miss: milestones are permanent
-- ----------------------------------------------------------------------------
SELECT streak_test.tick('2026-03-10 18:00+00');
SELECT streak_test.log(streak_test.id('a1'), streak_test.id('s1'), '2026-03-10 18:00+00');
SELECT streak_test.tick('2026-03-11 18:00+00');
SELECT streak_test.log(streak_test.id('a1'), streak_test.id('s1'), '2026-03-11 18:00+00');
SELECT streak_test.tick('2026-03-12 18:00+00');
SELECT streak_test.log(streak_test.id('a1'), streak_test.id('s1'), '2026-03-12 18:00+00');
SELECT streak_test.tick('2026-03-13 18:00+00');
SELECT streak_test.log(streak_test.id('a1'), streak_test.id('s1'), '2026-03-13 18:00+00');

DO $$
BEGIN
  PERFORM streak_test.eq((streak_test.member(streak_test.id('s1'), streak_test.id('a1'))).current_count, 7, 'seven days = 7');
  PERFORM streak_test.eq((SELECT array_agg(milestone_value ORDER BY milestone_value) FROM streak_milestones
                          WHERE streak_id = streak_test.id('s1') AND user_id = streak_test.id('a1')),
                         ARRAY[3, 7], 'milestones 3 and 7 awarded once each');
END $$;

-- Idempotency: running the job twice changes nothing.
SELECT streak_test.tick('2026-03-15 12:00+00');   -- A1 skipped Mar 14
CREATE FUNCTION streak_test.fingerprint() RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT md5(
    (SELECT string_agg(d.id::text || d.status || COALESCE(d.deleted_at::text, ''), ',' ORDER BY d.id) FROM streak_days d)
    || (SELECT string_agg(m.id::text || m.current_count || '/' || m.best_count, ',' ORDER BY m.id) FROM streak_members m)
    || (SELECT string_agg(s.id::text || s.team_current_count || '/' || s.team_best_count, ',' ORDER BY s.id) FROM streaks s)
    || (SELECT COUNT(*) FROM streak_milestones)::text
    || (SELECT COUNT(*) FROM user_notifications)::text
  )
$$;
CREATE TEMP TABLE snap AS SELECT streak_test.fingerprint() AS fp;
SELECT streak_test.tick('2026-03-15 12:00+00');
SELECT streak_test.ok((SELECT fp FROM snap) = streak_test.fingerprint(),
  'running the job twice in a row changes nothing');

DO $$
DECLARE m streak_members;
BEGIN
  m := streak_test.member(streak_test.id('s1'), streak_test.id('a1'));
  PERFORM streak_test.eq(m.current_count, 0, 'missing Mar 14 resets to 0');
  PERFORM streak_test.eq(m.best_count, 7, 'best stays 7');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_milestones WHERE member_id = m.id), 2,
                         'earned milestones are permanent after a break');
END $$;

SELECT streak_test.log(streak_test.id('a1'), streak_test.id('s1'), '2026-03-15 18:00+00');
SELECT streak_test.eq((streak_test.member(streak_test.id('s1'), streak_test.id('a1'))).current_count, 1, 'count restarts at 1');

-- ----------------------------------------------------------------------------
-- 6. Entry rules: edit/delete until close, whitespace, minimum length
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_entry UUID;
  v_day   streak_days;
  r       JSONB;
BEGIN
  PERFORM streak_test.at('2026-03-15 18:30+00');
  PERFORM streak_test.claims(streak_test.id('a1'));
  v_day := streak_test.day(streak_test.id('s1'), streak_test.id('a1'), '2026-03-15');
  SELECT id INTO v_entry FROM streak_entries WHERE streak_day_id = v_day.id;

  PERFORM public.streak_update_entry(v_entry, '<p>Shipped the onboarding flow and fixed two bugs</p>');
  PERFORM streak_test.ok((SELECT edited_at IS NOT NULL FROM streak_entries WHERE id = v_entry), 'author can edit before close');

  PERFORM public.streak_delete_entry(v_entry);
  PERFORM streak_test.eq((streak_test.day(streak_test.id('s1'), streak_test.id('a1'), '2026-03-15')).status::text, 'open',
                         'deleting the last entry returns the day to open');
  PERFORM streak_test.eq((streak_test.member(streak_test.id('s1'), streak_test.id('a1'))).current_count, 0,
                         'count follows the re-opened day');

  r := streak_test.log(streak_test.id('a1'), streak_test.id('s1'), '2026-03-15 18:31+00', '<p>Logged again</p>');
  r := streak_test.log(streak_test.id('a1'), streak_test.id('s1'), '2026-03-15 18:32+00', '<p>And one more thing</p>');
  PERFORM streak_test.eq(r ->> 'period_date', '2026-03-15', 'extra entry goes to today');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_entries WHERE streak_day_id = v_day.id AND deleted_at IS NULL), 2,
                         'a day can hold several entries');
  PERFORM streak_test.eq((streak_test.member(streak_test.id('s1'), streak_test.id('a1'))).current_count, 1,
                         'extra entries do not change the count');
END $$;

SELECT streak_test.at('2026-03-15 18:40+00');
SELECT streak_test.claims(streak_test.id('a1'));
SELECT streak_test.throws(
  format('SELECT public.streak_log_entry(%L, %L)', streak_test.id('s1'), '<p>&nbsp; </p><p>  </p>'),
  'Write something', 'whitespace-only entry rejected');
SELECT streak_test.throws(
  format('SELECT public.streak_update_entry(%L, %L)',
         (SELECT id FROM streak_entries WHERE streak_day_id = (streak_test.day(streak_test.id('s1'), streak_test.id('a1'), '2026-03-13')).id LIMIT 1),
         '<p>rewrite history</p>'),
  'closed', 'entries are locked after the day closes (edit)');
SELECT streak_test.throws(
  format('SELECT public.streak_delete_entry(%L)',
         (SELECT id FROM streak_entries WHERE streak_day_id = (streak_test.day(streak_test.id('s1'), streak_test.id('a1'), '2026-03-13')).id LIMIT 1)),
  'closed', 'entries are locked after the day closes (delete)');

SELECT streak_test.claims(streak_test.id('u1'));
SELECT streak_test.throws(
  format('SELECT public.streak_update_entry(%L, %L)',
         (SELECT id FROM streak_entries WHERE streak_day_id = (streak_test.day(streak_test.id('s1'), streak_test.id('a1'), '2026-03-15')).id LIMIT 1),
         '<p>not mine</p>'),
  'only edit your own', 'nobody can edit another member''s entry');

SELECT streak_test.as_user(streak_test.id('a1'));
UPDATE streaks SET min_entry_chars = 20 WHERE id = streak_test.id('s3');
SELECT streak_test.as_owner();
SELECT streak_test.claims(streak_test.id('a1'));
SELECT streak_test.throws(
  format('SELECT public.streak_log_entry(%L, %L)', streak_test.id('s3'), '<p><strong>short</strong></p>'),
  'at least 20 characters', 'minimum length enforced on plain text');
SELECT streak_test.eq(public.streak_plain_text('<p>Hello&nbsp;<b>world</b></p><p>again</p>'), 'Hello world again'::text,
                      'plain text strips tags and collapses whitespace');

-- ----------------------------------------------------------------------------
-- 7. RLS by role and tenant (clock: 2026-03-15 19:00Z)
-- ----------------------------------------------------------------------------
SELECT streak_test.tick('2026-03-15 19:00+00');
SELECT streak_test.log(streak_test.id('u1'), streak_test.id('s3'), '2026-03-15 19:00+00', '<p>U1 private reflection here</p>');
INSERT INTO streak_test.ids VALUES
  ('a1_day_s1', (streak_test.day(streak_test.id('s1'), streak_test.id('a1'), '2026-03-15')).id),
  ('u1_day_s1', (streak_test.day(streak_test.id('s1'), streak_test.id('u1'), '2026-03-15')).id),
  ('u1_day_s1_closed', (streak_test.day(streak_test.id('s1'), streak_test.id('u1'), '2026-03-09')).id);

-- 7.1 org_user member (U1)
SELECT streak_test.as_user(streak_test.id('u1'));
DO $$
BEGIN
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streaks), 2, 'org_user sees only streaks they belong to');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_members WHERE streak_id = streak_test.id('s1')), 2,
                         'member sees the member list');
  PERFORM streak_test.ok((SELECT COUNT(*) FROM streak_entries WHERE streak_id = streak_test.id('s1')
                          AND user_id = streak_test.id('a1')) > 0, 'members visibility: teammate entries readable');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_entries WHERE streak_id = streak_test.id('s3')
                          AND user_id = streak_test.id('a1')), 0, 'admins visibility: teammate entries hidden');
  PERFORM streak_test.ok((SELECT COUNT(*) FROM streak_entries WHERE streak_id = streak_test.id('s3')
                          AND user_id = streak_test.id('u1')) > 0, 'admins visibility: own entries readable');
  PERFORM streak_test.ok((SELECT COUNT(*) FROM streak_days WHERE streak_id = streak_test.id('s3')
                          AND user_id = streak_test.id('a1')) > 0, 'admins visibility: teammate day status still visible');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_milestones WHERE user_id = streak_test.id('a1')
                          AND streak_id = streak_test.id('s1')), 2, 'member sees teammate milestones');
END $$;

SELECT streak_test.throws(
  format('UPDATE streak_members SET current_count = 99 WHERE streak_id = %L', streak_test.id('s1')),
  'permission denied', 'member cannot write counts');
SELECT streak_test.throws(
  format('UPDATE streak_days SET status = %L WHERE id = %L', 'completed', streak_test.id('u1_day_s1_closed')),
  'permission denied', 'member cannot write day status');
SELECT streak_test.throws(
  format('INSERT INTO streak_entries (tenant_id, streak_day_id, streak_id, user_id, content) VALUES (%L, %L, %L, %L, %L)',
         streak_test.id('t1'), streak_test.id('a1_day_s1'), streak_test.id('s1'), streak_test.id('u1'), '<p>sneaky</p>'),
  'row-level security|your own day', 'cannot insert into someone else''s day');
SELECT streak_test.throws(
  format('INSERT INTO streak_entries (tenant_id, streak_day_id, streak_id, user_id, content) VALUES (%L, %L, %L, %L, %L)',
         streak_test.id('t1'), streak_test.id('u1_day_s1_closed'), streak_test.id('s1'), streak_test.id('u1'), '<p>late</p>'),
  'row-level security|closed', 'cannot insert into own closed day');
-- Prove the RLS policy alone blocks both, with the validation trigger off.
SELECT streak_test.as_owner();
SAVEPOINT rls_only;
ALTER TABLE streak_entries DISABLE TRIGGER streak_entries_before_write;
SELECT streak_test.as_user(streak_test.id('u1'));
SELECT streak_test.throws(
  format('INSERT INTO streak_entries (tenant_id, streak_day_id, streak_id, user_id, content) VALUES (%L, %L, %L, %L, %L)',
         streak_test.id('t1'), streak_test.id('a1_day_s1'), streak_test.id('s1'), streak_test.id('u1'), '<p>sneaky</p>'),
  'row-level security', 'RLS alone: cannot insert into someone else''s day');
SELECT streak_test.throws(
  format('INSERT INTO streak_entries (tenant_id, streak_day_id, streak_id, user_id, content) VALUES (%L, %L, %L, %L, %L)',
         streak_test.id('t1'), streak_test.id('u1_day_s1_closed'), streak_test.id('s1'), streak_test.id('u1'), '<p>late</p>'),
  'row-level security', 'RLS alone: cannot insert into own closed day');
SELECT streak_test.as_owner();
ROLLBACK TO SAVEPOINT rls_only;
SELECT streak_test.as_user(streak_test.id('u1'));

INSERT INTO streak_entries (tenant_id, streak_day_id, streak_id, user_id, content)
VALUES (streak_test.id('t1'), streak_test.id('u1_day_s1'), streak_test.id('s1'), streak_test.id('u1'), '<p>Direct insert into my open day</p>');
SELECT streak_test.eq((SELECT status FROM streak_days WHERE id = streak_test.id('u1_day_s1'))::text, 'completed',
                      'direct insert into own open day completes it');

UPDATE streak_members SET reminders_enabled = FALSE
WHERE streak_id = streak_test.id('s1') AND user_id = streak_test.id('u1');
SELECT streak_test.eq((SELECT reminders_enabled FROM streak_members WHERE streak_id = streak_test.id('s1')
                       AND user_id = streak_test.id('u1') AND removed_at IS NULL), FALSE,
                      'member can change their own reminder preference');

SELECT streak_test.throws(
  format('SELECT public.streak_create(p_tenant_id => %L, p_title => %L, p_member_user_ids => ARRAY[%L, %L]::uuid[])',
         streak_test.id('t1'), 'Team via org_user', streak_test.id('u1'), streak_test.id('u2')),
  'only create streaks for yourself', 'org_user cannot create a streak with other members');
DO $$
BEGIN
  INSERT INTO streak_test.ids VALUES ('s_u1', public.streak_create(p_tenant_id => streak_test.id('t1'), p_title => 'My reading'));
END $$;
UPDATE streaks SET title = 'My reading log' WHERE id = streak_test.id('s_u1');
SELECT streak_test.eq((SELECT title FROM streaks WHERE id = streak_test.id('s_u1'))::text, 'My reading log',
                      'org_user can create and edit their own streak');
SELECT streak_test.throws(
  format('SELECT public.streak_set_status(%L, %L)', streak_test.id('s_u1'), 'paused'),
  'Only an admin', 'org_user cannot pause');
SELECT streak_test.as_owner();

-- 7.2 org_user non-member (U3)
SELECT streak_test.as_user(streak_test.id('u3'));
DO $$
BEGIN
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streaks), 0, 'non-member org_user sees no streaks');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_days), 0, 'non-member org_user sees no days');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_entries), 0, 'non-member org_user sees no entries');
END $$;
SELECT streak_test.as_owner();

-- 7.3 client_user (C1)
SELECT streak_test.as_user(streak_test.id('c1'));
DO $$
BEGIN
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streaks) + (SELECT COUNT(*)::int FROM streak_members)
                       + (SELECT COUNT(*)::int FROM streak_days) + (SELECT COUNT(*)::int FROM streak_entries)
                       + (SELECT COUNT(*)::int FROM streak_milestones) + (SELECT COUNT(*)::int FROM streak_nudges),
                         0, 'client_user sees no streak data at all');
END $$;
SELECT streak_test.throws(
  format('SELECT public.streak_create(p_tenant_id => %L, p_title => %L)', streak_test.id('t1'), 'Portal streak'),
  'Not allowed', 'client_user cannot create streaks');
SELECT streak_test.throws(
  format('SELECT public.streak_add_member_internal(%L, %L, now())', streak_test.id('s1'), streak_test.id('c1')),
  'permission denied', 'internal functions are not callable by app users');
SELECT streak_test.as_owner();

-- Supabase-style default privileges must not leak internal functions.
DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.streak_ensure_day(uuid,date)',
    'public.streak_ensure_member_days(uuid,timestamptz)',
    'public.streak_ensure_all_days(timestamptz,uuid)',
    'public.streak_resolve_entry_day(uuid,timestamptz)',
    'public.streak_award_milestones(uuid,uuid,integer,date)',
    'public.streak_recalc_member(uuid,timestamptz)',
    'public.streak_recalc_team(uuid,timestamptz)',
    'public.streak_recalc_streak(uuid,timestamptz)',
    'public.streak_close_overdue_days(timestamptz,uuid)',
    'public.streak_add_member_internal(uuid,uuid,timestamptz)',
    'public.create_user_notification(uuid,uuid,text,text,text,text,text,uuid,jsonb,uuid)'
  ] LOOP
    PERFORM streak_test.ok(NOT has_function_privilege('authenticated', f, 'EXECUTE')
                           AND NOT has_function_privilege('anon', f, 'EXECUTE'),
                           'not executable by app roles: ' || f);
  END LOOP;
  PERFORM streak_test.ok(NOT has_function_privilege('anon', 'public.streak_log_entry(uuid,text,uuid)', 'EXECUTE'),
                         'RPCs are not executable by anon');
  PERFORM streak_test.ok(NOT has_table_privilege('anon', 'public.streak_entries', 'SELECT'),
                         'streak tables are not readable by anon');
END $$;

SELECT streak_test.claims(streak_test.id('a1'));
SELECT streak_test.throws(
  format('SELECT public.streak_add_members(%L, ARRAY[%L]::uuid[])', streak_test.id('s1'), streak_test.id('c1')),
  'Only internal team members', 'client_user cannot be added as a member');

-- 7.4 other tenant's admin (B1)
SELECT streak_test.as_user(streak_test.id('b1'));
DO $$
BEGIN
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streaks) + (SELECT COUNT(*)::int FROM streak_days)
                       + (SELECT COUNT(*)::int FROM streak_entries) + (SELECT COUNT(*)::int FROM user_notifications),
                         0, 'other tenant''s admin sees nothing');
END $$;
SELECT streak_test.throws(
  format('SELECT public.streak_log_entry(%L, %L)', streak_test.id('s1'), '<p>cross tenant</p>'),
  'not a member', 'cross-tenant user cannot log');
SELECT streak_test.throws(
  format('SELECT public.streak_add_members(%L, ARRAY[%L]::uuid[])', streak_test.id('s1'), streak_test.id('b1')),
  'Only an admin', 'cross-tenant admin cannot manage members');
SELECT streak_test.as_owner();

-- 7.5 org_admin (A1)
SELECT streak_test.as_user(streak_test.id('a1'));
DO $$
BEGIN
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streaks), 4, 'org_admin sees every streak in the tenant');
  PERFORM streak_test.ok((SELECT COUNT(*) FROM streak_entries WHERE streak_id = streak_test.id('s3')
                          AND user_id = streak_test.id('u1')) > 0, 'org_admin reads entries regardless of visibility');
  PERFORM streak_test.ok((SELECT COUNT(*) FROM streak_entries WHERE streak_id = streak_test.id('s_u1')) = 0
                         AND (SELECT COUNT(*) FROM streak_days WHERE streak_id = streak_test.id('s_u1')) = 1,
                         'org_admin sees an org_user''s personal streak');
END $$;
SELECT streak_test.as_owner();

-- ----------------------------------------------------------------------------
-- 8. Nudges (Mar 16 15:00Z = 10:00 CDT, A1 has not logged)
-- ----------------------------------------------------------------------------
SELECT streak_test.tick('2026-03-16 15:00+00');
SELECT streak_test.claims(streak_test.id('u1'));
SELECT public.streak_send_nudge(streak_test.id('s1'), streak_test.id('a1'));
SELECT streak_test.throws(format('SELECT public.streak_send_nudge(%L, %L)', streak_test.id('s1'), streak_test.id('a1')),
                          'already nudged', 'one nudge per sender per recipient per day');
SELECT streak_test.throws(format('SELECT public.streak_send_nudge(%L, %L)', streak_test.id('s1'), streak_test.id('u1')),
                          'cannot nudge yourself', 'cannot nudge yourself');
SELECT streak_test.throws(format('SELECT public.streak_send_nudge(%L, %L)', streak_test.id('s3'), streak_test.id('a1')),
                          'only available when members', 'no nudges in admins visibility');

SELECT streak_test.as_user(streak_test.id('u1'));
SELECT streak_test.eq((SELECT COUNT(*)::int FROM user_notifications WHERE type = 'streak_nudge'), 0,
                      'sender cannot read the recipient''s notifications');
SELECT streak_test.as_user(streak_test.id('a1'));
SELECT streak_test.eq((SELECT COUNT(*)::int FROM user_notifications WHERE type = 'streak_nudge'), 1,
                      'recipient gets an in-app nudge notification');
SELECT streak_test.eq(public.mark_all_notifications_read() >= 1, TRUE, 'recipient can mark notifications read');
SELECT streak_test.as_owner();

-- ----------------------------------------------------------------------------
-- 9. Pause / resume / remove
-- ----------------------------------------------------------------------------
SELECT streak_test.claims(streak_test.id('a1'));
SELECT streak_test.at('2026-03-16 15:30+00');
SELECT public.streak_set_status(streak_test.id('s1'), 'paused');
SELECT streak_test.tick('2026-03-17 18:00+00');
SELECT streak_test.eq((SELECT COUNT(*)::int FROM streak_days WHERE streak_id = streak_test.id('s1')
                       AND period_date >= '2026-03-16' AND deleted_at IS NULL), 0,
                      'a paused streak creates no new days');
SELECT streak_test.claims(streak_test.id('a1'));
SELECT streak_test.throws(format('SELECT public.streak_log_entry(%L, %L)', streak_test.id('s1'), '<p>while paused</p>'),
                          'no open day|paused', 'cannot log while paused');

SELECT streak_test.at('2026-03-18 15:00+00');
SELECT public.streak_set_status(streak_test.id('s1'), 'active');
DO $$
BEGIN
  PERFORM streak_test.ok(streak_test.day(streak_test.id('s1'), streak_test.id('a1'), '2026-03-17') IS NULL
                         AND (streak_test.day(streak_test.id('s1'), streak_test.id('a1'), '2026-03-18')).status = 'open',
                         'resume starts at today and never back-fills paused dates');
  PERFORM streak_test.eq((streak_test.member(streak_test.id('s1'), streak_test.id('a1'))).current_count, 1,
                         'pause froze the count');
END $$;

SELECT public.streak_remove_member((streak_test.member(streak_test.id('s1'), streak_test.id('u1'))).id);
SELECT streak_test.eq((SELECT COUNT(*)::int FROM streak_days WHERE streak_id = streak_test.id('s1')
                       AND user_id = streak_test.id('u1') AND period_date = '2026-03-18' AND deleted_at IS NULL), 0,
                      'removed member''s open day is withdrawn');
SELECT streak_test.claims(streak_test.id('u1'));
SELECT streak_test.throws(format('SELECT public.streak_log_entry(%L, %L)', streak_test.id('s1'), '<p>after removal</p>'),
                          'not a member', 'removed member cannot log');
SELECT streak_test.as_user(streak_test.id('u1'));
SELECT streak_test.ok((SELECT COUNT(*) FROM streak_days WHERE streak_id = streak_test.id('s1') AND user_id = streak_test.id('u1')) > 0,
                      'removed member keeps read access to their history');
SELECT streak_test.as_owner();

DO $$ BEGIN RAISE NOTICE 'ALL STREAKS PHASE 1 TESTS PASSED'; END $$;

ROLLBACK;
