-- ============================================================================
-- 082: Streaks hardening (Phase 8)
--
-- streak_email_claim joined streak_members on (streak, user). A person who was
-- removed and re-added has two membership rows, so one outbox row came back
-- twice in the same claim: once judged "No longer a member" and once as active.
-- Depending on row order an email could be handed to the sender and then marked
-- skipped. The join now picks exactly one membership (the one owning the day,
-- else the active one). Same signature and output; replaces this function only.
-- Also drops a redundant index on streak_inbound_emails.provider_message_id.
-- Idempotent.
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
    r         RECORD;
BEGIN
    UPDATE streak_email_outbox
    SET status = 'failed', reason = 'No result from the sender within 15 minutes; not retried to avoid a duplicate'
    WHERE status = 'sending' AND claimed_at < v_now - INTERVAL '15 minutes';

    FOR r IN
        SELECT o.id, o.kind, o.data, o.streak_day_id, o.user_id, o.tenant_id,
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
        ELSIF r.kind IN ('milestone', 'team_milestone') THEN
            IF r.member_id IS NULL OR r.removed_at IS NOT NULL THEN
                v_reason := 'No longer a member';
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
            'milestone_value', (r.data ->> 'milestone_value')::int
        );
    END LOOP;

    RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.streak_email_claim(INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.streak_email_claim(INTEGER, TIMESTAMPTZ) TO service_role;

-- uq_streak_inbound_emails_provider (081) covers every lookup by provider id,
-- so the older partial index from 076 only costs writes.
DROP INDEX IF EXISTS idx_streak_inbound_emails_message;
