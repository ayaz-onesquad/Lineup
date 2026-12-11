-- ============================================================================
-- Migration 081: Streaks - reply by email (Phase 7)
-- ============================================================================
-- Description: A member replies to a reminder or last-call email and the reply
-- is logged as an entry on that email's day.
--
--   streak_inbound_emails       (from 076) extended: every inbound email and its outcome
--   streak_inbound_receive()    the whole check-and-log step, in one transaction
--   streak_inbound_mark_replied() records the confirmation / rejection reply
--
-- How a reply finds its day: the reminder's Reply-To is reply+<token>@domain
-- (migration 079 stores only the SHA-256 of the token on the outbox row). The
-- edge function hashes the token from the recipient address and passes the
-- hash here.
--
-- Rules, all enforced here or by the existing entry trigger (077), so the
-- email path can never do what the app could not:
--   - token must belong to a sent reminder or last call
--   - sender must be the member's own address (case-insensitive)
--   - the day must still be open for entries (closes_at), the member still a
--     member, the streak active, the minimum length met
--   - one provider email id is processed once (retried webhooks are no-ops),
--     and streak_entries.email_message_id is unique as a second guard
--
-- Nothing of the email body is stored here; the entry holds the reply text.
-- Additive and idempotent. Depends on 075-079.
-- ============================================================================

