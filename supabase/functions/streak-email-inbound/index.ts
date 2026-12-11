// Supabase Edge Function: streak-email-inbound
// Reply by email (Streaks Phase 7). Resend calls this for every email received
// at the reply domain (event "email.received"). A reply to a reminder or last
// call is logged as an entry on that email's day, and the member gets a short
// confirmation, or the reason it was not logged.
//
// Flow:
//   1. Verify the Svix signature over the raw body (RESEND_WEBHOOK_SECRET).
//   2. Read the reply token from reply+<token>@<domain> (STREAK_REPLY_ADDRESS).
//   3. Fetch the body: the webhook carries metadata only
//      (GET https://api.resend.com/emails/receiving/:email_id).
//   4. Keep the member's own words (quoted text and signatures dropped), turn
//      them into escaped entry HTML, and hand everything to
//      public.streak_inbound_receive, which checks the sender, the day window
//      and the streak rules and logs it, once per email_id.
//   5. Answer when the database says to, threaded onto the member's email.
//
// Responses: 401 bad signature; 503 not configured; 500/502 on a transient
// failure before anything was recorded (Resend retries the webhook, and the
// email_id dedupe makes a retry safe); 200 otherwise.
//
// Environment (Supabase secrets):
// - RESEND_WEBHOOK_SECRET  signing secret of the Resend webhook (whsec_...)
// - STREAK_REPLY_ADDRESS   e.g. reply@in.lineupco.io (also read by streak-email-dispatch)
// - RESEND_INBOUND_API_KEY Resend key with Full access, used only to read received emails
//                          (falls back to RESEND_API_KEY). Keeping it separate leaves the
//                          shared sending key at Sending access.
// - RESEND_API_KEY         sends the confirmation (Sending access is enough)
// - APP_URL                public app URL for links (default https://www.lineupco.io)
// - SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY  auto-provided
//
// Deploy with --no-verify-jwt: Resend does not send a Supabase JWT; the
// webhook signature is the authentication.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createServiceClient } from '../_shared/security.ts'
import {
  addressList,
  bareAddress,
  buildAnswer,
  extractReply,
  extractToken,
  headerMap,
  htmlToText,
  isAutomaticReply,
  textToEntryHtml,
  verifyWebhook,
  type InboundResult,
} from './inbound.ts'
import { sha256Hex } from '../streak-email-dispatch/email.ts'

interface ReceivedEvent {
  type?: string
  data?: {
    email_id?: string
    from?: unknown
    to?: unknown
    cc?: unknown
    bcc?: unknown
    received_for?: unknown
    message_id?: string
    subject?: string
  }
}

interface ReceivedEmail {
  html?: string | null
  text?: string | null
  headers?: unknown
  message_id?: string | null
}

