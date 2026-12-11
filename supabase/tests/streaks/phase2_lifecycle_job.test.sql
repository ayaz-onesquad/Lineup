-- ============================================================================
-- Streaks Phase 2 tests: the lifecycle job (streak_run_lifecycle).
-- One member across three days (complete, miss, complete), grace edges,
-- catch-up after skipped runs, per-member error isolation, failure logging,
-- idempotency and run-log access. One transaction, rolled back.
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
CREATE FUNCTION streak_test.at(p_ts TIMESTAMPTZ) RETURNS VOID LANGUAGE sql AS $$ SELECT set_config('streaks.now', p_ts::text, true); $$;
CREATE FUNCTION streak_test.claims(p_user UUID) RETURNS VOID LANGUAGE sql AS
$$ SELECT set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true); $$;
CREATE FUNCTION streak_test.as_user(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN PERFORM streak_test.claims(p_user); PERFORM set_config('role', 'authenticated', true); END $$;
CREATE FUNCTION streak_test.as_owner() RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN PERFORM set_config('role', 'none', true); PERFORM set_config('request.jwt.claims', '', true); END $$;
-- Run the job at p_ts and keep its result.
CREATE TABLE streak_test.runs (n SERIAL, at TIMESTAMPTZ, result JSONB);
CREATE FUNCTION streak_test.run(p_ts TIMESTAMPTZ) RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE r JSONB;
BEGIN
  PERFORM streak_test.at(p_ts);
  r := public.streak_run_lifecycle(p_ts);
  INSERT INTO streak_test.runs (at, result) VALUES (p_ts, r);
  RETURN r;
END $$;
CREATE FUNCTION streak_test.log(p_user UUID, p_streak UUID, p_ts TIMESTAMPTZ) RETURNS JSONB LANGUAGE plpgsql AS $$
BEGIN
  PERFORM streak_test.at(p_ts);
  PERFORM streak_test.claims(p_user);
  RETURN public.streak_log_entry(p_streak, '<p>Worked on DriveCommand</p>');
END $$;
CREATE FUNCTION streak_test.status(p_streak UUID, p_user UUID, p_date DATE) RETURNS TEXT LANGUAGE sql STABLE AS
$$ SELECT status FROM streak_days WHERE streak_id = p_streak AND user_id = p_user AND period_date = p_date AND deleted_at IS NULL $$;
CREATE FUNCTION streak_test.member(p_streak UUID, p_user UUID) RETURNS streak_members LANGUAGE sql STABLE AS
$$ SELECT * FROM streak_members WHERE streak_id = p_streak AND user_id = p_user AND removed_at IS NULL $$;
CREATE FUNCTION streak_test.fingerprint() RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT md5(
    COALESCE((SELECT string_agg(d.id::text || d.status, ',' ORDER BY d.id) FROM streak_days d WHERE d.deleted_at IS NULL), '')
    || COALESCE((SELECT string_agg(m.id::text || m.current_count || '/' || m.best_count, ',' ORDER BY m.id) FROM streak_members m), '')
    || (SELECT COUNT(*) FROM streak_milestones)::text)
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA streak_test TO authenticated;

-- Fixtures ----------------------------------------------------------------------
INSERT INTO streak_test.ids VALUES
  ('t1', '30000000-0000-0000-0000-000000000003'),
  ('admin', '00000000-0000-0000-0000-0000000002a1'),   -- org_admin, Chicago
  ('m',     '00000000-0000-0000-0000-0000000002b1'),   -- org_user, Chicago (the member)
  ('b',     '00000000-0000-0000-0000-0000000002b2'),   -- org_user, gets a broken timezone later
  ('sys',   '00000000-0000-0000-0000-0000000002e1');   -- sys_admin
INSERT INTO tenants (id, name, slug) VALUES
  (streak_test.id('t1'), 'Lifecycle Test Tenant', 'streak-life-' || substr(md5(random()::text), 1, 8));
INSERT INTO auth.users (id, email) SELECT v, k || '@lifecycle.test' FROM streak_test.ids WHERE k <> 't1';
INSERT INTO tenant_users (tenant_id, user_id, role) VALUES
  (streak_test.id('t1'), streak_test.id('admin'), 'org_admin'),
  (streak_test.id('t1'), streak_test.id('m'), 'org_user'),
  (streak_test.id('t1'), streak_test.id('b'), 'org_user'),
  (streak_test.id('t1'), streak_test.id('sys'), 'sys_admin');
INSERT INTO user_profiles (user_id, full_name, timezone)
SELECT v, upper(k) || ' Tester', 'America/Chicago' FROM streak_test.ids WHERE k <> 't1';

-- Streak created Mon 2026-06-01 15:00Z (10:00 CDT) for the member only.
DO $$
BEGIN
  PERFORM streak_test.at('2026-06-01 15:00+00');
  PERFORM streak_test.claims(streak_test.id('admin'));
  INSERT INTO streak_test.ids VALUES ('s', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Daily DriveCommand work',
    p_member_user_ids => ARRAY[streak_test.id('m')]));
