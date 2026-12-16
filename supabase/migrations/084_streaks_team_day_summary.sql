-- Migration 084: Streaks team day summary email (feedback FB-001)
--
-- When the last member of a team streak logs a day (every member's day for
-- that date is completed), each active member gets one summary email with
-- the team's day number and everyone's notes for that day.
--
--   AFTER UPDATE OF status ON streak_days -> queue 'team_day' (one per member)
--
-- Rules:
--   * Only team streaks (two or more member days on that date).
--   * Only on the transition open -> completed, and only when no day for that
--     date is still open, missed or anything else. A day restored later never
--     sends a late summary.
--   * Never twice: dedupe key team_day:<streak>:<date>:<user>. Deleting the
--     last note and logging again does not resend.
--   * Notes are included only when the streak's visibility is 'members'. With
--     'admins' visibility the email lists who logged, without the notes.
--   * A team milestone reached by the same log is folded into the summary:
--     the separate team_milestone email is skipped when a summary for that
--     member was queued within two hours of it.
-- Additive: widens one CHECK, adds one trigger, replaces streak_email_claim.

-- ============================================================================
-- 1. New outbox kind
-- ============================================================================
ALTER TABLE streak_email_outbox DROP CONSTRAINT IF EXISTS streak_email_outbox_kind_check;
ALTER TABLE streak_email_outbox ADD CONSTRAINT streak_email_outbox_kind_check
  CHECK (kind IN ('reminder', 'last_call', 'nudge', 'milestone', 'team_milestone', 'test', 'team_day'));

-- ============================================================================
-- 2. Queue the summary when the last member logs
-- ============================================================================
CREATE OR REPLACE FUNCTION public.streak_days_queue_team_day()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_total   INTEGER;
    v_done    INTEGER;
    v_queued  INTEGER;
BEGIN
    IF NOT (OLD.status = 'open' AND NEW.status = 'completed') OR NEW.deleted_at IS NOT NULL THEN
        RETURN NULL;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM streaks s
                   WHERE s.id = NEW.streak_id AND s.deleted_at IS NULL AND s.status = 'active') THEN
        RETURN NULL;
    END IF;

    SELECT count(*), count(*) FILTER (WHERE d.status IN ('completed', 'restored'))
    INTO v_total, v_done
    FROM streak_days d
    JOIN streak_members m ON m.id = d.member_id
    WHERE d.streak_id = NEW.streak_id AND d.period_date = NEW.period_date
      AND d.deleted_at IS NULL AND m.removed_at IS NULL AND m.deleted_at IS NULL;

    IF v_total < 2 OR v_done < v_total THEN
        RETURN NULL;
    END IF;

    INSERT INTO streak_email_outbox (tenant_id, streak_id, streak_day_id, user_id, kind, dedupe_key, data, scheduled_at)
    SELECT NEW.tenant_id, NEW.streak_id, d.id, m.user_id, 'team_day',
           'team_day:' || NEW.streak_id || ':' || NEW.period_date || ':' || m.user_id,
           jsonb_build_object('period_date', NEW.period_date),
           public.streak_now()
    FROM streak_days d
    JOIN streak_members m ON m.id = d.member_id
    WHERE d.streak_id = NEW.streak_id AND d.period_date = NEW.period_date
      AND d.deleted_at IS NULL AND m.removed_at IS NULL AND m.deleted_at IS NULL
    ON CONFLICT (dedupe_key) DO NOTHING;

    GET DIAGNOSTICS v_queued = ROW_COUNT;
    IF v_queued > 0 THEN
        PERFORM public.streak_email_kick();
    END IF;
    RETURN NULL;
EXCEPTION WHEN OTHERS THEN
    -- Never block a log because the summary could not be queued.
    RAISE WARNING 'streak_days_queue_team_day error: %', SQLERRM;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS streak_days_queue_team_day_trg ON streak_days;
CREATE TRIGGER streak_days_queue_team_day_trg
  AFTER UPDATE OF status ON streak_days
  FOR EACH ROW EXECUTE FUNCTION public.streak_days_queue_team_day();

