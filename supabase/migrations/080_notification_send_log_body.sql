-- ============================================================================
-- Migration 080: Store the content of each logged email
-- ============================================================================
-- Description: SysAdmin > Notifications lists every email but showed only the
-- subject. These columns keep what was actually sent, so a row can be opened
-- to read the full message. Additive and nullable: rows logged before this
-- migration simply have no stored content.
--
-- No secrets are stored. The templates in use carry no passwords, tokens or
-- sign-in links, and the streak reply token lives in the Reply-To header,
-- which is deliberately not stored here.
--
-- Visibility is unchanged: the existing policies (SysAdmin all, OrgAdmin own
-- tenant) cover the new columns.
-- ============================================================================

ALTER TABLE public.notification_send_log
    ADD COLUMN IF NOT EXISTS from_address TEXT,
    ADD COLUMN IF NOT EXISTS body_html    TEXT,
    ADD COLUMN IF NOT EXISTS body_text    TEXT;

COMMENT ON COLUMN public.notification_send_log.from_address IS 'The From header as sent, e.g. "LineUp <ayaz@lineupco.io>". Null before migration 080.';
COMMENT ON COLUMN public.notification_send_log.body_html    IS 'The HTML body as sent. Null before migration 080.';
COMMENT ON COLUMN public.notification_send_log.body_text    IS 'The plain-text body as sent, when the sender produced one.';
