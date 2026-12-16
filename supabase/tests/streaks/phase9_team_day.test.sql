-- ============================================================================
-- Streaks team day summary (migration 084, feedback FB-001).
-- The summary is queued once per member when the LAST member logs, never for
-- a solo streak, never when someone missed, never twice; it carries every
-- member's notes (only with 'members' visibility) and folds in a team
-- milestone reached by the same log.
-- One transaction, rolled back. January 2027, everyone in Chicago (UTC-6).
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
CREATE FUNCTION streak_test.run(p_ts TIMESTAMPTZ) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE r JSONB;
BEGIN
  PERFORM streak_test.at(p_ts);
  r := public.streak_run_lifecycle(p_ts);
  IF r ->> 'status' <> 'succeeded' THEN RAISE EXCEPTION 'lifecycle run %: %', r ->> 'status', r ->> 'error'; END IF;
END $$;
CREATE FUNCTION streak_test.log(p_streak TEXT, p_user TEXT, p_ts TIMESTAMPTZ, p_html TEXT DEFAULT '<p>Shipped the thing</p>')
RETURNS JSONB LANGUAGE plpgsql AS $$
BEGIN
  PERFORM streak_test.at(p_ts);
  PERFORM streak_test.claims(streak_test.id(p_user));
  RETURN public.streak_log_entry(streak_test.id(p_streak), p_html, NULL);
END $$;
CREATE FUNCTION streak_test.n(p_streak TEXT, p_kind TEXT) RETURNS INTEGER LANGUAGE sql STABLE AS
$$ SELECT count(*)::int FROM streak_email_outbox WHERE streak_id = streak_test.id(p_streak) AND kind = p_kind $$;
-- Claim everything due and return only this streak's rows of one kind.
CREATE FUNCTION streak_test.claim(p_streak TEXT, p_kind TEXT, p_ts TIMESTAMPTZ) RETURNS JSONB LANGUAGE sql AS $$
  SELECT COALESCE(jsonb_agg(x), '[]'::jsonb)
  FROM jsonb_array_elements(public.streak_email_claim(100, p_ts)) x
  WHERE x ->> 'streak_id' = streak_test.id(p_streak)::text AND x ->> 'kind' = p_kind
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA streak_test TO authenticated;

-- Fixtures ----------------------------------------------------------------------
INSERT INTO vault.decrypted_secrets VALUES
  ('lineup_supabase_url', 'https://example.supabase.co'),
  ('lineup_notification_webhook_secret', 'test-secret')
ON CONFLICT (name) DO UPDATE SET decrypted_secret = EXCLUDED.decrypted_secret;
DELETE FROM net.calls;

INSERT INTO streak_test.ids VALUES
  ('t1',    '90000000-0000-0000-0000-000000000009'),
  ('admin', '00000000-0000-0000-0000-0000000009a1'),
  ('a',     '00000000-0000-0000-0000-0000000009b1'),
  ('b',     '00000000-0000-0000-0000-0000000009b2'),
  ('c',     '00000000-0000-0000-0000-0000000009b3');
INSERT INTO tenants (id, name, slug) VALUES
  (streak_test.id('t1'), 'Team Day Tenant', 'streak-teamday-' || substr(md5(random()::text), 1, 8));
INSERT INTO auth.users (id, email) SELECT v, k || '@teamday.test' FROM streak_test.ids WHERE k <> 't1';
INSERT INTO tenant_users (tenant_id, user_id, role)
SELECT streak_test.id('t1'), v, CASE WHEN k = 'admin' THEN 'org_admin' ELSE 'org_user' END
FROM streak_test.ids WHERE k <> 't1';
INSERT INTO user_profiles (user_id, full_name, first_name, timezone)
SELECT v, upper(k) || ' Tester', upper(k), 'America/Chicago' FROM streak_test.ids WHERE k <> 't1';