END $$;

-- ----------------------------------------------------------------------------
-- Day 1: complete
-- ----------------------------------------------------------------------------
DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.run('2026-06-01 15:00+00');
  PERFORM streak_test.eq(r ->> 'status', 'succeeded', 'job run succeeds');
  PERFORM streak_test.eq((r ->> 'days_created')::int, 0, 'today''s row already existed from creation');
  PERFORM streak_test.eq((r ->> 'members_checked')::int, 1, 'job checks every active member');
END $$;
SELECT streak_test.log(streak_test.id('m'), streak_test.id('s'), '2026-06-01 16:00+00');

-- 01:00 CDT Jun 2: the new day opens on its own.
DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.run('2026-06-02 06:00+00');
  PERFORM streak_test.eq((r ->> 'days_created')::int, 1, 'job opens the new day after local midnight');
  PERFORM streak_test.eq(streak_test.status(streak_test.id('s'), streak_test.id('m'), '2026-06-02'), 'open', 'new day is open');
END $$;

-- ----------------------------------------------------------------------------
-- Day 2: miss (closes Jun 3 05:00Z + 6h grace = 11:00Z)
-- ----------------------------------------------------------------------------
DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.run('2026-06-03 10:59+00');
  PERFORM streak_test.eq(streak_test.status(streak_test.id('s'), streak_test.id('m'), '2026-06-02'), 'open',
                         'day stays open during grace');
  PERFORM streak_test.eq((streak_test.member(streak_test.id('s'), streak_test.id('m'))).current_count, 1,
                         'an open day in grace does not break the count');

  r := streak_test.run('2026-06-03 11:00+00');
  PERFORM streak_test.eq((r ->> 'days_missed')::int, 1, 'job marks the day missed at closes_at');
  PERFORM streak_test.eq(streak_test.status(streak_test.id('s'), streak_test.id('m'), '2026-06-02'), 'missed', 'day 2 missed');
  PERFORM streak_test.eq((streak_test.member(streak_test.id('s'), streak_test.id('m'))).current_count, 0, 'miss resets count');
  PERFORM streak_test.eq((streak_test.member(streak_test.id('s'), streak_test.id('m'))).best_count, 1, 'best count holds');
END $$;

-- Idempotent: same time again changes nothing.
CREATE TEMP TABLE snap AS SELECT streak_test.fingerprint() AS fp;
DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.run('2026-06-03 11:00+00');
  PERFORM streak_test.eq((r ->> 'days_created')::int + (r ->> 'days_missed')::int, 0, 'second run creates/closes nothing');
  PERFORM streak_test.ok((SELECT fp FROM snap) = streak_test.fingerprint(), 'second run in a row changes nothing');
END $$;

-- ----------------------------------------------------------------------------
-- Day 3: complete
-- ----------------------------------------------------------------------------
SELECT streak_test.log(streak_test.id('m'), streak_test.id('s'), '2026-06-03 15:00+00');
DO $$
BEGIN
  PERFORM streak_test.eq(
    (SELECT string_agg(period_date || '=' || status, ' ' ORDER BY period_date) FROM streak_days
     WHERE streak_id = streak_test.id('s') AND user_id = streak_test.id('m')),
    '2026-06-01=completed 2026-06-02=missed 2026-06-03=completed', 'three days: complete, miss, complete');
  PERFORM streak_test.eq((streak_test.member(streak_test.id('s'), streak_test.id('m'))).current_count, 1, 'count restarts at 1');
END $$;

-- ----------------------------------------------------------------------------
-- Catch-up: no runs from Jun 3 15:00Z until Jun 5 12:00Z (36+ hours down)
-- ----------------------------------------------------------------------------
DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.run('2026-06-05 12:00+00');
  PERFORM streak_test.eq((r ->> 'days_created')::int, 2, 'catch-up creates every skipped date (Jun 4, Jun 5)');
  PERFORM streak_test.eq((r ->> 'days_missed')::int, 1, 'catch-up closes the overdue Jun 4');
  PERFORM streak_test.eq(streak_test.status(streak_test.id('s'), streak_test.id('m'), '2026-06-04'), 'missed', 'Jun 4 missed');
  PERFORM streak_test.eq(streak_test.status(streak_test.id('s'), streak_test.id('m'), '2026-06-05'), 'open', 'Jun 5 open');
  PERFORM streak_test.eq((streak_test.member(streak_test.id('s'), streak_test.id('m'))).current_count, 0, 'count reflects caught-up miss');
END $$;