-- ============================================================================
-- 1. INBOUND LOG: extend the table created in 076 (empty until now)
-- ============================================================================
-- 076 columns kept as they are: provider_message_id (the Resend email_id, now
-- the dedupe key), from_address, token_matched, streak_day_id,
-- streak_entry_id, status, reason, received_at. tenant_id stays nullable: an
-- email with no or an unknown token has no tenant to belong to.
ALTER TABLE streak_inbound_emails
    ADD COLUMN IF NOT EXISTS message_id      TEXT,         -- RFC 5322 Message-ID, for threading our answer
    ADD COLUMN IF NOT EXISTS to_address      TEXT,
    ADD COLUMN IF NOT EXISTS subject         TEXT,
    ADD COLUMN IF NOT EXISTS outbox_id       UUID REFERENCES streak_email_outbox(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS streak_id       UUID REFERENCES streaks(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS user_id         UUID REFERENCES auth.users(id) ON DELETE SET NULL,  -- the member
    ADD COLUMN IF NOT EXISTS reason_code     VARCHAR(40),
    ADD COLUMN IF NOT EXISTS content_length  INTEGER,
    ADD COLUMN IF NOT EXISTS processed_at    TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS reply_sent_at   TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS reply_error     TEXT;

-- accepted = logged as an entry; rejected = tied to a reminder but refused
-- (answered with the reason); ignored = not tied to any reminder (never
-- answered); duplicate / error kept from 076.
ALTER TABLE streak_inbound_emails DROP CONSTRAINT IF EXISTS streak_inbound_emails_status_check;
ALTER TABLE streak_inbound_emails ADD CONSTRAINT streak_inbound_emails_status_check
    CHECK (status IN ('accepted', 'rejected', 'ignored', 'duplicate', 'error'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_streak_inbound_emails_provider ON streak_inbound_emails(provider_message_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_streak_inbound_emails_display_id ON streak_inbound_emails(display_id);
CREATE INDEX IF NOT EXISTS idx_streak_inbound_emails_tenant ON streak_inbound_emails(tenant_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_streak_inbound_emails_outbox ON streak_inbound_emails(outbox_id);

-- 076 allowed SysAdmins only. Tenant admins now see their own tenant's rows
-- (debugging "why didn't my reply log?"); unattributed rows stay SysAdmin-only.
DROP POLICY IF EXISTS "streak_inbound_emails_select" ON streak_inbound_emails;
CREATE POLICY "streak_inbound_emails_select" ON streak_inbound_emails
  FOR SELECT TO authenticated
  USING (
    deleted_at IS NULL
    AND (public.is_sys_admin() OR (tenant_id IS NOT NULL AND public.streak_is_admin(tenant_id)))
  );

GRANT ALL ON streak_inbound_emails TO service_role;

COMMENT ON TABLE streak_inbound_emails IS
  'Every email received at the streaks reply address and its outcome. Bodies are not stored; the entry holds the text.';

-- ============================================================================
-- 2. RECEIVE A REPLY
-- ============================================================================
-- Returns JSON for the edge function:
--   id, status (accepted | rejected | ignored | duplicate), code, reason, duplicate,
-- p_skip_code: set by the edge function for automatic replies (auto_reply).
--   reply (whether to answer the sender), reply_to (address to answer),
--   streak_id, streak_title, day_id, period_label, current_count, first_name
--
-- Codes: logged | no_token | unknown_token | auto_reply | sender_mismatch | window_closed |
-- too_short | empty | not_member | streak_inactive | not_allowed
--
-- reply is false when the email cannot be tied to one of our reminders
-- (no_token / unknown_token): answering arbitrary senders would make the
-- address a spam reflector. A rejection is answered once per reminder and
-- code, so a mail loop or a stubborn sender cannot make us send repeatedly.
CREATE OR REPLACE FUNCTION public.streak_inbound_receive(
    p_provider_email_id TEXT,
    p_message_id        TEXT,
    p_from              TEXT,
    p_to                TEXT,
    p_subject           TEXT,
    p_token_hash        TEXT,
    p_content           TEXT,
    p_now               TIMESTAMPTZ DEFAULT NULL,
    p_skip_code         TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now       TIMESTAMPTZ := COALESCE(p_now, public.streak_now());
    v_id        UUID;
    v_existing  streak_inbound_emails%ROWTYPE;
    o           streak_email_outbox%ROWTYPE;
    d           streak_days%ROWTYPE;
    s           streaks%ROWTYPE;
    m           streak_members%ROWTYPE;
    v_email     TEXT;
    v_from      TEXT := lower(btrim(COALESCE(p_from, '')));
    v_entry     UUID;
    v_code      TEXT;
    v_reason    TEXT;
    v_hint      TEXT;
    v_msg       TEXT;
    v_reply     BOOLEAN := false;
    v_first     TEXT;
BEGIN
    IF p_provider_email_id IS NULL OR btrim(p_provider_email_id) = '' THEN
        RAISE EXCEPTION 'provider email id is required' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    -- Keep the entry trigger on the same clock as this call (tests pass p_now).
    IF p_now IS NOT NULL THEN
        PERFORM set_config('streaks.now', p_now::text, true);
    END IF;

    -- Which reminder is this a reply to? Looked up before the log row is
    -- written: the 076 audit trigger fixes tenant_id and created_by at insert.
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
        v_code := 'no_token';
        v_reason := 'The email was not sent to a streak reply address.';
    ELSE
        SELECT * INTO o FROM streak_email_outbox
        WHERE reply_token_hash = p_token_hash
          AND kind IN ('reminder', 'last_call')
          AND status = 'sent'
          AND deleted_at IS NULL;
        IF NOT FOUND THEN
            v_code := 'unknown_token';
            v_reason := 'The reply address does not match a reminder.';
        ELSIF p_skip_code IS NOT NULL THEN
            -- The edge function recognised it as something not to log (an
            -- out-of-office or other automatic reply). Recorded, never answered.
            v_code := left(p_skip_code, 40);
            v_reason := 'Automatic reply; not logged.';
        END IF;
    END IF;

    -- Written as 'error' and settled below. The call is one transaction, so a
    -- crash part-way leaves no row and the webhook retry starts clean.
    INSERT INTO streak_inbound_emails (
        provider_message_id, message_id, from_address, to_address, subject, received_at, status,
        tenant_id, outbox_id, token_matched, streak_id, streak_day_id, user_id, created_by
    )
    VALUES (
        p_provider_email_id, left(p_message_id, 500), left(v_from, 320), left(p_to, 1000), left(p_subject, 500),
        v_now, 'error',
        o.tenant_id, o.id, o.id IS NOT NULL, o.streak_id, o.streak_day_id, o.user_id, o.user_id
    )
    ON CONFLICT (provider_message_id) DO NOTHING
    RETURNING id INTO v_id;

    -- A retried webhook: report what happened the first time, do nothing new.
    IF v_id IS NULL THEN
        SELECT * INTO v_existing FROM streak_inbound_emails WHERE provider_message_id = p_provider_email_id;
        RETURN jsonb_build_object(
            'id', v_existing.id, 'status', v_existing.status, 'code', v_existing.reason_code,
            'reason', v_existing.reason, 'duplicate', true, 'reply', false
        );
    END IF;

    IF v_code IS NOT NULL THEN
        UPDATE streak_inbound_emails
        SET status = 'ignored', reason_code = v_code, reason = v_reason, processed_at = v_now
        WHERE id = v_id;
        RETURN jsonb_build_object('id', v_id, 'status', 'ignored', 'code', v_code, 'reason', v_reason,
                                  'duplicate', false, 'reply', false);
    END IF;

    SELECT * INTO s FROM streaks WHERE id = o.streak_id;
    SELECT * INTO d FROM streak_days WHERE id = o.streak_day_id;
    SELECT email INTO v_email FROM auth.users WHERE id = o.user_id;
    v_first := COALESCE(
        NULLIF(btrim((SELECT first_name FROM user_profiles WHERE user_id = o.user_id LIMIT 1)), ''),
        split_part(public.streak_user_name(o.user_id), ' ', 1)
    );

    IF v_email IS NULL OR lower(btrim(v_email)) <> v_from THEN
        v_code := 'sender_mismatch';
        v_reason := 'Replies are only accepted from the address the reminder was sent to.';
    ELSIF d.id IS NULL THEN
        v_code := 'window_closed';
        v_reason := 'That day is no longer available.';
    ELSE
        BEGIN
            INSERT INTO streak_entries (streak_day_id, streak_id, user_id, content, source, email_message_id, created_by)
            VALUES (d.id, d.streak_id, d.user_id, p_content, 'email', p_provider_email_id, o.user_id)
            RETURNING id INTO v_entry;
        EXCEPTION
            WHEN unique_violation THEN
                v_code := 'duplicate';
                v_reason := 'This reply was already logged.';
            WHEN check_violation OR insufficient_privilege THEN
                GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT, v_msg = MESSAGE_TEXT;
                v_code := CASE
                    WHEN v_hint = 'streak_day_closed' THEN 'window_closed'
                    WHEN v_hint = 'streak_entry_too_short' THEN 'too_short'
                    WHEN v_hint = 'streak_entry_empty' THEN 'empty'
                    WHEN v_msg ILIKE '%no longer a member%' THEN 'not_member'
                    WHEN v_msg ILIKE 'This streak is %' THEN 'streak_inactive'
                    ELSE 'not_allowed'
                END;
                v_reason := CASE v_code
                    WHEN 'window_closed' THEN 'The day this reminder was for has closed, so the reply could not be logged.'
                    WHEN 'empty' THEN 'The reply had no text to log (quoted text and signatures are left out).'
                    ELSE v_msg
                END;
        END;
    END IF;

    IF v_entry IS NOT NULL THEN
        SELECT * INTO d FROM streak_days WHERE id = d.id;
        SELECT * INTO m FROM streak_members WHERE id = d.member_id;
        UPDATE streak_inbound_emails
        SET status = 'accepted', reason_code = 'logged', reason = NULL, streak_entry_id = v_entry, processed_at = v_now,
            content_length = (SELECT e.plain_text_length FROM streak_entries e WHERE e.id = v_entry)
        WHERE id = v_id;
        RETURN jsonb_build_object(
            'id', v_id, 'status', 'accepted', 'code', 'logged', 'duplicate', false,
            'reply', true, 'reply_to', v_email,
            'streak_id', s.id, 'streak_title', s.title, 'day_id', d.id,
            'period_label', to_char(d.period_date, 'Dy Mon FMDD'),
            'current_count', m.current_count, 'first_name', v_first
        );
    END IF;

    -- Rejected. Answer once per reminder and code.
    v_reply := v_code <> 'duplicate' AND NOT EXISTS (
        SELECT 1 FROM streak_inbound_emails x
        WHERE x.outbox_id = o.id AND x.reason_code = v_code AND x.id <> v_id AND x.reply_sent_at IS NOT NULL
    );

    UPDATE streak_inbound_emails
    SET status = CASE WHEN v_code = 'duplicate' THEN 'duplicate' ELSE 'rejected' END,
        reason_code = v_code, reason = v_reason, processed_at = v_now
    WHERE id = v_id;

    RETURN jsonb_build_object(
        'id', v_id, 'status', 'rejected', 'code', v_code, 'reason', v_reason, 'duplicate', false,
        'reply', v_reply, 'reply_to', v_from,
        'streak_id', s.id, 'streak_title', s.title, 'day_id', d.id,
        'period_label', CASE WHEN d.id IS NULL THEN NULL ELSE to_char(d.period_date, 'Dy Mon FMDD') END,
        'first_name', v_first
    );
END;
$$;

-- ============================================================================
-- 3. RECORD THE REPLY WE SENT
-- ============================================================================
CREATE OR REPLACE FUNCTION public.streak_inbound_mark_replied(p_id UUID, p_ok BOOLEAN, p_error TEXT DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    UPDATE streak_inbound_emails
    SET reply_sent_at = CASE WHEN p_ok THEN public.streak_now() ELSE reply_sent_at END,
        reply_error   = CASE WHEN p_ok THEN NULL ELSE left(p_error, 1000) END
    WHERE id = p_id;
END;
$$;

-- ============================================================================
-- 4. PRIVILEGES (service role only: the edge function is the only caller)
-- ============================================================================
REVOKE ALL ON FUNCTION public.streak_inbound_receive(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.streak_inbound_mark_replied(UUID, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.streak_inbound_receive(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.streak_inbound_mark_replied(UUID, BOOLEAN, TEXT) TO service_role;
