-- ============================================================================
-- Streaks Phase 4 tests: the check-in paths the log dialog and dashboard card
-- use. Explicit day choice during grace (switch to today), the milestone
-- celebration round trip (log returns it, only the owner can mark it seen),
-- day ownership, and the reads the card makes under RLS.
-- One transaction, rolled back. Chicago (CDT, UTC-5), default 6h grace.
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
CREATE FUNCTION streak_test.log(p_user UUID, p_ts TIMESTAMPTZ, p_day UUID DEFAULT NULL) RETURNS JSONB LANGUAGE plpgsql AS $$
BEGIN
  PERFORM streak_test.at(p_ts);
  PERFORM streak_test.claims(p_user);
  RETURN public.streak_log_entry(streak_test.id('s'), '<p>Worked on DriveCommand</p>', p_day);
END $$;
CREATE FUNCTION streak_test.day_id(p_user UUID, p_date DATE) RETURNS UUID LANGUAGE sql STABLE AS
$$ SELECT id FROM streak_days WHERE streak_id = streak_test.id('s') AND user_id = p_user AND period_date = p_date AND deleted_at IS NULL $$;
CREATE FUNCTION streak_test.status(p_user UUID, p_date DATE) RETURNS TEXT LANGUAGE sql STABLE AS
$$ SELECT status FROM streak_days WHERE streak_id = streak_test.id('s') AND user_id = p_user AND period_date = p_date AND deleted_at IS NULL $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA streak_test TO authenticated;

-- Fixtures ----------------------------------------------------------------------
INSERT INTO streak_test.ids VALUES
  ('t1',    '40000000-0000-0000-0000-000000000004'),
  ('admin', '00000000-0000-0000-0000-0000000004a1'),
  ('m',     '00000000-0000-0000-0000-0000000004b1'),   -- the member under test
  ('m2',    '00000000-0000-0000-0000-0000000004b2');   -- a teammate
INSERT INTO tenants (id, name, slug) VALUES
  (streak_test.id('t1'), 'Check-in Test Tenant', 'streak-checkin-' || substr(md5(random()::text), 1, 8));
INSERT INTO auth.users (id, email) SELECT v, k || '@checkin.test' FROM streak_test.ids WHERE k <> 't1';
INSERT INTO tenant_users (tenant_id, user_id, role) VALUES
  (streak_test.id('t1'), streak_test.id('admin'), 'org_admin'),
  (streak_test.id('t1'), streak_test.id('m'), 'org_user'),
  (streak_test.id('t1'), streak_test.id('m2'), 'org_user');
INSERT INTO user_profiles (user_id, full_name, timezone)
SELECT v, upper(k) || ' Tester', 'America/Chicago' FROM streak_test.ids WHERE k <> 't1';

DO $$
BEGIN
  PERFORM streak_test.at('2026-06-01 15:00+00');
  PERFORM streak_test.claims(streak_test.id('admin'));
  INSERT INTO streak_test.ids VALUES ('s', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Daily DriveCommand work',
    p_member_user_ids => ARRAY[streak_test.id('m'), streak_test.id('m2')]));
END $$;

-- 1. Three days in a row: the log result carries the 3-day milestone -------------
DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.log(streak_test.id('m'), '2026-06-01 16:00+00');
  PERFORM streak_test.eq(r ->> 'day_status', 'completed', 'first note completes the day');
  PERFORM streak_test.eq((r ->> 'current_count')::int, 1, 'log returns the updated count');
  PERFORM streak_test.eq(jsonb_array_length(r -> 'uncelebrated_milestones'), 0, 'no milestone after 1 day');

  r := streak_test.log(streak_test.id('m'), '2026-06-02 15:00+00');
  r := streak_test.log(streak_test.id('m'), '2026-06-03 15:00+00');
  PERFORM streak_test.eq((r ->> 'current_count')::int, 3, 'count is 3 after three days');
  PERFORM streak_test.eq((r -> 'uncelebrated_milestones' -> 0 ->> 'value')::int, 3,
                         'log result includes the 3-day milestone to celebrate');
  INSERT INTO streak_test.ids VALUES ('ms3', (r -> 'uncelebrated_milestones' -> 0 ->> 'id')::uuid);
END $$;