DO $$
BEGIN
  PERFORM streak_test.at('2027-01-04 07:00+00');   -- Mon Jan 4, 01:00 Chicago
  PERFORM streak_test.claims(streak_test.id('admin'));
  INSERT INTO streak_test.ids VALUES ('s', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Team of three',
    p_member_user_ids => ARRAY[streak_test.id('a'), streak_test.id('b'), streak_test.id('c')]));
  INSERT INTO streak_test.ids VALUES ('pair', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Private pair',
    p_member_user_ids => ARRAY[streak_test.id('a'), streak_test.id('b')]));
  INSERT INTO streak_test.ids VALUES ('solo', public.streak_create(
    p_tenant_id => streak_test.id('t1'), p_title => 'Solo',
    p_member_user_ids => ARRAY[streak_test.id('a')]));
  UPDATE streaks SET visibility = 'admins' WHERE id = streak_test.id('pair');
  -- Reminders off so the claims below only see the emails under test.
  UPDATE streak_members SET reminders_enabled = FALSE
  WHERE streak_id IN (streak_test.id('s'), streak_test.id('pair'), streak_test.id('solo'));
  PERFORM streak_test.run('2027-01-04 07:00+00');
END $$;

-- A. Queued only when the last member logs ---------------------------------------
DO $$
DECLARE c JSONB; me JSONB;
BEGIN
  PERFORM streak_test.log('pair', 'a', '2027-01-04 14:00+00');
  PERFORM streak_test.log('pair', 'b', '2027-01-04 14:10+00');
  PERFORM streak_test.log('s', 'a', '2027-01-04 15:00+00', '<p>Fixed the <strong>login</strong> bug</p><ul><li>tests</li></ul>');
  PERFORM streak_test.log('s', 'b', '2027-01-04 16:00+00');
  PERFORM streak_test.eq(streak_test.n('s', 'team_day'), 0, 'two of three logged: no summary yet');
  DELETE FROM net.calls;
  PERFORM set_config('streaks.email_kicked', '', true);   -- one kick per transaction; the test is one transaction

  PERFORM streak_test.log('s', 'c', '2027-01-04 17:00+00', '<p>Wrote the docs</p>');
  PERFORM streak_test.eq(streak_test.n('s', 'team_day'), 3, 'last member logs: one summary per member');
  PERFORM streak_test.ok((SELECT count(*) FROM net.calls) >= 1, 'the sender is woken');

  c := streak_test.claim('s', 'team_day', '2027-01-04 17:01+00');
  PERFORM streak_test.eq(jsonb_array_length(c), 3, 'claim returns the three summaries');
  SELECT x INTO me FROM jsonb_array_elements(c) x WHERE x ->> 'to_email' = 'b@teamday.test';
  PERFORM streak_test.eq((me ->> 'team_current_count')::int, 1, 'team day number is 1');
  PERFORM streak_test.eq((me ->> 'notes_shared')::boolean, true, 'notes shared with members visibility');
  PERFORM streak_test.eq(jsonb_array_length(me -> 'team_entries'), 3, 'all three members listed');
  PERFORM streak_test.eq(me -> 'team_entries' -> 0 ->> 'name', 'A', 'ordered by when each logged');
  PERFORM streak_test.ok((me -> 'team_entries' -> 0 -> 'notes' -> 0 ->> 'html') LIKE '%login%', 'carries the note HTML');
  PERFORM streak_test.eq((me -> 'team_entries' -> 1 ->> 'is_you')::boolean, true, 'marks the recipient');
  PERFORM streak_test.eq(me ->> 'team_milestone_value', NULL, 'day 1 is not a milestone');
END $$;

-- B. Never twice: delete the last note and log again ------------------------------
DO $$
BEGIN
  PERFORM streak_test.at('2027-01-04 18:00+00');
  PERFORM streak_test.claims(streak_test.id('c'));
  PERFORM public.streak_delete_entry((SELECT e.id FROM streak_entries e
    WHERE e.streak_id = streak_test.id('s') AND e.user_id = streak_test.id('c') AND e.deleted_at IS NULL));
  PERFORM streak_test.log('s', 'c', '2027-01-04 18:05+00', '<p>Wrote the docs again</p>');
  PERFORM streak_test.eq(streak_test.n('s', 'team_day'), 3, 're-completing the day does not resend');
