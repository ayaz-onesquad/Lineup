-- ============================================================================
-- Streaks Phase 5 tests: review, team streak and social layer.
-- Three members, a week of seeded data (Jul 1-7 2026, Chicago CDT = UTC-5),
-- in a 'members' streak (S) and an 'admins' streak (A). Checks the reads the
-- review grid, Quick-View and timeline make, visibility in both modes, the
-- nudge state and limit, notification read/mark-read, and that an admin
-- restore recalculates member and team counts. One transaction, rolled back.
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
CREATE FUNCTION streak_test.tick(p_ts TIMESTAMPTZ) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  PERFORM streak_test.at(p_ts);
  PERFORM public.streak_ensure_all_days(p_ts);
  PERFORM public.streak_close_overdue_days(p_ts);
END $$;
CREATE FUNCTION streak_test.log(p_user UUID, p_streak UUID, p_ts TIMESTAMPTZ) RETURNS JSONB LANGUAGE plpgsql AS $$
BEGIN
  PERFORM streak_test.at(p_ts);
  PERFORM streak_test.claims(p_user);
  RETURN public.streak_log_entry(p_streak, '<p>Day ' || to_char(p_ts, 'DD') || ' work</p>');
END $$;
CREATE FUNCTION streak_test.day_id(p_streak UUID, p_user UUID, p_date DATE) RETURNS UUID LANGUAGE sql STABLE AS
$$ SELECT id FROM streak_days WHERE streak_id = p_streak AND user_id = p_user AND period_date = p_date AND deleted_at IS NULL $$;
CREATE FUNCTION streak_test.member(p_streak UUID, p_user UUID) RETURNS streak_members LANGUAGE sql STABLE AS
$$ SELECT * FROM streak_members WHERE streak_id = p_streak AND user_id = p_user AND removed_at IS NULL $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA streak_test TO authenticated;

-- Fixtures ----------------------------------------------------------------------
INSERT INTO streak_test.ids VALUES
  ('t1',    '50000000-0000-0000-0000-000000000005'),
  ('admin', '00000000-0000-0000-0000-0000000005a1'),
  ('m1',    '00000000-0000-0000-0000-0000000005b1'),   -- logs every day
  ('m2',    '00000000-0000-0000-0000-0000000005b2'),   -- misses Jul 4
  ('m3',    '00000000-0000-0000-0000-0000000005b3');   -- logs every day, late on Jul 7
INSERT INTO tenants (id, name, slug) VALUES
  (streak_test.id('t1'), 'Review Test Tenant', 'streak-review-' || substr(md5(random()::text), 1, 8));
INSERT INTO auth.users (id, email) SELECT v, k || '@review.test' FROM streak_test.ids WHERE k <> 't1';
INSERT INTO tenant_users (tenant_id, user_id, role) VALUES
  (streak_test.id('t1'), streak_test.id('admin'), 'org_admin'),
  (streak_test.id('t1'), streak_test.id('m1'), 'org_user'),
  (streak_test.id('t1'), streak_test.id('m2'), 'org_user'),
  (streak_test.id('t1'), streak_test.id('m3'), 'org_user');
INSERT INTO user_profiles (user_id, full_name, timezone)
SELECT v, upper(k) || ' Tester', 'America/Chicago' FROM streak_test.ids WHERE k <> 't1';

DO $$
BEGIN
  PERFORM streak_test.at('2026-07-01 14:00+00');
  PERFORM streak_test.claims(streak_test.id('admin'));
  INSERT INTO streak_test.ids VALUES ('S', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Daily DriveCommand work',
    p_member_user_ids => ARRAY[streak_test.id('m1'), streak_test.id('m2'), streak_test.id('m3')]));
  INSERT INTO streak_test.ids VALUES ('A', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Private journal',
    p_member_user_ids => ARRAY[streak_test.id('m1'), streak_test.id('m2'), streak_test.id('m3')],
    p_visibility => 'admins'));
END $$;

-- A week of data: everyone logs at 15:00Z (10:00 CDT), except m2 on Jul 4 and
-- m3 who logs Jul 7 at 17:00Z.
DO $$
DECLARE
  d INT;
  ts TIMESTAMPTZ;
  st TEXT;