-- 2. Celebration round trip ------------------------------------------------------
DO $$
BEGIN
  -- The global celebration query, as the member under RLS.
  PERFORM streak_test.as_user(streak_test.id('m'));
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_milestones
                          WHERE user_id = streak_test.id('m') AND celebrated_at IS NULL), 1,
                         'member can read their uncelebrated milestone');
  PERFORM streak_test.as_owner();

  PERFORM streak_test.claims(streak_test.id('m2'));
  PERFORM streak_test.eq(public.streak_mark_milestones_celebrated(ARRAY[streak_test.id('ms3')]), 0,
                         'a teammate cannot mark someone else''s milestone as seen');
  PERFORM streak_test.claims(streak_test.id('m'));
  PERFORM streak_test.eq(public.streak_mark_milestones_celebrated(ARRAY[streak_test.id('ms3')]), 1,
                         'the member marks their milestone as seen');
  PERFORM streak_test.eq(public.streak_mark_milestones_celebrated(ARRAY[streak_test.id('ms3')]), 0,
                         'marking again is a no-op');
  PERFORM streak_test.ok((SELECT celebrated_at IS NOT NULL FROM streak_milestones WHERE id = streak_test.id('ms3')),
                         'celebrated_at is recorded');
END $$;

DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.log(streak_test.id('m'), '2026-06-03 18:00+00');
  PERFORM streak_test.eq(jsonb_array_length(r -> 'uncelebrated_milestones'), 0,
                         'a celebrated milestone is not returned again');
  PERFORM streak_test.eq((r ->> 'current_count')::int, 3, 'a second note the same day does not change the count');
END $$;

-- 3. Grace: yesterday open, the user switches to today explicitly ---------------
-- Jun 4 is not logged. 07:00Z Jun 5 = 02:00 CDT: Jun 4 is in grace (closes 11:00Z).
-- The scheduled job has opened today's rows by now (it runs every 5 minutes).
SELECT public.streak_ensure_all_days('2026-06-05 07:00+00');

DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.log(streak_test.id('m'), '2026-06-05 07:00+00',
                       streak_test.day_id(streak_test.id('m'), '2026-06-05'));
  PERFORM streak_test.eq(r ->> 'period_date', '2026-06-05', 'explicit day choice files under today during grace');
  PERFORM streak_test.eq(streak_test.status(streak_test.id('m'), '2026-06-04'), 'open',
                         'yesterday stays open after logging today');

  -- The card's read: my days whose window is open now.
  PERFORM streak_test.as_user(streak_test.id('m'));
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_days
                          WHERE user_id = streak_test.id('m')
                            AND opens_at <= '2026-06-05 07:00+00' AND closes_at > '2026-06-05 07:00+00'), 2,
                         'during grace the member sees two open days (yesterday and today)');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_entries e
                          JOIN streak_days d ON d.id = e.streak_day_id
                          WHERE e.user_id = streak_test.id('m') AND d.period_date = '2026-06-05'), 1,
                         'member reads their own entry for today');
  PERFORM streak_test.as_owner();

  r := streak_test.log(streak_test.id('m'), '2026-06-05 07:05+00');
  PERFORM streak_test.eq(r ->> 'period_date', '2026-06-04', 'without a choice the note goes to yesterday (oldest open)');
  PERFORM streak_test.eq((r ->> 'current_count')::int, 5, 'saving yesterday in grace keeps the streak going');
END $$;

-- 4. Day ownership and closed days -------------------------------------------------
SELECT streak_test.throws(
  $$ SELECT streak_test.log(streak_test.id('m'), '2026-06-05 08:00+00',
                            streak_test.day_id(streak_test.id('m2'), '2026-06-05')) $$,
  'does not belong', 'cannot file a note under a teammate''s day');

SELECT streak_test.throws(
  $$ SELECT streak_test.log(streak_test.id('m'), '2026-06-05 12:00+00',
                            streak_test.day_id(streak_test.id('m'), '2026-06-04')) $$,
  'closed', 'cannot choose a day after it closes (database enforced)');

-- 5. Team progress the card shows ("x of y today") --------------------------------
DO $$
BEGIN
  PERFORM streak_test.as_user(streak_test.id('m2'));
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_days
                          WHERE streak_id = streak_test.id('s') AND period_date = '2026-06-05'
                            AND status IN ('completed', 'restored')), 1,
                         'teammate sees 1 of 2 logged today');
  PERFORM streak_test.as_owner();
END $$;

DO $$ BEGIN RAISE NOTICE 'ALL STREAKS PHASE 4 TESTS PASSED'; END $$;
ROLLBACK;