// Pasted secrets: drop surrounding quotes/whitespace, and recover from the two
// values having been entered into each other's names (whsec_ is always the
// webhook secret, re_ always an API key). Values are never logged.
function clean(v: string | undefined): string | undefined {
  const t = v?.trim().replace(/^['"]|['"]$/g, '').trim()
  return t || undefined
}

function resolveSecrets(webhook: string | undefined, inboundKey: string | undefined, apiKey: string | undefined) {
  let secret = clean(webhook)
  let readKey = clean(inboundKey)
  if (secret && readKey && !secret.startsWith('whsec_') && readKey.startsWith('whsec_')) {
    console.warn('[streak-email-inbound] RESEND_WEBHOOK_SECRET and RESEND_INBOUND_API_KEY look swapped; using them the right way round')
    ;[secret, readKey] = [readKey, secret]
  }
  return { secret, readKey: readKey || clean(apiKey) }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const apiKey = Deno.env.get('RESEND_API_KEY')
  const { secret, readKey } = resolveSecrets(
    Deno.env.get('RESEND_WEBHOOK_SECRET'),
    Deno.env.get('RESEND_INBOUND_API_KEY'),
    apiKey
  )
  const replyBase = Deno.env.get('STREAK_REPLY_ADDRESS')
  const appUrl = (Deno.env.get('APP_URL') || 'https://www.lineupco.io').replace(/\/+$/, '')
  if (!secret || !apiKey || !replyBase) {
    console.error('[streak-email-inbound] not configured: RESEND_WEBHOOK_SECRET, RESEND_API_KEY and STREAK_REPLY_ADDRESS are required')
    return json({ error: 'Not configured' }, 503)
  }

  // 1. Signature over the exact bytes received.
  const raw = await req.text()
  const verified = await verifyWebhook({
    secret,
    id: req.headers.get('svix-id'),
    timestamp: req.headers.get('svix-timestamp'),
    signature: req.headers.get('svix-signature'),
    body: raw,
  })
  if (!verified.ok) {
    console.warn(`[streak-email-inbound] rejected webhook: ${verified.reason}`)
    // The reason names the failing check only (never the secret), so a
    // misconfiguration is visible in Resend's webhook log.
    return json({ error: 'Invalid signature', reason: verified.reason }, 401)
  }

  let event: ReceivedEvent
  try {
    event = JSON.parse(raw)
  } catch {
    return json({ error: 'Invalid JSON' }, 400)
  }
  if (event.type !== 'email.received' || !event.data?.email_id) {
    return json({ ignored: event.type ?? 'unknown' })
  }
  const data = event.data
  const emailId = data.email_id!

  // 2. Which reminder is this a reply to?
  const recipients = [
    ...addressList(data.to),
    ...addressList(data.cc),
    ...addressList(data.bcc),
    ...addressList(data.received_for),
  ]
  const token = extractToken(recipients, replyBase)
  const from = bareAddress(data.from)
  const supabase = createServiceClient()

  // 3. The body (only worth fetching when the email carries a token).
  let content = ''
  let skipCode: string | null = null
  let messageId = data.message_id ?? null
  if (token) {
    let received: ReceivedEmail
    try {
      const res = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
        headers: { Authorization: `Bearer ${readKey}` },
      })
      if (!res.ok) {
        const hint = res.status === 401 || res.status === 403 ? ' (the key needs Full access: set RESEND_INBOUND_API_KEY)' : ''
        console.error(`[streak-email-inbound] fetch ${emailId}: Resend ${res.status}${hint} ${(await res.text()).slice(0, 300)}`)
        return json({ error: 'Could not read the email' }, 502) // Resend retries
      }
      received = (await res.json()) as ReceivedEmail
    } catch (err) {
      console.error(`[streak-email-inbound] fetch ${emailId}:`, err instanceof Error ? err.message : err)
      return json({ error: 'Could not read the email' }, 502)
    }

    messageId = messageId || received.message_id || null
    if (isAutomaticReply(headerMap(received.headers), data.subject, from)) {
      skipCode = 'auto_reply'
    } else {
      // 4. The member's own words, as escaped entry HTML.
      const text = received.text?.trim() ? received.text : htmlToText(received.html ?? '')
      content = textToEntryHtml(extractReply(text))
    }
  }

  const { data: result, error } = await supabase.rpc('streak_inbound_receive', {
    p_provider_email_id: emailId,
    p_message_id: messageId,
    p_from: from,
    p_to: recipients.join(', ').slice(0, 1000),
    p_subject: data.subject ?? null,
    p_token_hash: token ? await sha256Hex(token) : null,
    p_content: content,
    p_now: null,
    p_skip_code: skipCode,
  })
  if (error || !result) {
    console.error(`[streak-email-inbound] ${emailId}: ${error?.message ?? 'no result'}`)
    return json({ error: 'Could not record the email' }, 500) // nothing was committed; a retry is safe
  }
  const r = result as InboundResult
  console.log(`[streak-email-inbound] ${emailId}: ${r.status} ${r.code ?? ''}${r.duplicate ? ' (duplicate)' : ''}`)

  // 5. Answer.
  if (r.reply && r.reply_to) {
    const { data: config } = await supabase
      .from('notification_email_config')
      .select('from_name, from_email')
      .eq('is_active', true)
      .limit(1)
      .maybeSingle<{ from_name: string; from_email: string }>()

    let ok = false
    let sendError: string | null = null
    const answer = buildAnswer(r, { appUrl, originalSubject: data.subject })
    if (!config) {
      sendError = 'Email sender not configured (SysAdmin > Notifications)'
    } else {
      const headers: Record<string, string> = { 'Auto-Submitted': 'auto-replied' } // stops responder loops
      if (messageId) {
        headers['In-Reply-To'] = messageId
        headers['References'] = messageId
      }
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from: `${config.from_name} <${config.from_email}>`,
            to: [r.reply_to],
            subject: answer.subject,
            html: answer.html,
            text: answer.text,
            headers,
            tags: [{ name: 'category', value: `streak_reply_${r.status}` }],
          }),
        })
        ok = res.ok
        if (!ok) sendError = `Resend ${res.status}: ${(await res.text()).slice(0, 500)}`
      } catch (err) {
        sendError = `Network error: ${err instanceof Error ? err.message : String(err)}`
      }

      // Same audit trail as every other email (SysAdmin > Notifications).
      const { data: row } = await supabase
        .from('streak_inbound_emails')
        .select('tenant_id')
        .eq('id', r.id)
        .maybeSingle<{ tenant_id: string | null }>()
      await supabase.from('notification_send_log').insert({
        tenant_id: row?.tenant_id ?? null,
        trigger_key: r.status === 'accepted' ? 'streak.reply_logged' : 'streak.reply_rejected',
        recipient_email: r.reply_to,
        subject: answer.subject,
        status: ok ? 'sent' : 'failed',
        error_message: sendError,
        sent_at: new Date().toISOString(),
        from_address: `${config.from_name} <${config.from_email}>`,
        body_html: answer.html,
        body_text: answer.text,
      })
    }

    await supabase.rpc('streak_inbound_mark_replied', { p_id: r.id, p_ok: ok, p_error: sendError })
    if (!ok) console.error(`[streak-email-inbound] answer for ${emailId} failed: ${sendError}`)
  }

  return json({ status: r.status, code: r.code, duplicate: r.duplicate })
})
