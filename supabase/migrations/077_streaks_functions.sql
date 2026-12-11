-- ============================================================================
-- MIGRATION: Streaks - functions (single source of truth)
-- Version: 077
-- Description: Day lifecycle, entry attribution, counts, milestones and the
--              RPCs the app calls. Spec: .planning/STREAKS-BUILD-PLAN.md.
--
-- Time: every function that depends on the clock takes p_now (internal
-- functions) or uses streak_now() (RPCs and triggers), so behaviour can be
-- tested without waiting. Day boundaries are computed with
-- `local_date::timestamp AT TIME ZONE tz`, so DST days are 23 or 25 hours.
--
-- Grants: internal functions (ensure/close/recalc/award) are service_role
-- only. RPCs granted to authenticated check permissions themselves.
--
-- AFTER RUNNING: execute supabase/refresh-schema-cache.sql in the SQL Editor.
-- ============================================================================

-- ============================================================================
-- 1. SMALL HELPERS
-- ============================================================================

-- Plain text of a rich text HTML string, whitespace collapsed and trimmed.
-- Used for the minimum length rule and to reject whitespace-only notes.
CREATE OR REPLACE FUNCTION public.streak_plain_text(p_html TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_catalog
AS $$
    SELECT btrim(
      regexp_replace(
        replace(replace(replace(replace(replace(replace(replace(
          regexp_replace(
            regexp_replace(COALESCE(p_html, ''), '<(br|/p|/div|/li|/h[1-6]|/blockquote)[^>]*>', ' ', 'gi'),
            '<[^>]*>', '', 'g'
          ),
          '&nbsp;', ' '), '&amp;', '&'), '&lt;', '<'), '&gt;', '>'), '&quot;', '"'), '&#39;', ''''), '&#x27;', ''''),
        '[[:space:]' || chr(160) || chr(8203) || chr(65279) || ']+', ' ', 'g'
      ),
      ' '
    )
$$;

GRANT EXECUTE ON FUNCTION public.streak_plain_text(TEXT) TO authenticated, service_role;

-- Milestone thresholds up to p_max: 3, 7, 14, 30, 50, 100, 200, 365, then
-- every 100 (400, 500, ...).
CREATE OR REPLACE FUNCTION public.streak_milestone_values(p_max INTEGER)
RETURNS SETOF INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
    SELECT v FROM unnest(ARRAY[3, 7, 14, 30, 50, 100, 200, 365]) AS v WHERE v <= p_max
    UNION ALL
    SELECT g FROM generate_series(400, GREATEST(p_max, 0), 100) AS g
$$;

GRANT EXECUTE ON FUNCTION public.streak_milestone_values(INTEGER) TO authenticated, service_role;

-- The member's local calendar date at p_now.
CREATE OR REPLACE FUNCTION public.streak_local_date(p_user_id UUID, p_now TIMESTAMPTZ)
RETURNS DATE
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT (p_now AT TIME ZONE public.user_timezone(p_user_id))::date
$$;

REVOKE ALL ON FUNCTION public.streak_local_date(UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.streak_local_date(UUID, TIMESTAMPTZ) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.streak_user_name(p_user_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT COALESCE(
      NULLIF(btrim(COALESCE(up.first_name, '') || ' ' || COALESCE(up.last_name, '')), ''),
      up.full_name,
      'A teammate'
    )
    FROM (SELECT 1) AS one
    LEFT JOIN user_profiles up ON up.user_id = p_user_id
$$;

-- ============================================================================
-- 2. DAY LIFECYCLE
-- ============================================================================

-- Ensure the day row for one member and one local date exists (idempotent).
-- Returns the day id, or NULL when no day should exist (streak not active,
-- member removed, date before the streak start or the member's join date).
-- A row soft-deleted by a pause/removal is revived with fresh boundaries.
CREATE OR REPLACE FUNCTION public.streak_ensure_day(p_member_id UUID, p_date DATE)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    m          streak_members%ROWTYPE;
    s          streaks%ROWTYPE;
    v_tz       TEXT;
    v_opens    TIMESTAMPTZ;
    v_due      TIMESTAMPTZ;
    v_id       UUID;
BEGIN
    SELECT * INTO m FROM streak_members WHERE id = p_member_id;
    IF NOT FOUND OR m.removed_at IS NOT NULL OR m.deleted_at IS NOT NULL THEN
        RETURN NULL;
    END IF;

    SELECT * INTO s FROM streaks WHERE id = m.streak_id;
    IF s.status <> 'active' OR s.deleted_at IS NOT NULL THEN
        RETURN NULL;
    END IF;

    IF p_date < s.start_date OR p_date < m.joined_on THEN
        RETURN NULL;
    END IF;

    SELECT id INTO v_id FROM streak_days
    WHERE member_id = p_member_id AND period_date = p_date AND deleted_at IS NULL;
    IF FOUND THEN
        RETURN v_id;
    END IF;

    v_tz    := public.user_timezone(m.user_id);
    v_opens := (p_date::timestamp)       AT TIME ZONE v_tz;   -- 00:00 local
    v_due   := ((p_date + 1)::timestamp) AT TIME ZONE v_tz;   -- 00:00 local next day

    INSERT INTO streak_days (
        tenant_id, streak_id, member_id, user_id, period_date, timezone,
        opens_at, due_at, closes_at, status
    ) VALUES (
        m.tenant_id, m.streak_id, m.id, m.user_id, p_date, v_tz,
        v_opens, v_due, v_due + make_interval(mins => s.grace_minutes), 'open'
    )
    ON CONFLICT (member_id, period_date) DO UPDATE
        SET deleted_at = NULL,
            status = 'open',
            completed_at = NULL,
            completed_via = NULL,
            reminder_sent_at = NULL,
            last_call_sent_at = NULL,
            reply_token_hash = NULL,
            timezone = EXCLUDED.timezone,
            opens_at = EXCLUDED.opens_at,
            due_at = EXCLUDED.due_at,
            closes_at = EXCLUDED.closes_at
        WHERE streak_days.deleted_at IS NOT NULL
    RETURNING id INTO v_id;

    IF v_id IS NULL THEN
        -- Lost a race with a concurrent insert: return the winner.
        SELECT id INTO v_id FROM streak_days
        WHERE member_id = p_member_id AND period_date = p_date AND deleted_at IS NULL;
    END IF;

    RETURN v_id;
END;
$$;

-- Ensure every day row for a member up to their local "today", filling gaps
-- left by skipped job runs (catch-up). Never back-fills before the start
-- date, the join date, or the last resume. Returns rows created.
CREATE OR REPLACE FUNCTION public.streak_ensure_member_days(
    p_member_id UUID,
    p_now TIMESTAMPTZ DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now     TIMESTAMPTZ := COALESCE(p_now, public.streak_now());
    m         streak_members%ROWTYPE;
    s         streaks%ROWTYPE;
    v_tz      TEXT;
    v_today   DATE;
    v_last    DATE;
    v_from    DATE;
    v_date    DATE;
    v_created INTEGER := 0;
BEGIN
    SELECT * INTO m FROM streak_members WHERE id = p_member_id;
    IF NOT FOUND OR m.removed_at IS NOT NULL OR m.deleted_at IS NOT NULL THEN
        RETURN 0;
    END IF;
    SELECT * INTO s FROM streaks WHERE id = m.streak_id;
    IF s.status <> 'active' OR s.deleted_at IS NOT NULL THEN
        RETURN 0;
    END IF;

    v_tz    := public.user_timezone(m.user_id);
    v_today := (v_now AT TIME ZONE v_tz)::date;

    SELECT MAX(period_date) INTO v_last
    FROM streak_days WHERE member_id = p_member_id AND deleted_at IS NULL;

    v_from := GREATEST(
        s.start_date,
        m.joined_on,
        COALESCE(v_last + 1, '-infinity'::date),
        COALESCE((s.resumed_at AT TIME ZONE v_tz)::date, '-infinity'::date),
        v_today - 400                       -- safety cap on catch-up
    );

    v_date := v_from;
    WHILE v_date <= v_today LOOP
        IF public.streak_ensure_day(p_member_id, v_date) IS NOT NULL THEN
            v_created := v_created + 1;
        END IF;
        v_date := v_date + 1;
    END LOOP;

    RETURN v_created;
END;
$$;

-- Ensure today's rows (and any catch-up) for every active member of every
-- active streak. Called by the scheduled job (Phase 2) and after creation.
CREATE OR REPLACE FUNCTION public.streak_ensure_all_days(
    p_now TIMESTAMPTZ DEFAULT NULL,
    p_streak_id UUID DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now     TIMESTAMPTZ := COALESCE(p_now, public.streak_now());
    r         RECORD;
    v_total   INTEGER := 0;
BEGIN
    FOR r IN
        SELECT m.id
        FROM streak_members m
        JOIN streaks s ON s.id = m.streak_id
        WHERE s.status = 'active' AND s.deleted_at IS NULL
          AND m.removed_at IS NULL AND m.deleted_at IS NULL
          AND (p_streak_id IS NULL OR s.id = p_streak_id)
    LOOP
        v_total := v_total + public.streak_ensure_member_days(r.id, v_now);
    END LOOP;
    RETURN v_total;
END;
$$;

-- Which open day a new app entry belongs to (spec 3.7): the oldest day of
-- this member that is still status 'open' and inside its window; otherwise
-- today's day (which may already be completed - more entries are allowed).
-- Returns NULL if nothing is open (e.g. streak paused).
CREATE OR REPLACE FUNCTION public.streak_resolve_entry_day(
    p_member_id UUID,
    p_now TIMESTAMPTZ DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now TIMESTAMPTZ := COALESCE(p_now, public.streak_now());
    v_id  UUID;
BEGIN
    PERFORM public.streak_ensure_member_days(p_member_id, v_now);

    SELECT id INTO v_id
    FROM streak_days
    WHERE member_id = p_member_id
      AND deleted_at IS NULL
      AND status = 'open'
      AND opens_at <= v_now AND v_now < closes_at
    ORDER BY period_date ASC
    LIMIT 1;

    IF v_id IS NULL THEN
        SELECT id INTO v_id
        FROM streak_days
        WHERE member_id = p_member_id
          AND deleted_at IS NULL
          AND status IN ('open', 'completed')
          AND opens_at <= v_now AND v_now < closes_at
        ORDER BY period_date DESC
        LIMIT 1;
    END IF;

    RETURN v_id;
END;
$$;

-- ============================================================================
-- 3. MILESTONES
-- ============================================================================

-- Award every threshold up to p_count not yet earned. p_member_id NULL means
-- a team milestone. Earned milestones are permanent. Sends in-app
-- notifications. Returns the number of new milestones.
CREATE OR REPLACE FUNCTION public.streak_award_milestones(
    p_streak_id   UUID,
    p_member_id   UUID,
    p_count       INTEGER,
    p_achieved_on DATE
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    s        streaks%ROWTYPE;
    m        streak_members%ROWTYPE;
    v_value  INTEGER;
    v_new    INTEGER := 0;
    v_name   TEXT;
    r        RECORD;
BEGIN
    IF p_count IS NULL OR p_count < 3 THEN
        RETURN 0;
    END IF;

    SELECT * INTO s FROM streaks WHERE id = p_streak_id;
    IF p_member_id IS NOT NULL THEN
        SELECT * INTO m FROM streak_members WHERE id = p_member_id;
        v_name := public.streak_user_name(m.user_id);
    END IF;

    FOR v_value IN SELECT * FROM public.streak_milestone_values(p_count) LOOP
        IF p_member_id IS NOT NULL THEN
            INSERT INTO streak_milestones (tenant_id, streak_id, member_id, user_id, milestone_value, achieved_on)
            VALUES (s.tenant_id, s.id, m.id, m.user_id, v_value, p_achieved_on)
            ON CONFLICT (streak_id, member_id, milestone_value) WHERE member_id IS NOT NULL DO NOTHING;
        ELSE
            INSERT INTO streak_milestones (tenant_id, streak_id, member_id, user_id, milestone_value, achieved_on)
            VALUES (s.tenant_id, s.id, NULL, NULL, v_value, p_achieved_on)
            ON CONFLICT (streak_id, milestone_value) WHERE member_id IS NULL DO NOTHING;
        END IF;

        IF NOT FOUND THEN
            CONTINUE;   -- already earned
        END IF;
        v_new := v_new + 1;

        IF p_member_id IS NOT NULL THEN
            -- The earner is celebrated in-app (celebrated_at IS NULL); the
            -- rest of the team hears about it when entries are shared.
            IF s.visibility = 'members' THEN
                FOR r IN
                    SELECT user_id FROM streak_members
                    WHERE streak_id = s.id AND removed_at IS NULL AND deleted_at IS NULL
                      AND user_id <> m.user_id
                LOOP
                    PERFORM public.create_user_notification(
                        s.tenant_id, r.user_id, 'streak_milestone',
                        v_name || ' hit a ' || v_value || '-day streak',
                        s.title,
                        '/streaks/' || s.id,
                        'streak', s.id,
                        jsonb_build_object('milestone', v_value, 'member_user_id', m.user_id)
                    );
                END LOOP;
            END IF;
        ELSE
            FOR r IN
                SELECT user_id FROM streak_members
                WHERE streak_id = s.id AND removed_at IS NULL AND deleted_at IS NULL
            LOOP
                PERFORM public.create_user_notification(
                    s.tenant_id, r.user_id, 'streak_team_milestone',
                    'Team streak: ' || v_value || ' days',
                    s.title,
                    '/streaks/' || s.id,
                    'streak', s.id,
                    jsonb_build_object('milestone', v_value)
                );
            END LOOP;
        END IF;
    END LOOP;

    RETURN v_new;
END;
$$;

-- ============================================================================
-- 4. COUNTS (the single source of truth)
-- ============================================================================

-- Recalculate one member's current / best count from their day rows, then
-- award milestones. Open days never break the count (spec 3.9); a missed day
-- resets it. Dates with no row (paused periods) are skipped.
CREATE OR REPLACE FUNCTION public.streak_recalc_member(
    p_member_id UUID,
    p_now TIMESTAMPTZ DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now       TIMESTAMPTZ := COALESCE(p_now, public.streak_now());
    m           streak_members%ROWTYPE;
    r           RECORD;
    v_current   INTEGER := 0;
    v_run       INTEGER := 0;
    v_max_run   INTEGER := 0;
    v_last_done DATE;
BEGIN
    SELECT * INTO m FROM streak_members WHERE id = p_member_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN 0;
    END IF;

    -- Current count: walk backwards from the newest day.
    FOR r IN
        SELECT status FROM streak_days
        WHERE member_id = p_member_id AND deleted_at IS NULL
        ORDER BY period_date DESC
    LOOP
        IF r.status = 'open' THEN
            CONTINUE;
        ELSIF r.status IN ('completed', 'restored') THEN
            v_current := v_current + 1;
        ELSE
            EXIT;   -- missed
        END IF;
    END LOOP;

    -- Longest run in the whole history (restores can lengthen past runs).
    FOR r IN
        SELECT status FROM streak_days
        WHERE member_id = p_member_id AND deleted_at IS NULL
        ORDER BY period_date ASC
    LOOP
        IF r.status IN ('completed', 'restored') THEN
            v_run := v_run + 1;
            v_max_run := GREATEST(v_max_run, v_run);
        ELSIF r.status = 'missed' THEN
            v_run := 0;
        END IF;
    END LOOP;

    SELECT MAX(period_date) INTO v_last_done
    FROM streak_days
    WHERE member_id = p_member_id AND deleted_at IS NULL AND status IN ('completed', 'restored');

    UPDATE streak_members
    SET current_count = v_current,
        best_count = GREATEST(best_count, v_max_run, v_current),
        last_completed_date = v_last_done
    WHERE id = p_member_id
      AND (current_count, best_count, last_completed_date)
          IS DISTINCT FROM (v_current, GREATEST(best_count, v_max_run, v_current), v_last_done);

    PERFORM public.streak_award_milestones(
        m.streak_id, m.id, v_current, public.streak_local_date(m.user_id, v_now)
    );

    RETURN v_current;
END;
$$;

-- Recalculate the team count: consecutive dates on which
-- (completed + restored) / (members with a day that date) >= threshold.
-- A date that is not yet qualifying but still has open days is pending and
-- does not break the count (spec 3.9).
CREATE OR REPLACE FUNCTION public.streak_recalc_team(
    p_streak_id UUID,
    p_now TIMESTAMPTZ DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    s             streaks%ROWTYPE;
    r             RECORD;
    v_current     INTEGER := 0;
    v_run         INTEGER := 0;
    v_max_run     INTEGER := 0;
    v_last_q      DATE;
    v_qualifies   BOOLEAN;
BEGIN
    SELECT * INTO s FROM streaks WHERE id = p_streak_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN 0;
    END IF;

    FOR r IN
        SELECT period_date,
               COUNT(*)                                                AS total,
               COUNT(*) FILTER (WHERE status IN ('completed', 'restored')) AS done,
               COUNT(*) FILTER (WHERE status = 'open')                  AS open_cnt
        FROM streak_days
        WHERE streak_id = p_streak_id AND deleted_at IS NULL
        GROUP BY period_date
        ORDER BY period_date DESC
    LOOP
        v_qualifies := r.done * 100 >= s.team_threshold_pct * r.total;
        IF v_qualifies THEN
            v_current := v_current + 1;
            v_last_q := COALESCE(v_last_q, r.period_date);
        ELSIF r.open_cnt > 0 THEN
            CONTINUE;   -- pending
        ELSE
            EXIT;       -- closed below threshold
        END IF;
    END LOOP;

    FOR r IN
        SELECT period_date,
               COUNT(*)                                                AS total,
               COUNT(*) FILTER (WHERE status IN ('completed', 'restored')) AS done,
               COUNT(*) FILTER (WHERE status = 'open')                  AS open_cnt
        FROM streak_days
        WHERE streak_id = p_streak_id AND deleted_at IS NULL
        GROUP BY period_date
        ORDER BY period_date ASC
    LOOP
        IF r.done * 100 >= s.team_threshold_pct * r.total THEN
            v_run := v_run + 1;
            v_max_run := GREATEST(v_max_run, v_run);
        ELSIF r.open_cnt = 0 THEN
            v_run := 0;
        END IF;
    END LOOP;

    UPDATE streaks
    SET team_current_count = v_current,
        team_best_count = GREATEST(team_best_count, v_max_run, v_current),
        team_last_qualified_date = COALESCE(v_last_q, team_last_qualified_date)
    WHERE id = p_streak_id
      AND (team_current_count, team_best_count, team_last_qualified_date)
          IS DISTINCT FROM (v_current, GREATEST(team_best_count, v_max_run, v_current),
                            COALESCE(v_last_q, team_last_qualified_date));

    PERFORM public.streak_award_milestones(p_streak_id, NULL, v_current, v_last_q);

    RETURN v_current;
END;
$$;

-- Full recalculation of a streak: every member (including removed members,
-- whose history still counts) and the team. Used by restores and repairs.
CREATE OR REPLACE FUNCTION public.streak_recalc_streak(
    p_streak_id UUID,
    p_now TIMESTAMPTZ DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now TIMESTAMPTZ := COALESCE(p_now, public.streak_now());
    r     RECORD;
BEGIN
    FOR r IN SELECT id FROM streak_members WHERE streak_id = p_streak_id AND deleted_at IS NULL LOOP
        PERFORM public.streak_recalc_member(r.id, v_now);
    END LOOP;
    PERFORM public.streak_recalc_team(p_streak_id, v_now);
END;
$$;

-- Mark every open day whose window has passed (closes_at <= p_now) and that
-- has no entry as missed, then recalculate the affected members and teams.
-- Idempotent and catches up on any backlog. Returns days marked missed.
CREATE OR REPLACE FUNCTION public.streak_close_overdue_days(
    p_now TIMESTAMPTZ DEFAULT NULL,
    p_streak_id UUID DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now     TIMESTAMPTZ := COALESCE(p_now, public.streak_now());
    v_count   INTEGER;
    v_members UUID[];
    v_streaks UUID[];
    v_id      UUID;
BEGIN
    WITH closed AS (
        UPDATE streak_days d
        SET status = 'missed'
        WHERE d.status = 'open'
          AND d.deleted_at IS NULL
          AND d.closes_at <= v_now
          AND (p_streak_id IS NULL OR d.streak_id = p_streak_id)
          AND NOT EXISTS (
            SELECT 1 FROM streak_entries e
            WHERE e.streak_day_id = d.id AND e.deleted_at IS NULL
          )
        RETURNING d.member_id, d.streak_id
    )
    SELECT COUNT(*)::int,
           COALESCE(array_agg(DISTINCT member_id), ARRAY[]::uuid[]),
           COALESCE(array_agg(DISTINCT streak_id), ARRAY[]::uuid[])
      INTO v_count, v_members, v_streaks
      FROM closed;

    FOREACH v_id IN ARRAY v_members LOOP
        PERFORM public.streak_recalc_member(v_id, v_now);
    END LOOP;
    FOREACH v_id IN ARRAY v_streaks LOOP
        PERFORM public.streak_recalc_team(v_id, v_now);
    END LOOP;

    RETURN v_count;
END;
$$;

-- ============================================================================
-- 5. ENTRY TRIGGERS (enforce the rules for every write path, incl. email)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.streak_entries_before_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now   TIMESTAMPTZ := public.streak_now();
    d       streak_days%ROWTYPE;
    m       streak_members%ROWTYPE;
    s       streaks%ROWTYPE;
    v_plain TEXT;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        -- Identity of an entry never changes.
        NEW.streak_day_id    := OLD.streak_day_id;
        NEW.streak_id        := OLD.streak_id;
        NEW.user_id          := OLD.user_id;
        NEW.source           := OLD.source;
        NEW.email_message_id := OLD.email_message_id;

        IF OLD.deleted_at IS NOT NULL THEN
            RAISE EXCEPTION 'This entry was deleted' USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    SELECT * INTO d FROM streak_days WHERE id = NEW.streak_day_id;
    IF NOT FOUND OR d.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'Streak day not found' USING ERRCODE = 'foreign_key_violation';
    END IF;

    IF v_now >= d.closes_at OR v_now < d.opens_at THEN
        RAISE EXCEPTION 'This day is closed. Entries are locked after % (%).',
            to_char(d.closes_at AT TIME ZONE d.timezone, 'Dy Mon DD HH24:MI'), d.timezone
            USING ERRCODE = 'check_violation', HINT = 'streak_day_closed';
    END IF;

    IF TG_OP = 'INSERT' THEN
        SELECT * INTO m FROM streak_members WHERE id = d.member_id;
        SELECT * INTO s FROM streaks WHERE id = d.streak_id;

        IF NEW.user_id IS DISTINCT FROM d.user_id OR NEW.streak_id IS DISTINCT FROM d.streak_id THEN
            RAISE EXCEPTION 'Entries can only be added to your own day'
                USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF d.status NOT IN ('open', 'completed') THEN
            RAISE EXCEPTION 'This day is closed' USING ERRCODE = 'check_violation', HINT = 'streak_day_closed';
        END IF;
        IF m.removed_at IS NOT NULL OR m.deleted_at IS NOT NULL THEN
            RAISE EXCEPTION 'You are no longer a member of this streak' USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF s.status <> 'active' OR s.deleted_at IS NOT NULL THEN
            RAISE EXCEPTION 'This streak is %', s.status USING ERRCODE = 'check_violation';
        END IF;

        NEW.tenant_id  := d.tenant_id;
        NEW.created_by := COALESCE(NEW.created_by, auth.uid(), d.user_id);
    END IF;

    -- Content rules (skip for pure soft-deletes).
    IF TG_OP = 'INSERT' OR NEW.content IS DISTINCT FROM OLD.content THEN
        IF s.id IS NULL THEN
            SELECT * INTO s FROM streaks WHERE id = d.streak_id;
        END IF;

        v_plain := public.streak_plain_text(NEW.content);
        IF v_plain = '' THEN
            RAISE EXCEPTION 'Write something about what you did'
                USING ERRCODE = 'check_violation', HINT = 'streak_entry_empty';
        END IF;
        IF char_length(v_plain) < s.min_entry_chars THEN
            RAISE EXCEPTION 'Entries for this streak need at least % characters (this one has %)',
                s.min_entry_chars, char_length(v_plain)
                USING ERRCODE = 'check_violation', HINT = 'streak_entry_too_short';
        END IF;
        NEW.plain_text_length := char_length(v_plain);

        IF TG_OP = 'UPDATE' THEN
            NEW.edited_at := v_now;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS streak_entries_before_write ON streak_entries;
CREATE TRIGGER streak_entries_before_write
    BEFORE INSERT OR UPDATE ON streak_entries
    FOR EACH ROW
    EXECUTE FUNCTION public.streak_entries_before_write();

-- After an entry is added or deleted: complete / re-open the day and
-- recalculate counts.
CREATE OR REPLACE FUNCTION public.streak_entries_after_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now   TIMESTAMPTZ := public.streak_now();
    d       streak_days%ROWTYPE;
    v_live  INTEGER;
BEGIN
    SELECT * INTO d FROM streak_days WHERE id = NEW.streak_day_id FOR UPDATE;

    IF TG_OP = 'INSERT' THEN
        IF d.status = 'open' THEN
            UPDATE streak_days
            SET status = 'completed', completed_at = v_now, completed_via = NEW.source
            WHERE id = d.id;
        ELSE
            RETURN NULL;    -- additional entry, counts unchanged
        END IF;
    ELSIF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
        SELECT COUNT(*) INTO v_live FROM streak_entries
        WHERE streak_day_id = d.id AND deleted_at IS NULL;
        IF v_live = 0 AND d.status = 'completed' THEN
            UPDATE streak_days
            SET status = 'open', completed_at = NULL, completed_via = NULL
            WHERE id = d.id;
        ELSE
            RETURN NULL;
        END IF;
    ELSE
        RETURN NULL;        -- content edit
    END IF;

    PERFORM public.streak_recalc_member(d.member_id, v_now);
    PERFORM public.streak_recalc_team(d.streak_id, v_now);
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS streak_entries_after_write ON streak_entries;
CREATE TRIGGER streak_entries_after_write
    AFTER INSERT OR UPDATE OF deleted_at ON streak_entries
    FOR EACH ROW
    EXECUTE FUNCTION public.streak_entries_after_write();

-- Threshold changes re-score the team.
CREATE OR REPLACE FUNCTION public.streaks_after_settings_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    PERFORM public.streak_recalc_team(NEW.id, public.streak_now());
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS streaks_after_threshold_change ON streaks;
CREATE TRIGGER streaks_after_threshold_change
    AFTER UPDATE OF team_threshold_pct ON streaks
    FOR EACH ROW
    WHEN (OLD.team_threshold_pct IS DISTINCT FROM NEW.team_threshold_pct)
    EXECUTE FUNCTION public.streaks_after_settings_change();

-- ============================================================================
-- 6. RPCs (called by the app; each checks permissions itself)
-- ============================================================================

-- Internal users of the tenant only (never client_user).
CREATE OR REPLACE FUNCTION public.streak_user_is_internal_member(p_tenant_id UUID, p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1 FROM tenant_users
        WHERE tenant_id = p_tenant_id AND user_id = p_user_id
          AND status = 'active'
          AND role IN ('org_admin', 'org_user', 'sys_admin')
    )
$$;

-- Add one member (internal helper). Returns the membership id.
CREATE OR REPLACE FUNCTION public.streak_add_member_internal(
    p_streak_id UUID,
    p_user_id   UUID,
    p_now       TIMESTAMPTZ
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    s     streaks%ROWTYPE;
    v_id  UUID;
BEGIN
    SELECT * INTO s FROM streaks WHERE id = p_streak_id;

    IF NOT public.streak_user_is_internal_member(s.tenant_id, p_user_id) THEN
        RAISE EXCEPTION 'Only internal team members of this organization can join a streak'
            USING ERRCODE = 'check_violation';
    END IF;

    SELECT id INTO v_id FROM streak_members
    WHERE streak_id = p_streak_id AND user_id = p_user_id
      AND removed_at IS NULL AND deleted_at IS NULL;
    IF FOUND THEN
        RETURN v_id;
    END IF;

    INSERT INTO streak_members (tenant_id, streak_id, user_id, joined_on, created_by)
    VALUES (s.tenant_id, s.id, p_user_id, public.streak_local_date(p_user_id, p_now), auth.uid())
    RETURNING id INTO v_id;

    PERFORM public.streak_ensure_member_days(v_id, p_now);
    RETURN v_id;
END;
$$;

-- Create a streak with its members and today's day rows, atomically.
-- org_user: may only create streaks where they are the only member.
CREATE OR REPLACE FUNCTION public.streak_create(
    p_tenant_id             UUID,
    p_title                 TEXT,
    p_description           TEXT    DEFAULT NULL,
    p_member_user_ids       UUID[]  DEFAULT NULL,
    p_grace_minutes         INTEGER DEFAULT 360,
    p_default_reminder_time TIME    DEFAULT '20:00',
    p_last_call_enabled     BOOLEAN DEFAULT TRUE,
    p_min_entry_chars       INTEGER DEFAULT 0,
    p_visibility            TEXT    DEFAULT 'members',
    p_team_threshold_pct    INTEGER DEFAULT 100,
    p_start_date            DATE    DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid     UUID := auth.uid();
    v_now     TIMESTAMPTZ := public.streak_now();
    v_members UUID[];
    v_today   DATE;
    v_start   DATE;
    v_id      UUID;
    v_user    UUID;
BEGIN
    IF v_uid IS NULL OR NOT public.streak_is_internal(p_tenant_id) THEN
        RAISE EXCEPTION 'Not allowed to create streaks in this organization'
            USING ERRCODE = 'insufficient_privilege';
    END IF;

    v_members := ARRAY(SELECT DISTINCT u FROM unnest(COALESCE(p_member_user_ids, ARRAY[v_uid])) AS u WHERE u IS NOT NULL);
    IF cardinality(v_members) = 0 THEN
        RAISE EXCEPTION 'A streak needs at least one member' USING ERRCODE = 'check_violation';
    END IF;

    IF NOT public.streak_is_admin(p_tenant_id) AND v_members <> ARRAY[v_uid] THEN
        RAISE EXCEPTION 'You can only create streaks for yourself. Ask an admin to create a team streak.'
            USING ERRCODE = 'insufficient_privilege';
    END IF;

    v_today := public.streak_local_date(v_uid, v_now);
    v_start := COALESCE(p_start_date, v_today);
    IF v_start < v_today THEN
        RAISE EXCEPTION 'The start date cannot be in the past' USING ERRCODE = 'check_violation';
    END IF;

    INSERT INTO streaks (
        tenant_id, title, description, grace_minutes, default_reminder_time,
        last_call_enabled, min_entry_chars, visibility, team_threshold_pct,
        start_date, created_by, updated_by
    ) VALUES (
        p_tenant_id, btrim(p_title), p_description, p_grace_minutes, p_default_reminder_time,
        p_last_call_enabled, p_min_entry_chars, p_visibility, p_team_threshold_pct,
        v_start, v_uid, v_uid
    )
    RETURNING id INTO v_id;

    FOREACH v_user IN ARRAY v_members LOOP
        PERFORM public.streak_add_member_internal(v_id, v_user, v_now);
    END LOOP;

    RETURN v_id;
END;
$$;

-- Add members to an existing streak (org_admin only).
CREATE OR REPLACE FUNCTION public.streak_add_members(p_streak_id UUID, p_user_ids UUID[])
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    s       streaks%ROWTYPE;
    v_user  UUID;
    v_n     INTEGER := 0;
BEGIN
    SELECT * INTO s FROM streaks WHERE id = p_streak_id AND deleted_at IS NULL;
    IF NOT FOUND OR NOT public.streak_is_admin(s.tenant_id) THEN
        RAISE EXCEPTION 'Only an admin can manage streak members' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF s.status = 'archived' THEN
        RAISE EXCEPTION 'This streak is archived' USING ERRCODE = 'check_violation';
    END IF;

    FOREACH v_user IN ARRAY COALESCE(p_user_ids, ARRAY[]::uuid[]) LOOP
        PERFORM public.streak_add_member_internal(p_streak_id, v_user, public.streak_now());
        v_n := v_n + 1;
    END LOOP;

    PERFORM public.streak_recalc_team(p_streak_id);
    RETURN v_n;
END;
$$;

-- Soft-remove a member (org_admin only). History stays; today's still-open,
-- empty day is withdrawn so it neither counts against the team nor gets
-- reminders.
CREATE OR REPLACE FUNCTION public.streak_remove_member(p_member_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    m streak_members%ROWTYPE;
BEGIN
    SELECT * INTO m FROM streak_members WHERE id = p_member_id AND deleted_at IS NULL;
    IF NOT FOUND OR NOT public.streak_is_admin(m.tenant_id) THEN
        RAISE EXCEPTION 'Only an admin can manage streak members' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF m.removed_at IS NOT NULL THEN
        RETURN;
    END IF;

    UPDATE streak_members SET removed_at = public.streak_now() WHERE id = p_member_id;

    UPDATE streak_days SET deleted_at = public.streak_now()
    WHERE member_id = p_member_id AND status = 'open' AND deleted_at IS NULL;

    PERFORM public.streak_recalc_team(m.streak_id);
END;
$$;

-- Pause, resume or archive (org_admin only). Pausing/archiving withdraws
-- open empty days and freezes counts; resuming starts fresh from today
-- (paused dates are never back-filled as missed).
CREATE OR REPLACE FUNCTION public.streak_set_status(p_streak_id UUID, p_status TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    s     streaks%ROWTYPE;
    v_now TIMESTAMPTZ := public.streak_now();
BEGIN
    SELECT * INTO s FROM streaks WHERE id = p_streak_id AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND OR NOT public.streak_is_admin(s.tenant_id) THEN
        RAISE EXCEPTION 'Only an admin can pause, resume or archive a streak'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_status NOT IN ('active', 'paused', 'archived') THEN
        RAISE EXCEPTION 'Unknown status %', p_status USING ERRCODE = 'check_violation';
    END IF;
    IF p_status = s.status THEN
        RETURN;
    END IF;

    IF p_status IN ('paused', 'archived') THEN
        UPDATE streaks
        SET status = p_status,
            paused_at   = CASE WHEN p_status = 'paused'   THEN v_now ELSE paused_at END,
            archived_at = CASE WHEN p_status = 'archived' THEN v_now ELSE archived_at END
        WHERE id = p_streak_id;

        UPDATE streak_days SET deleted_at = v_now
        WHERE streak_id = p_streak_id AND status = 'open' AND deleted_at IS NULL;

        PERFORM public.streak_recalc_team(p_streak_id, v_now);
    ELSE
        UPDATE streaks
        SET status = 'active', resumed_at = v_now, archived_at = NULL
        WHERE id = p_streak_id;

        PERFORM public.streak_ensure_all_days(v_now, p_streak_id);
    END IF;
END;
$$;

-- Log an entry from the app. Resolves the day per spec 3.7 unless the caller
-- picks one explicitly (e.g. "today" while yesterday is in grace).
-- Returns the day, the updated count and any milestones not yet celebrated.
CREATE OR REPLACE FUNCTION public.streak_log_entry(
    p_streak_id UUID,
    p_content   TEXT,
    p_day_id    UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid    UUID := auth.uid();
    v_now    TIMESTAMPTZ := public.streak_now();
    m        streak_members%ROWTYPE;
    d        streak_days%ROWTYPE;
    v_day    UUID;
    v_entry  UUID;
BEGIN
    SELECT * INTO m FROM streak_members
    WHERE streak_id = p_streak_id AND user_id = v_uid
      AND removed_at IS NULL AND deleted_at IS NULL;
    IF NOT FOUND OR NOT public.streak_is_internal(m.tenant_id) THEN
        RAISE EXCEPTION 'You are not a member of this streak' USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF p_day_id IS NOT NULL THEN
        PERFORM public.streak_ensure_member_days(m.id, v_now);
        SELECT * INTO d FROM streak_days WHERE id = p_day_id AND member_id = m.id AND deleted_at IS NULL;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'That day does not belong to you' USING ERRCODE = 'insufficient_privilege';
        END IF;
        v_day := d.id;
    ELSE
        v_day := public.streak_resolve_entry_day(m.id, v_now);
        IF v_day IS NULL THEN
            RAISE EXCEPTION 'There is no open day to log for' USING ERRCODE = 'check_violation',
                HINT = 'streak_day_closed';
        END IF;
    END IF;

    INSERT INTO streak_entries (tenant_id, streak_day_id, streak_id, user_id, content, source, created_by)
    VALUES (m.tenant_id, v_day, p_streak_id, v_uid, p_content, 'app', v_uid)
    RETURNING id INTO v_entry;

    SELECT * INTO d FROM streak_days WHERE id = v_day;
    SELECT * INTO m FROM streak_members WHERE id = m.id;

    RETURN jsonb_build_object(
        'entry_id', v_entry,
        'day_id', d.id,
        'period_date', d.period_date,
        'day_status', d.status,
        'closes_at', d.closes_at,
        'current_count', m.current_count,
        'best_count', m.best_count,
        'uncelebrated_milestones', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', ms.id, 'value', ms.milestone_value) ORDER BY ms.milestone_value)
            FROM streak_milestones ms
            WHERE ms.member_id = m.id AND ms.celebrated_at IS NULL AND ms.deleted_at IS NULL
        ), '[]'::jsonb)
    );
END;
$$;

-- Edit your own entry until its day closes (the trigger enforces the window).
CREATE OR REPLACE FUNCTION public.streak_update_entry(p_entry_id UUID, p_content TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    UPDATE streak_entries
    SET content = p_content
    WHERE id = p_entry_id AND user_id = auth.uid() AND deleted_at IS NULL
      AND public.streak_is_internal(tenant_id);
    IF NOT FOUND THEN
        RAISE EXCEPTION 'You can only edit your own entries' USING ERRCODE = 'insufficient_privilege';
    END IF;
END;
$$;

-- Delete your own entry until its day closes. Deleting the last entry
-- returns the day to open.
CREATE OR REPLACE FUNCTION public.streak_delete_entry(p_entry_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    UPDATE streak_entries
    SET deleted_at = public.streak_now()
    WHERE id = p_entry_id AND user_id = auth.uid() AND deleted_at IS NULL
      AND public.streak_is_internal(tenant_id);
    IF NOT FOUND THEN
        RAISE EXCEPTION 'You can only delete your own entries' USING ERRCODE = 'insufficient_privilege';
    END IF;
END;
$$;

-- Restore a missed day (org_admin only) with a required reason, then fully
-- recalculate the streak.
CREATE OR REPLACE FUNCTION public.streak_restore_day(p_day_id UUID, p_reason TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    d     streak_days%ROWTYPE;
    v_now TIMESTAMPTZ := public.streak_now();
BEGIN
    SELECT * INTO d FROM streak_days WHERE id = p_day_id AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND OR NOT public.streak_is_admin(d.tenant_id) THEN
        RAISE EXCEPTION 'Only an admin can restore a day' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF d.status <> 'missed' THEN
        RAISE EXCEPTION 'Only missed days can be restored' USING ERRCODE = 'check_violation';
    END IF;
    IF btrim(COALESCE(p_reason, '')) = '' THEN
        RAISE EXCEPTION 'A reason is required to restore a day' USING ERRCODE = 'check_violation';
    END IF;

    UPDATE streak_days
    SET status = 'restored', restored_by = auth.uid(), restored_at = v_now,
        restore_reason = btrim(p_reason)
    WHERE id = p_day_id;

    PERFORM public.streak_recalc_streak(d.streak_id, v_now);
END;
$$;

-- Nudge a teammate who has not logged today ('members' visibility only).
CREATE OR REPLACE FUNCTION public.streak_send_nudge(p_streak_id UUID, p_to_user_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid   UUID := auth.uid();
    v_now   TIMESTAMPTZ := public.streak_now();
    s       streaks%ROWTYPE;
    v_date  DATE;
    v_id    UUID;
BEGIN
    SELECT * INTO s FROM streaks WHERE id = p_streak_id AND deleted_at IS NULL;
    IF NOT FOUND OR s.status <> 'active' THEN
        RAISE EXCEPTION 'This streak is not active' USING ERRCODE = 'check_violation';
    END IF;
    IF s.visibility <> 'members' THEN
        RAISE EXCEPTION 'Nudges are only available when members can see each other'
            USING ERRCODE = 'check_violation';
    END IF;
    IF p_to_user_id = v_uid THEN
        RAISE EXCEPTION 'You cannot nudge yourself' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT public.streak_is_internal(s.tenant_id) OR NOT EXISTS (
        SELECT 1 FROM streak_members
        WHERE streak_id = s.id AND user_id = v_uid AND removed_at IS NULL AND deleted_at IS NULL
    ) THEN
        RAISE EXCEPTION 'Only streak members can nudge' USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- The recipient must have an open (not yet logged) day right now.
    SELECT d.period_date INTO v_date
    FROM streak_days d
    JOIN streak_members m ON m.id = d.member_id
    WHERE d.streak_id = s.id AND d.user_id = p_to_user_id
      AND m.removed_at IS NULL AND m.deleted_at IS NULL
      AND d.deleted_at IS NULL AND d.status = 'open'
      AND d.opens_at <= v_now AND v_now < d.closes_at
    ORDER BY d.period_date ASC
    LIMIT 1;
    IF v_date IS NULL THEN
        RAISE EXCEPTION 'They have already logged' USING ERRCODE = 'check_violation';
    END IF;

    v_date := public.streak_local_date(p_to_user_id, v_now);

    BEGIN
        INSERT INTO streak_nudges (tenant_id, streak_id, from_user_id, to_user_id, period_date, created_by)
        VALUES (s.tenant_id, s.id, v_uid, p_to_user_id, v_date, v_uid)
        RETURNING id INTO v_id;
    EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'You already nudged them today' USING ERRCODE = 'check_violation',
            HINT = 'streak_nudge_limit';
    END;

    PERFORM public.create_user_notification(
        s.tenant_id, p_to_user_id, 'streak_nudge',
        public.streak_user_name(v_uid) || ' nudged you',
        'Log today for ' || s.title,
        '/streaks/' || s.id || '?log=1',
        'streak', s.id,
        jsonb_build_object('from_user_id', v_uid),
        v_uid
    );

    RETURN v_id;
END;
$$;

-- Mark milestones as celebrated after the UI showed them.
CREATE OR REPLACE FUNCTION public.streak_mark_milestones_celebrated(p_ids UUID[])
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_n INTEGER;
BEGIN
    UPDATE streak_milestones
    SET celebrated_at = public.streak_now()
    WHERE id = ANY(p_ids) AND user_id = auth.uid() AND celebrated_at IS NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
END;
$$;

-- ============================================================================
-- 7. GRANTS
-- ============================================================================
-- Supabase's default privileges grant EXECUTE on new public functions to
-- anon and authenticated directly, so revoking from PUBLIC alone is not
-- enough: every REVOKE below names those roles too.
-- Internal (job / service) functions: not callable by app users.
REVOKE ALL ON FUNCTION public.streak_user_name(UUID)                              FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_ensure_day(UUID, DATE)                       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_ensure_member_days(UUID, TIMESTAMPTZ)        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_ensure_all_days(TIMESTAMPTZ, UUID)           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_resolve_entry_day(UUID, TIMESTAMPTZ)         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_award_milestones(UUID, UUID, INTEGER, DATE)  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_recalc_member(UUID, TIMESTAMPTZ)             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_recalc_team(UUID, TIMESTAMPTZ)               FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_recalc_streak(UUID, TIMESTAMPTZ)             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_close_overdue_days(TIMESTAMPTZ, UUID)        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_add_member_internal(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_user_is_internal_member(UUID, UUID)          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_entries_before_write()                       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_entries_after_write()                        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streaks_after_settings_change()                     FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.streak_user_name(UUID)                              TO service_role;
GRANT EXECUTE ON FUNCTION public.streak_ensure_day(UUID, DATE)                       TO service_role;
GRANT EXECUTE ON FUNCTION public.streak_ensure_member_days(UUID, TIMESTAMPTZ)        TO service_role;
GRANT EXECUTE ON FUNCTION public.streak_ensure_all_days(TIMESTAMPTZ, UUID)           TO service_role;
GRANT EXECUTE ON FUNCTION public.streak_resolve_entry_day(UUID, TIMESTAMPTZ)         TO service_role;
GRANT EXECUTE ON FUNCTION public.streak_award_milestones(UUID, UUID, INTEGER, DATE)  TO service_role;
GRANT EXECUTE ON FUNCTION public.streak_recalc_member(UUID, TIMESTAMPTZ)             TO service_role;
GRANT EXECUTE ON FUNCTION public.streak_recalc_team(UUID, TIMESTAMPTZ)               TO service_role;
GRANT EXECUTE ON FUNCTION public.streak_recalc_streak(UUID, TIMESTAMPTZ)             TO service_role;
GRANT EXECUTE ON FUNCTION public.streak_close_overdue_days(TIMESTAMPTZ, UUID)        TO service_role;
GRANT EXECUTE ON FUNCTION public.streak_add_member_internal(UUID, UUID, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.streak_user_is_internal_member(UUID, UUID)          TO service_role;

-- App RPCs.
REVOKE ALL ON FUNCTION public.streak_create(UUID, TEXT, TEXT, UUID[], INTEGER, TIME, BOOLEAN, INTEGER, TEXT, INTEGER, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_add_members(UUID, UUID[])           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_remove_member(UUID)                 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_set_status(UUID, TEXT)              FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_log_entry(UUID, TEXT, UUID)         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_update_entry(UUID, TEXT)            FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_delete_entry(UUID)                  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_restore_day(UUID, TEXT)             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_send_nudge(UUID, UUID)              FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_mark_milestones_celebrated(UUID[])  FROM PUBLIC, anon, authenticated;

-- (Supabase grants new functions to anon by default; the REVOKEs above
-- removed that, and only authenticated + service_role get them back.)
GRANT EXECUTE ON FUNCTION public.streak_create(UUID, TEXT, TEXT, UUID[], INTEGER, TIME, BOOLEAN, INTEGER, TEXT, INTEGER, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.streak_add_members(UUID, UUID[])           TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.streak_remove_member(UUID)                 TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.streak_set_status(UUID, TEXT)              TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.streak_log_entry(UUID, TEXT, UUID)         TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.streak_update_entry(UUID, TEXT)            TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.streak_delete_entry(UUID)                  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.streak_restore_day(UUID, TEXT)             TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.streak_send_nudge(UUID, UUID)              TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.streak_mark_milestones_celebrated(UUID[])  TO authenticated, service_role;
