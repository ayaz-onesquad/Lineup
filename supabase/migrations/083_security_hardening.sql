-- ============================================================================
-- 083: Security hardening
--
-- 1. No service_role key in the database. Three notification triggers had the
--    key typed into their source; the hourly lead-automation job looked for it
--    in Vault under a name that did not exist. All of them now call edge
--    functions through public.lineup_call_edge_function(), which sends the
--    shared webhook secret (Vault: lineup_notification_webhook_secret, equal to
--    the functions' WEBHOOK_SECRET). After this, the key can be rotated.
-- 2. Functions anyone holding the public anon key could call:
--    - get_vault_secret returned any Vault secret (revoked).
--    - trigger_due_lead_automations, set_notification_config,
--      cleanup_login_attempts (revoked; cleanup disabled the login limiter).
--    - create_client_with_contact wrote clients into any tenant (caller check).
--    - get_entity_notes read any record's notes (tenant check, as notes RLS).
--    - seed_document_catalog_for_tenant wrote into any tenant (caller check).
-- notify_discussion_created / notify_discussion_reply are unchanged: they hold
-- no key and stay inert unless app.* settings are configured.
-- Idempotent.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Helper: POST to an edge function with the shared webhook secret.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lineup_call_edge_function(p_function TEXT, p_body JSONB)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_url    TEXT;
    v_secret TEXT;
BEGIN
    SELECT decrypted_secret INTO v_url    FROM vault.decrypted_secrets WHERE name = 'lineup_supabase_url';
    SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets WHERE name = 'lineup_notification_webhook_secret';
    IF COALESCE(v_url, '') = '' OR COALESCE(v_secret, '') = '' THEN
        RAISE WARNING 'lineup_call_edge_function(%): Vault secrets lineup_supabase_url and lineup_notification_webhook_secret are required', p_function;
        RETURN NULL;
    END IF;
    RETURN net.http_post(
        rtrim(v_url, '/') || '/functions/v1/' || p_function,
        p_body,
        '{}'::jsonb,
        jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', v_secret),
        5000
    );
END;
$function$;
REVOKE ALL ON FUNCTION public.lineup_call_edge_function(TEXT, JSONB) FROM PUBLIC, anon, authenticated;

-- notify_discussion_post: key removed; calls through lineup_call_edge_function.
CREATE OR REPLACE FUNCTION public.notify_discussion_post()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_app_url TEXT := 'https://www.lineupco.io';
    v_poster_name TEXT;
    v_record_title TEXT;
    v_discussion_url TEXT;
    v_post_excerpt TEXT;
    v_tenant_id UUID;
    v_tenant_name TEXT;
    v_payload JSONB;
    v_request_id BIGINT;
    v_recipient_email TEXT;
    v_recipient_first_name TEXT;
    v_recipient_user_id UUID;
BEGIN
    -- Only fire for top-level posts not replies
    IF NEW.parent_discussion_id IS NOT NULL THEN
        RETURN NEW;
    END IF;

    -- Get tenant_id directly from the discussion row
    v_tenant_id := NEW.tenant_id;

    IF v_tenant_id IS NULL THEN
        RETURN NEW;
    END IF;

    -- Get poster name
    SELECT COALESCE(up.first_name || ' ' || COALESCE(up.last_name, ''), up.full_name, 'A team member')
    INTO v_poster_name
    FROM user_profiles up
    WHERE up.user_id = NEW.author_id;

    IF v_poster_name IS NULL THEN
        v_poster_name := 'A team member';
    END IF;

    -- Get record title based on entity_type
    IF NEW.entity_type = 'set' THEN
        SELECT name INTO v_record_title FROM sets WHERE id = NEW.entity_id;
        v_discussion_url := v_app_url || '/sets/' || NEW.entity_id::TEXT;
    ELSIF NEW.entity_type = 'project' THEN
        SELECT name INTO v_record_title FROM projects WHERE id = NEW.entity_id;
        v_discussion_url := v_app_url || '/projects/' || NEW.entity_id::TEXT;
    ELSIF NEW.entity_type = 'client' THEN
        SELECT name INTO v_record_title FROM clients WHERE id = NEW.entity_id;
        v_discussion_url := v_app_url || '/clients/' || NEW.entity_id::TEXT;
    ELSE
        v_record_title := 'a record';
        v_discussion_url := v_app_url;
    END IF;

    -- Get tenant name
    SELECT name INTO v_tenant_name FROM tenants WHERE id = v_tenant_id;

    IF v_tenant_name IS NULL THEN
        v_tenant_name := 'Your Organization';
    END IF;

    -- Post excerpt first 200 chars
    v_post_excerpt := LEFT(NEW.content, 200);

    -- Notify all tenant members except the poster
    -- Note: tenant_users has no deleted_at column
    FOR v_recipient_user_id, v_recipient_email, v_recipient_first_name IN
        SELECT tu.user_id, au.email, COALESCE(up.first_name, 'there')
        FROM tenant_users tu
        JOIN auth.users au ON au.id = tu.user_id
        LEFT JOIN user_profiles up ON up.user_id = tu.user_id
        WHERE tu.tenant_id = v_tenant_id
        AND tu.user_id != NEW.author_id
        AND tu.role IN ('org_admin', 'org_user')
    LOOP
        v_payload := jsonb_build_object(
            'trigger_key', 'discussion.post',
            'tenant_id', v_tenant_id,
            'recipient_email', v_recipient_email,
            'variables', jsonb_build_object(
                'user_first_name', v_recipient_first_name,
                'poster_name', v_poster_name,
                'record_title', COALESCE(v_record_title, 'a record'),
                'record_type', NEW.entity_type,
                'post_excerpt', v_post_excerpt,
                'discussion_url', v_discussion_url,
                'tenant_name', v_tenant_name
            )
        );

        SELECT public.lineup_call_edge_function('send-notification', v_payload) INTO v_request_id;
    END LOOP;

    RETURN NEW;

EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'notify_discussion_post error: % %', SQLERRM, SQLSTATE;
    RETURN NEW;
END;
$function$;

-- notify_task_assigned: key removed; calls through lineup_call_edge_function.
CREATE OR REPLACE FUNCTION public.notify_task_assigned()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_app_url TEXT := 'https://www.lineupco.io';
    v_recipient_email TEXT;
    v_recipient_first_name TEXT;
    v_assigner_id UUID;
    v_assigner_name TEXT;
    v_project_name TEXT;
    v_tenant_name TEXT;
    v_due_date TEXT;
    v_task_url TEXT;
    v_payload JSONB;
    v_request_id BIGINT;
BEGIN
    IF TG_OP = 'UPDATE' AND (OLD.assigned_to_id = NEW.assigned_to_id) THEN
        RETURN NEW;
    END IF;

    -- Get recipient email and name
    SELECT au.email, up.first_name
    INTO v_recipient_email, v_recipient_first_name
    FROM user_profiles up
    JOIN auth.users au ON au.id = up.user_id
    WHERE up.id = NEW.assigned_to_id;

    IF v_recipient_email IS NULL THEN
        RETURN NEW;
    END IF;

    -- Use updated_by if set, fall back to created_by
    v_assigner_id := COALESCE(NEW.updated_by, NEW.created_by);

    SELECT COALESCE(up.first_name || ' ' || COALESCE(up.last_name, ''), up.full_name, 'A team member')
    INTO v_assigner_name
    FROM user_profiles up
    WHERE up.user_id = v_assigner_id;

    IF v_assigner_name IS NULL THEN
        v_assigner_name := 'A team member';
    END IF;

    -- Get project name through set
    SELECT p.name INTO v_project_name
    FROM sets s
    JOIN projects p ON p.id = s.project_id
    WHERE s.id = NEW.set_id;

    IF v_project_name IS NULL THEN
        v_project_name := 'No Project';
    END IF;

    SELECT name INTO v_tenant_name
    FROM tenants WHERE id = NEW.tenant_id;

    IF v_tenant_name IS NULL THEN
        v_tenant_name := 'Your Organization';
    END IF;

    IF NEW.expected_end_date IS NOT NULL THEN
        v_due_date := to_char(NEW.expected_end_date, 'Month DD, YYYY');
    ELSE
        v_due_date := 'Not set';
    END IF;

    v_task_url := v_app_url || '/requirements/' || NEW.id::TEXT;

    v_payload := jsonb_build_object(
        'trigger_key', 'task.assigned',
        'tenant_id', NEW.tenant_id,
        'recipient_email', v_recipient_email,
        'variables', jsonb_build_object(
            'user_first_name', COALESCE(v_recipient_first_name, 'there'),
            'requirement_title', COALESCE(NEW.title, 'Untitled Task'),
            'project_name', v_project_name,
            'assigned_by', v_assigner_name,
            'due_date', v_due_date,
            'task_url', v_task_url,
            'tenant_name', v_tenant_name
        )
    );

    SELECT public.lineup_call_edge_function('send-notification', v_payload) INTO v_request_id;

    RETURN NEW;

EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'notify_task_assigned error: % %', SQLERRM, SQLSTATE;
    RETURN NEW;
END;
$function$;

-- notify_user_welcome: key removed; calls through lineup_call_edge_function.
CREATE OR REPLACE FUNCTION public.notify_user_welcome()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_app_url TEXT := 'https://www.lineupco.io';
    v_recipient_email TEXT;
    v_recipient_first_name TEXT;
    v_inviter_name TEXT;
    v_tenant_name TEXT;
    v_login_url TEXT;
    v_payload JSONB;
BEGIN
    SELECT
        au.email,
        COALESCE(up.first_name, split_part(up.full_name, ' ', 1), 'there')
    INTO
        v_recipient_email,
        v_recipient_first_name
    FROM auth.users au
    LEFT JOIN user_profiles up ON up.user_id = au.id
    WHERE au.id = NEW.user_id;

    IF v_recipient_email IS NULL THEN
        RETURN NEW;
    END IF;

    IF NEW.created_by IS NOT NULL THEN
        SELECT COALESCE(up.first_name || ' ' || COALESCE(up.last_name, ''), up.full_name, 'A team member')
        INTO v_inviter_name
        FROM user_profiles up
        WHERE up.user_id = NEW.created_by;
    END IF;

    IF v_inviter_name IS NULL THEN
        v_inviter_name := 'Your organization';
    END IF;

    SELECT name INTO v_tenant_name
    FROM tenants
    WHERE id = NEW.tenant_id;

    IF v_tenant_name IS NULL THEN
        v_tenant_name := 'Your Organization';
    END IF;

    v_login_url := v_app_url || '/login';

    v_payload := jsonb_build_object(
        'trigger_key', 'user.welcome',
        'tenant_id', NEW.tenant_id,
        'recipient_email', v_recipient_email,
        'variables', jsonb_build_object(
            'user_first_name', v_recipient_first_name,
            'tenant_name', v_tenant_name,
            'login_url', v_login_url,
            'inviter_name', v_inviter_name
        )
    );

    PERFORM public.lineup_call_edge_function('send-notification', v_payload);

    RETURN NEW;

EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'notify_user_welcome error: %', SQLERRM;
    RETURN NEW;
END;
$function$;

-- trigger_due_lead_automations: the Vault key it read never existed; now uses the webhook secret.
CREATE OR REPLACE FUNCTION public.trigger_due_lead_automations()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  automation       RECORD;
BEGIN

  FOR automation IN
    SELECT id, frequency
    FROM lead_automations
    WHERE is_active = TRUE
      AND deleted_at IS NULL
      AND frequency != 'manual'
      AND (next_run_at IS NULL OR next_run_at <= NOW())
  LOOP
    PERFORM public.lineup_call_edge_function('run-lead-automation', jsonb_build_object(
      'automation_id', automation.id::text,
      'triggered_by',  '00000000-0000-0000-0000-000000000000',
      'trigger_type',  'scheduled'
    ));

    UPDATE lead_automations
    SET next_run_at = CASE frequency
      WHEN 'daily'   THEN NOW() + INTERVAL '1 day'
      WHEN 'weekly'  THEN NOW() + INTERVAL '7 days'
      WHEN 'monthly' THEN NOW() + INTERVAL '30 days'
      ELSE NULL
    END
    WHERE id = automation.id;

  END LOOP;
END;
$function$;

-- create_client_with_contact: caller check.
CREATE OR REPLACE FUNCTION public.create_client_with_contact(p_tenant_id uuid, p_user_id uuid, p_client_data jsonb, p_contact_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_client clients;
  v_contact contacts;
  v_referral_source_text TEXT;
BEGIN
  -- Validate required parameters
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'tenant_id is required';
  END IF;
  -- Caller must be internal staff of this tenant (or a sys admin), and records
  -- are attributed to the caller, never to an id taken from the request.
  IF auth.uid() IS NULL OR NOT (public.is_sys_admin()
        OR public.user_has_role_in_tenant(p_tenant_id, ARRAY['org_admin', 'org_user'])) THEN
    RAISE EXCEPTION 'Not allowed to create clients in this organization' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT public.is_sys_admin() THEN
    p_user_id := auth.uid();
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required';
  END IF;

  IF p_client_data->>'name' IS NULL OR TRIM(p_client_data->>'name') = '' THEN
    RAISE EXCEPTION 'client name is required';
  END IF;

  IF p_contact_data->>'first_name' IS NULL OR TRIM(p_contact_data->>'first_name') = '' THEN
    RAISE EXCEPTION 'contact first_name is required';
  END IF;

  IF p_contact_data->>'last_name' IS NULL OR TRIM(p_contact_data->>'last_name') = '' THEN
    RAISE EXCEPTION 'contact last_name is required';
  END IF;

  -- Extract and validate referral_source
  v_referral_source_text := NULLIF(TRIM(COALESCE(p_client_data->>'referral_source', '')), '');

  -- Insert client with proper type casts for ENUM fields
  INSERT INTO clients (
    tenant_id,
    created_by,
    name,
    company_name,
    status,
    industry,
    location,
    overview,
    portal_enabled,
    referral_source
  )
  VALUES (
    p_tenant_id,
    p_user_id,
    TRIM(p_client_data->>'name'),
    COALESCE(NULLIF(TRIM(p_client_data->>'company_name'), ''), TRIM(p_client_data->>'name')),
    COALESCE((p_client_data->>'status')::text, 'onboarding')::client_status,
    p_client_data->>'industry',
    p_client_data->>'location',
    p_client_data->>'overview',
    COALESCE((p_client_data->>'portal_enabled')::boolean, true),
    -- FIX: Cast referral_source to the ENUM type (handles NULL gracefully)
    v_referral_source_text::referral_source
  )
  RETURNING * INTO v_client;

  -- Insert contact (WITHOUT is_primary - that column was removed in migration 008)
  INSERT INTO contacts (
    tenant_id,
    client_id,
    created_by,
    first_name,
    last_name,
    email,
    phone,
    role,
    relationship
  )
  VALUES (
    p_tenant_id,
    v_client.id,
    p_user_id,
    TRIM(p_contact_data->>'first_name'),
    TRIM(p_contact_data->>'last_name'),
    NULLIF(TRIM(p_contact_data->>'email'), ''),
    NULLIF(TRIM(p_contact_data->>'phone'), ''),
    p_contact_data->>'role',
    p_contact_data->>'relationship'
  )
  RETURNING * INTO v_contact;

  -- Create client_contacts join table entry with is_primary = true
  -- This is where is_primary lives now (migration 007/008)
  INSERT INTO client_contacts (
    tenant_id,
    client_id,
    contact_id,
    is_primary,
    created_by
  )
  VALUES (
    p_tenant_id,
    v_client.id,
    v_contact.id,
    true,  -- Always primary when creating with client
    p_user_id
  );

  -- Return both records as JSONB object
  RETURN jsonb_build_object(
    'client', row_to_json(v_client),
    'contact', row_to_json(v_contact)
  );

EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE;
  WHEN OTHERS THEN
    RAISE EXCEPTION 'Failed to create client with contact: %', SQLERRM;
END;
$function$;

-- get_entity_notes: tenant check (as notes RLS).
CREATE OR REPLACE FUNCTION public.get_entity_notes(p_entity_type character varying, p_entity_id uuid, p_limit integer DEFAULT 50)
 RETURNS TABLE(id uuid, title character varying, description text, note_type character varying, is_pinned boolean, created_at timestamp with time zone, created_by uuid, author_name text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT
        n.id,
        n.title,
        n.description,
        n.note_type,
        n.is_pinned,
        n.created_at,
        n.created_by,
        up.full_name AS author_name
    FROM notes n
    LEFT JOIN auth.users au ON au.id = n.created_by
    LEFT JOIN user_profiles up ON up.user_id = au.id
    WHERE n.parent_entity_type = p_entity_type
      AND n.parent_entity_id = p_entity_id
      AND n.deleted_at IS NULL
      -- Same rule as notes_select_policy.
      AND (public.is_sys_admin()
           OR n.tenant_id IN (SELECT tu.tenant_id FROM tenant_users tu WHERE tu.user_id = auth.uid()))
    ORDER BY n.is_pinned DESC, n.created_at DESC
    LIMIT p_limit;
$function$;

-- seed_document_catalog_for_tenant: caller check.
CREATE OR REPLACE FUNCTION public.seed_document_catalog_for_tenant(p_tenant_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF NOT (public.is_sys_admin() OR public.user_has_role_in_tenant(p_tenant_id, ARRAY['org_admin', 'org_user'])) THEN
        RAISE EXCEPTION 'Not allowed to change this organization''s document catalog' USING ERRCODE = 'insufficient_privilege';
    END IF;
    INSERT INTO document_catalog (tenant_id, name, description, category, is_client_deliverable, file_type_hint)
    VALUES
        (p_tenant_id, 'Logo', 'Company or project logo files', 'deliverable', true, 'image'),
        (p_tenant_id, 'Brand Guide', 'Brand guidelines and style guide', 'deliverable', true, 'pdf'),
        (p_tenant_id, 'Contract', 'Legal contracts and agreements', 'legal', false, 'pdf'),
        (p_tenant_id, 'NDA', 'Non-disclosure agreements', 'legal', false, 'pdf'),
        (p_tenant_id, 'Invoice', 'Client invoices', 'legal', true, 'pdf'),
        (p_tenant_id, 'Proposal', 'Project proposals', 'deliverable', true, 'pdf'),
        (p_tenant_id, 'Technical Spec', 'Technical specifications', 'reference', false, 'pdf'),
        (p_tenant_id, 'Meeting Notes', 'Meeting notes and minutes', 'internal', false, 'docx'),
        (p_tenant_id, 'Wireframe', 'UI/UX wireframes', 'deliverable', true, 'image'),
        (p_tenant_id, 'Mockup', 'Design mockups', 'deliverable', true, 'image'),
        (p_tenant_id, 'Screenshot', 'Screenshots and screen captures', 'reference', false, 'image'),
        (p_tenant_id, 'SOW', 'Statement of Work', 'legal', true, 'pdf'),
        (p_tenant_id, 'Report', 'Project reports and analysis', 'deliverable', true, 'pdf'),
        (p_tenant_id, 'Presentation', 'Slide decks and presentations', 'deliverable', true, 'pptx'),
        (p_tenant_id, 'Asset', 'General project assets', 'deliverable', true, NULL)
    ON CONFLICT (tenant_id, name) DO NOTHING;
END;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.get_vault_secret(TEXT)                       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.trigger_due_lead_automations()               FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_notification_config(TEXT, TEXT, TEXT)    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cleanup_login_attempts(INTEGER)              FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_client_with_contact(UUID, UUID, JSONB, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_entity_notes(VARCHAR, UUID, INTEGER)     FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.seed_document_catalog_for_tenant(UUID)       FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_client_with_contact(UUID, UUID, JSONB, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_entity_notes(VARCHAR, UUID, INTEGER)     TO authenticated;
GRANT EXECUTE ON FUNCTION public.seed_document_catalog_for_tenant(UUID)       TO authenticated;