REVOKE ALL ON FUNCTION public.streak_days_queue_team_day() FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 3. Claim: team_day rows carry the day's notes; team milestones fold in
-- ============================================================================
CREATE OR REPLACE FUNCTION public.streak_email_claim(p_limit INTEGER DEFAULT 25, p_now TIMESTAMPTZ DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now     TIMESTAMPTZ := COALESCE(p_now, public.streak_now());
    v_out     JSONB := '[]'::jsonb;
    v_reason  TEXT;
    v_logged  INTEGER;
    v_total   INTEGER;
    v_day_link UUID;
    v_entries JSONB;
    r         RECORD;
BEGIN
    UPDATE streak_email_outbox
    SET status = 'failed', reason = 'No result from the sender within 15 minutes; not retried to avoid a duplicate'
    WHERE status = 'sending' AND claimed_at < v_now - INTERVAL '15 minutes';

    FOR r IN
        SELECT o.id, o.kind, o.data, o.streak_day_id, o.user_id, o.tenant_id, o.scheduled_at,
               s.id AS streak_id, s.title, s.status AS streak_status, s.deleted_at AS streak_deleted,
               s.grace_minutes, s.visibility, s.team_current_count, s.team_best_count,
               u.email, up.first_name,
               m.id AS member_id, m.removed_at, m.deleted_at AS member_deleted, m.reminders_enabled,
               m.current_count, m.best_count,
               d.status AS day_status, d.deleted_at AS day_deleted, d.period_date, d.due_at, d.closes_at,
               d.timezone
        FROM streak_email_outbox o
        JOIN streaks s ON s.id = o.streak_id
        LEFT JOIN auth.users u ON u.id = o.user_id
        LEFT JOIN user_profiles up ON up.user_id = o.user_id
        LEFT JOIN streak_days d ON d.id = o.streak_day_id
        -- Exactly one membership per email. A person removed and re-added has
        -- two rows; prefer the one that owns the email's day, then the active one.
        LEFT JOIN LATERAL (
            SELECT sm.id, sm.removed_at, sm.deleted_at, sm.reminders_enabled,
                   sm.current_count, sm.best_count
            FROM streak_members sm
            WHERE sm.streak_id = o.streak_id AND sm.user_id = o.user_id AND sm.deleted_at IS NULL
            ORDER BY (sm.id = d.member_id) DESC NULLS LAST, (sm.removed_at IS NULL) DESC, sm.created_at DESC
            LIMIT 1
        ) m ON TRUE
        WHERE o.status = 'pending' AND o.deleted_at IS NULL AND o.scheduled_at <= v_now
        ORDER BY o.scheduled_at, o.id
        LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 25), 100))
        FOR UPDATE OF o SKIP LOCKED
    LOOP
        v_reason := NULL;

        IF COALESCE(btrim(r.email), '') = '' THEN
            v_reason := 'Recipient has no email address';
        ELSIF r.streak_deleted IS NOT NULL THEN
            v_reason := 'Streak deleted';
        ELSIF r.kind IN ('reminder', 'last_call', 'nudge') THEN
            IF r.streak_status <> 'active' THEN
                v_reason := 'Streak is ' || r.streak_status;
            ELSIF r.member_id IS NULL OR r.removed_at IS NOT NULL THEN
                v_reason := 'No longer a member';
            ELSIF NOT r.reminders_enabled THEN
                v_reason := 'Member turned reminders off';
            ELSIF r.streak_day_id IS NULL OR r.day_deleted IS NOT NULL THEN
                v_reason := 'Day no longer exists';
            ELSIF r.day_status <> 'open' THEN
                v_reason := 'Day already ' || r.day_status;
            ELSIF r.kind = 'reminder' AND v_now >= r.due_at THEN
                v_reason := 'Reminder window passed (the day has ended)';
            ELSIF v_now >= r.closes_at THEN
                v_reason := 'Day closed';
            END IF;
        ELSIF r.kind IN ('milestone', 'team_milestone', 'team_day') THEN
            IF r.member_id IS NULL OR r.removed_at IS NOT NULL THEN
                v_reason := 'No longer a member';
            ELSIF r.kind = 'team_milestone' AND EXISTS (
                SELECT 1 FROM streak_email_outbox t
                WHERE t.kind = 'team_day' AND t.streak_id = r.streak_id AND t.user_id = r.user_id
                  AND t.status IN ('pending', 'sending', 'sent') AND t.deleted_at IS NULL
                  AND t.scheduled_at BETWEEN r.scheduled_at - INTERVAL '2 hours' AND r.scheduled_at + INTERVAL '2 hours'
            ) THEN
                v_reason := 'Covered by the team day summary';
            ELSIF r.kind = 'team_day' AND (r.streak_day_id IS NULL OR r.day_deleted IS NOT NULL) THEN
                v_reason := 'Day no longer exists';
            END IF;
        END IF;

        IF v_reason IS NOT NULL THEN
            UPDATE streak_email_outbox SET status = 'skipped', reason = v_reason, to_email = r.email
            WHERE id = r.id;
            CONTINUE;
        END IF;

        -- Team status for the email's day (the recipient's local date).
        v_logged := NULL; v_total := NULL;
        IF r.period_date IS NOT NULL THEN
            SELECT count(*) FILTER (WHERE d2.status IN ('completed', 'restored')), count(*)
            INTO v_logged, v_total
            FROM streak_days d2
            JOIN streak_members m2 ON m2.id = d2.member_id
            WHERE d2.streak_id = r.streak_id AND d2.period_date = r.period_date
              AND d2.deleted_at IS NULL AND m2.removed_at IS NULL AND m2.deleted_at IS NULL;
        END IF;

        -- Team day summary: every active member's notes for the date, in the
        -- order they completed the day. Notes only with 'members' visibility.
        v_entries := NULL;
        IF r.kind = 'team_day' THEN
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                       'user_id', x.user_id,
                       'name', public.streak_user_name(x.user_id),
                       'is_you', x.user_id = r.user_id,
                       'count', x.current_count,
                       'completed_at', x.completed_at,
                       'notes', x.notes
                   ) ORDER BY x.completed_at NULLS LAST, x.user_id), '[]'::jsonb)
            INTO v_entries
            FROM (
                SELECT m3.user_id, m3.current_count, d3.completed_at,
                       CASE WHEN r.visibility = 'members' THEN (
                           SELECT COALESCE(jsonb_agg(jsonb_build_object('html', e.content, 'source', e.source)
                                                     ORDER BY e.created_at), '[]'::jsonb)
                           FROM streak_entries e
                           WHERE e.streak_day_id = d3.id AND e.deleted_at IS NULL
                       ) ELSE '[]'::jsonb END AS notes
                FROM streak_days d3
                JOIN streak_members m3 ON m3.id = d3.member_id
                WHERE d3.streak_id = r.streak_id AND d3.period_date = r.period_date
                  AND d3.deleted_at IS NULL AND m3.removed_at IS NULL AND m3.deleted_at IS NULL
            ) x;
        END IF;

        -- Deep link to the log dialog only while the day can still take a note.
        v_day_link := CASE WHEN r.day_status = 'open' AND r.day_deleted IS NULL AND r.closes_at > v_now
                           THEN r.streak_day_id END;

        UPDATE streak_email_outbox
        SET status = 'sending', claimed_at = v_now, attempts = attempts + 1, to_email = r.email
        WHERE id = r.id;

        v_out := v_out || jsonb_build_object(
            'id', r.id,
            'kind', r.kind,
            'tenant_id', r.tenant_id,
            'to_email', r.email,
            'first_name', r.first_name,
            'streak_id', r.streak_id,
            'streak_title', r.title,
            'is_member', r.member_id IS NOT NULL AND r.removed_at IS NULL,
            'current_count', COALESCE(r.current_count, 0),
            'best_count', COALESCE(r.best_count, 0),
            'team_current_count', r.team_current_count,
            'grace_minutes', r.grace_minutes,
            'day_id', v_day_link,
            'period_date', r.period_date,
            'period_label', CASE WHEN r.period_date IS NOT NULL THEN to_char(r.period_date, 'Dy Mon FMDD') END,
            'due_at', r.due_at,
            'closes_at', r.closes_at,
            'minutes_left', CASE WHEN r.closes_at IS NOT NULL
                                 THEN GREATEST(0, floor(EXTRACT(EPOCH FROM r.closes_at - v_now) / 60))::int END,
            'team_logged', v_logged,
            'team_total', v_total,
            'nudge_from_name', CASE WHEN r.kind = 'nudge'
                                    THEN public.streak_user_name((r.data ->> 'from_user_id')::uuid) END,
            'milestone_value', (r.data ->> 'milestone_value')::int,
            'notes_shared', r.visibility = 'members',
            'team_entries', v_entries,
            'team_milestone_value', CASE WHEN r.kind = 'team_day' AND r.team_current_count IN (
                                         SELECT public.streak_milestone_values(r.team_current_count))
                                    THEN r.team_current_count END
        );
    END LOOP;

    RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.streak_email_claim(INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.streak_email_claim(INTEGER, TIMESTAMPTZ) TO service_role;