BEGIN
  FOR d IN 1..7 LOOP
    ts := ('2026-07-0' || d || ' 15:00+00')::timestamptz;
    PERFORM streak_test.tick(ts);
    FOREACH st IN ARRAY ARRAY['S', 'A'] LOOP
      PERFORM streak_test.log(streak_test.id('m1'), streak_test.id(st), ts);
      IF d <> 4 THEN PERFORM streak_test.log(streak_test.id('m2'), streak_test.id(st), ts); END IF;
      IF d <> 7 THEN PERFORM streak_test.log(streak_test.id('m3'), streak_test.id(st), ts); END IF;
    END LOOP;
  END LOOP;
END $$;

-- 1. Review grid reads -----------------------------------------------------------
DO $$
BEGIN
  PERFORM streak_test.at('2026-07-07 16:00+00');
  PERFORM streak_test.as_user(streak_test.id('m1'));
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_days
                          WHERE streak_id = streak_test.id('S') AND period_date >= '2026-06-08'), 21,
                         'member reads every member''s days for the grid (3 x 7)');
  PERFORM streak_test.eq((SELECT status FROM streak_days WHERE streak_id = streak_test.id('S')
                          AND user_id = streak_test.id('m2') AND period_date = '2026-07-04'), 'missed',
                         'grid shows the missed day');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_days
                          WHERE streak_id = streak_test.id('A') AND period_date >= '2026-06-08'), 21,
                         'admins visibility: member still sees every member''s day status');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_milestones
                          WHERE streak_id = streak_test.id('S') AND member_id IS NOT NULL AND milestone_value = 3), 3,
                         'member summary: every member earned the 3-day milestone');
  PERFORM streak_test.as_owner();
END $$;

-- 2. Timeline reads and filters (the embedded streak_days!inner join) -------------
DO $$
BEGIN
  PERFORM streak_test.as_user(streak_test.id('m1'));
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_entries WHERE streak_id = streak_test.id('S')), 19,
                         'members visibility: timeline shows everyone''s entries (7 + 6 + 6)');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_entries WHERE streak_id = streak_test.id('S')
                          AND user_id = streak_test.id('m2')), 6, 'timeline member filter');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_entries e JOIN streak_days d ON d.id = e.streak_day_id
                          WHERE e.streak_id = streak_test.id('S') AND d.period_date BETWEEN '2026-07-03' AND '2026-07-05'), 8,
                         'timeline date range filter uses the day the entry counts for');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_entries WHERE streak_id = streak_test.id('A')), 7,
                         'admins visibility: member''s timeline shows only their own entries');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_entries WHERE streak_day_id =
                          streak_test.day_id(streak_test.id('A'), streak_test.id('m3'), '2026-07-02')), 0,
                         'admins visibility: Quick-View of a teammate''s day shows no content');
  PERFORM streak_test.as_user(streak_test.id('admin'));
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_entries WHERE streak_id = streak_test.id('A')), 19,
                         'admins visibility: org_admin reads every entry');
  PERFORM streak_test.as_owner();
END $$;

-- 3. Nudges: state, limit, who can see them -------------------------------------
DO $$
BEGIN
  PERFORM streak_test.at('2026-07-07 16:00+00');
  PERFORM streak_test.claims(streak_test.id('m1'));
  PERFORM public.streak_send_nudge(streak_test.id('S'), streak_test.id('m3'));
END $$;
SELECT streak_test.throws(
  format('SELECT public.streak_send_nudge(%L, %L)', streak_test.id('S'), streak_test.id('m3')),
  'already nudged', 'nudge limit: once per sender, recipient and day');
SELECT streak_test.throws(
  format('SELECT public.streak_send_nudge(%L, %L)', streak_test.id('S'), streak_test.id('m2')),
  'already logged', 'cannot nudge someone who has logged today');
DO $$
BEGIN
  PERFORM streak_test.claims(streak_test.id('m2'));
  PERFORM public.streak_send_nudge(streak_test.id('S'), streak_test.id('m3'));
  PERFORM streak_test.ok(TRUE, 'a different teammate can also nudge the same person');

  PERFORM streak_test.as_user(streak_test.id('m1'));
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_nudges WHERE streak_id = streak_test.id('S')
                          AND from_user_id = streak_test.id('m1') AND period_date = '2026-07-07'), 1,
                         'sender reads their nudge (shows "Nudged")');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_nudges WHERE from_user_id = streak_test.id('m2')), 0,
                         'a member cannot see other members'' nudges');
  PERFORM streak_test.as_owner();