-- Skipped hour around a close: 10:55Z, then nothing until 12:05Z.
DO $$
DECLARE r JSONB;
BEGIN
  r := streak_test.run('2026-06-06 10:55+00');
  PERFORM streak_test.eq(streak_test.status(streak_test.id('s'), streak_test.id('m'), '2026-06-05'), 'open', 'Jun 5 open at 10:55Z');
  r := streak_test.run('2026-06-06 12:05+00');
  PERFORM streak_test.eq(streak_test.status(streak_test.id('s'), streak_test.id('m'), '2026-06-05'), 'missed',
                         'after a skipped hour the overdue day is still closed');
END $$;

-- ----------------------------------------------------------------------------
-- Error isolation: one member with a broken timezone must not block others
-- ----------------------------------------------------------------------------
SELECT streak_test.claims(streak_test.id('admin'));
SELECT streak_test.at('2026-06-06 12:10+00');
SELECT public.streak_add_members(streak_test.id('s'), ARRAY[streak_test.id('b')]);
ALTER TABLE user_profiles DISABLE TRIGGER user_profiles_validate_timezone;
UPDATE user_profiles SET timezone = 'Broken/Zone' WHERE user_id = streak_test.id('b');
ALTER TABLE user_profiles ENABLE TRIGGER user_profiles_validate_timezone;

DO $$
DECLARE r JSONB; jr streak_job_runs;
BEGIN
  r := streak_test.run('2026-06-07 06:00+00');
  PERFORM streak_test.eq(r ->> 'status', 'partial', 'run with one bad member is partial, not failed');
  PERFORM streak_test.eq((r ->> 'member_errors')::int, 1, 'the bad member is counted');
  PERFORM streak_test.eq(streak_test.status(streak_test.id('s'), streak_test.id('m'), '2026-06-07'), 'open',
                         'other members still get their day');
  SELECT * INTO jr FROM streak_job_runs WHERE id = (r ->> 'run_id')::uuid;
  PERFORM streak_test.ok(jr.error_message ILIKE '%Broken/Zone%' AND jsonb_array_length(jr.details -> 'member_errors') = 1,
                         'run log records the failing member and the error');
END $$;
UPDATE user_profiles SET timezone = 'America/Chicago' WHERE user_id = streak_test.id('b');

-- A failure anywhere else rolls the run's work back but keeps the run row.
SAVEPOINT failing_hook;
CREATE OR REPLACE FUNCTION public.streak_queue_reminders(p_now TIMESTAMPTZ) RETURNS INTEGER
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated email outage'; END $$;
DO $$
DECLARE r JSONB; v_before INT;
BEGIN
  SELECT COUNT(*) INTO v_before FROM streak_days WHERE deleted_at IS NULL;
  r := streak_test.run('2026-06-08 06:00+00');
  PERFORM streak_test.eq(r ->> 'status', 'failed', 'a failing step marks the run failed');
  PERFORM streak_test.eq((SELECT COUNT(*)::int FROM streak_days WHERE deleted_at IS NULL), v_before,
                         'a failed run leaves no half-applied work');
  PERFORM streak_test.ok((SELECT error_message FROM streak_job_runs WHERE id = (r ->> 'run_id')::uuid) ILIKE '%simulated email outage%',
                         'the failure is recorded in streak_job_runs');
END $$;
ROLLBACK TO SAVEPOINT failing_hook;

-- ----------------------------------------------------------------------------
-- Run log: pruning and access
-- ----------------------------------------------------------------------------
INSERT INTO streak_job_runs (run_for, started_at, status) VALUES ('2026-04-01 00:00+00', '2026-04-01 00:00+00', 'succeeded');
SELECT streak_test.run('2026-06-08 06:00+00');
SELECT streak_test.eq((SELECT COUNT(*)::int FROM streak_job_runs WHERE started_at < '2026-05-01'), 0,
                      'run history older than 30 days is pruned');

SELECT streak_test.as_user(streak_test.id('admin'));
SELECT streak_test.eq((SELECT COUNT(*)::int FROM streak_job_runs), 0, 'org_admin cannot read the job log');
SELECT streak_test.as_user(streak_test.id('sys'));
SELECT streak_test.ok((SELECT COUNT(*) FROM streak_job_runs) > 0, 'sys_admin can read the job log');
SELECT streak_test.as_owner();
SELECT streak_test.ok(NOT has_function_privilege('authenticated', 'public.streak_run_lifecycle(timestamptz)', 'EXECUTE')
                      AND NOT has_function_privilege('anon', 'public.streak_run_lifecycle(timestamptz)', 'EXECUTE'),
                      'app users cannot trigger the job');

DO $$ BEGIN RAISE NOTICE 'ALL STREAKS PHASE 2 TESTS PASSED'; END $$;
ROLLBACK;