END $$;

-- C. Solo streaks never get a summary ---------------------------------------------
DO $$
BEGIN
  PERFORM streak_test.log('solo', 'a', '2027-01-04 15:30+00');
  PERFORM streak_test.eq(streak_test.n('solo', 'team_day'), 0, 'solo streak: no summary');
END $$;

-- D. Someone misses: no summary, even after the day closes -------------------------
DO $$
BEGIN
  PERFORM streak_test.run('2027-01-05 07:00+00');
  PERFORM streak_test.log('s', 'a', '2027-01-05 15:00+00');
  PERFORM streak_test.log('s', 'b', '2027-01-05 16:00+00');
  PERFORM streak_test.log('pair', 'a', '2027-01-05 15:00+00');
  PERFORM streak_test.log('pair', 'b', '2027-01-05 15:10+00');
  PERFORM streak_test.run('2027-01-06 13:00+00');   -- Jan 5 closes (midnight + 6h grace)
  PERFORM streak_test.eq((SELECT status FROM streak_days WHERE streak_id = streak_test.id('s')
                          AND user_id = streak_test.id('c') AND period_date = '2027-01-05'), 'missed', 'c missed Jan 5');
  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_email_outbox WHERE streak_id = streak_test.id('s')
                          AND kind = 'team_day' AND data ->> 'period_date' = '2027-01-05'), 0, 'a missed day sends no summary');
END $$;

-- E. Admins-only visibility, and a team milestone folded into the summary ----------
DO $$
DECLARE c JSONB; m JSONB; me JSONB;
BEGIN
  PERFORM streak_test.log('pair', 'a', '2027-01-06 15:00+00');
  PERFORM streak_test.log('pair', 'b', '2027-01-06 15:10+00');
  PERFORM streak_test.eq(streak_test.n('pair', 'team_day'), 6, 'three days, two members: six summaries');
  PERFORM streak_test.eq(streak_test.n('pair', 'team_milestone'), 2, 'the 3-day team milestone was queued');

  c := streak_test.claim('pair', 'team_day', '2027-01-06 15:11+00');
  SELECT x INTO me FROM jsonb_array_elements(c) x
  WHERE x ->> 'to_email' = 'a@teamday.test' AND x ->> 'period_date' = '2027-01-06';
  PERFORM streak_test.eq((me ->> 'notes_shared')::boolean, false, 'admins visibility: notes not shared');
  PERFORM streak_test.eq(jsonb_array_length(me -> 'team_entries' -> 0 -> 'notes'), 0, 'no note text in the email');
  PERFORM streak_test.eq(jsonb_array_length(me -> 'team_entries'), 2, 'still lists who logged');
  PERFORM streak_test.eq((me ->> 'team_milestone_value')::int, 3, 'day 3 summary shows the milestone');

  PERFORM streak_test.eq((SELECT count(*)::int FROM streak_email_outbox WHERE streak_id = streak_test.id('pair')
                          AND kind = 'team_milestone' AND status = 'skipped'
                          AND reason = 'Covered by the team day summary'), 2,
                         'the separate team milestone email is skipped');
END $$;

-- F. Privileges ---------------------------------------------------------------------
DO $$
BEGIN
  PERFORM streak_test.ok(NOT has_function_privilege('authenticated', 'public.streak_days_queue_team_day()', 'EXECUTE'),
                         'members cannot call the queue trigger function');
  PERFORM streak_test.ok(NOT has_function_privilege('anon', 'public.streak_email_claim(integer, timestamptz)', 'EXECUTE'),
                         'claim stays service-role only');
END $$;

DO $$ BEGIN RAISE NOTICE 'ALL STREAKS TEAM DAY TESTS PASSED'; END $$;
ROLLBACK;