END $$;

-- 4. Notification bell: read, mark read, isolation ----------------------------------
DO $$
DECLARE n UUID;
BEGIN
  PERFORM streak_test.as_user(streak_test.id('m3'));
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM user_notifications
                          WHERE tenant_id = streak_test.id('t1') AND type = 'streak_nudge' AND read_at IS NULL), 2,
                         'recipient sees two unread nudges in the bell');
  PERFORM streak_test.ok((SELECT bool_and(link LIKE '/streaks/%?log=1') FROM user_notifications WHERE type = 'streak_nudge'),
                         'nudge links open the log dialog');
  SELECT id INTO n FROM user_notifications WHERE type = 'streak_nudge' ORDER BY created_at LIMIT 1;
  UPDATE user_notifications SET read_at = '2026-07-07 16:05+00' WHERE id = n;
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM user_notifications WHERE read_at IS NULL AND type = 'streak_nudge'), 1,
                         'marking one read');
  PERFORM streak_test.ok(public.mark_all_notifications_read() >= 1, 'mark all read');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM user_notifications WHERE read_at IS NULL), 0, 'nothing left unread');
  PERFORM streak_test.as_owner();
END $$;
SELECT streak_test.as_user(streak_test.id('m3'));
SELECT streak_test.throws(
  $$ UPDATE user_notifications SET title = 'changed' $$,
  'permission denied', 'users cannot rewrite notification text');
SELECT streak_test.as_owner();
DO $$
BEGIN
  PERFORM streak_test.as_user(streak_test.id('m1'));
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM user_notifications WHERE type = 'streak_nudge'), 0,
                         'other members cannot read someone''s notifications');
  PERFORM streak_test.as_owner();
END $$;

-- 5. Restore recalculates member and team counts --------------------------------
SELECT streak_test.log(streak_test.id('m3'), streak_test.id('S'), '2026-07-07 17:00+00');
DO $$
DECLARE s streaks%ROWTYPE;
BEGIN
  SELECT * INTO s FROM streaks WHERE id = streak_test.id('S');
  PERFORM streak_test.eq(s.team_current_count, 3, 'team streak before restore: Jul 5-7 (Jul 4 below 100%)');
  PERFORM streak_test.eq((streak_test.member(streak_test.id('S'), streak_test.id('m2'))).current_count, 3,
                         'm2 before restore: 3');

  PERFORM streak_test.at('2026-07-07 18:00+00');
  PERFORM streak_test.claims(streak_test.id('admin'));
  PERFORM public.streak_restore_day(streak_test.day_id(streak_test.id('S'), streak_test.id('m2'), '2026-07-04'),
                                    'Reminder emails were down on Jul 4');

  SELECT * INTO s FROM streaks WHERE id = streak_test.id('S');
  PERFORM streak_test.eq((streak_test.member(streak_test.id('S'), streak_test.id('m2'))).current_count, 7,
                         'restore recalculates the member count');
  PERFORM streak_test.eq(s.team_current_count, 7, 'restore recalculates the team streak');
  PERFORM streak_test.ok(EXISTS (SELECT 1 FROM streak_milestones WHERE streak_id = s.id AND member_id IS NULL
                                 AND milestone_value = 7), 'team milestone at 7 days after the restore');
  PERFORM streak_test.ok(EXISTS (SELECT 1 FROM user_notifications WHERE type = 'streak_team_milestone'
                                 AND user_id = streak_test.id('m1')), 'team milestone announced to members');

  -- Quick-View of the restored day, as a member.
  PERFORM streak_test.as_user(streak_test.id('m1'));
  PERFORM streak_test.eq((SELECT restore_reason FROM streak_days
                          WHERE id = streak_test.day_id(streak_test.id('S'), streak_test.id('m2'), '2026-07-04')),
                         'Reminder emails were down on Jul 4', 'members see why a day was restored');
  PERFORM streak_test.as_owner();
END $$;

DO $$ BEGIN RAISE NOTICE 'ALL STREAKS PHASE 5 TESTS PASSED'; END $$;
ROLLBACK;
