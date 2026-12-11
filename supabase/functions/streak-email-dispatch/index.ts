// Supabase Edge Function: streak-email-dispatch
// Sends queued Streaks emails (reminders, last calls, nudges, milestones, tests).
//
// Woken by the database (public.streak_email_kick via pg_net) after the
// lifecycle job or a nudge/milestone queues mail. Each run claims due rows from
// public.streak_email_outbox, sends them through Resend and records the result.
// The database re-checks every row at claim time, so an email for a day that
// was logged in the meantime is skipped, and a claimed row is never handed out
// twice.
//
// Environment (Supabase secrets):
// - RESEND_API_KEY        Resend API key (shared with send-notification)
// - WEBHOOK_SECRET        must equal the Vault secret lineup_notification_webhook_secret
// - APP_URL               public app URL for the buttons (default https://www.lineupco.io)
// - STREAK_REPLY_ADDRESS  optional; e.g. reply@in.lineupco.io. When set, each
//                         reminder's Reply-To becomes reply+<token>@in.lineupco.io
//                         (Phase 7 reads replies). Leave unset until inbound works.
// - SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY  auto-provided
//
// Sender name/address come from notification_email_config (SysAdmin > Notifications),
// the same row send-notification uses.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import {
  createServiceClient,
  hasValidWebhookSecret,
  isServiceRoleCaller,
  jsonResponse,
  preflightResponse,
} from '../_shared/security.ts'
import {
  buildEmail,
  generateReplyToken,
  replyAddress,
  replyToHeader,
  sha256Hex,
  wantsReplyToken,
  type StreakEmailItem,
} from './email.ts'

const BATCH = 20
const TIME_BUDGET_MS = 100_000 // stay well inside the edge function limit
const SEND_GAP_MS = 600 // keep under Resend's default rate limit
const RETRY_DELAY_MS = 2 * 60_000

interface EmailConfig {
  from_name: string
  from_email: string
  reply_to_email: string | null
}

type SendResult =
  | { ok: true; id: string | null }
  | { ok: false; error: string; retryable: boolean }

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function sendViaResend(
  apiKey: string,
  payload: Record<string, unknown>
): Promise<SendResult> {
  let response: Response
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  } catch (err) {
    // The request may have reached Resend; never retry, to avoid a duplicate.
    return { ok: false, error: `Network error: ${err instanceof Error ? err.message : String(err)}`, retryable: false }
  }
  const body = await response.text()
  if (!response.ok) {
    const retryable = response.status === 429 || response.status >= 500
    return { ok: false, error: `Resend ${response.status}: ${body.slice(0, 500)}`, retryable }
  }
  try {
    return { ok: true, id: (JSON.parse(body) as { id?: string }).id ?? null }
  } catch {
    return { ok: true, id: null }
  }
}

serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return preflightResponse(req)
  if (req.method !== 'POST') return jsonResponse(req, { error: 'Method not allowed' }, 405)

  // Only the database (webhook secret) or a server holding the service key.
  if (!isServiceRoleCaller(req) && !hasValidWebhookSecret(req)) {
    return jsonResponse(req, { error: 'Unauthorized' }, 401)
  }

  const apiKey = Deno.env.get('RESEND_API_KEY')
  const appUrl = (Deno.env.get('APP_URL') || 'https://www.lineupco.io').replace(/\/+$/, '')
  const replyBase = Deno.env.get('STREAK_REPLY_ADDRESS')
  const supabase = createServiceClient()

  const { data: config } = await supabase
    .from('notification_email_config')
    .select('from_name, from_email, reply_to_email')
    .eq('is_active', true)
    .limit(1)
    .maybeSingle<EmailConfig>()

  // Without a key or sender nothing is claimed: rows stay queued and are
  // skipped by the database once their window passes.
  if (!apiKey || !config) {
    const error = !apiKey ? 'RESEND_API_KEY not configured' : 'Email sender not configured (SysAdmin > Notifications)'
    console.error(`[streak-email-dispatch] ${error}`)
    return jsonResponse(req, { error }, 503)
  }

  const started = Date.now()
  const totals = { claimed: 0, sent: 0, failed: 0, retrying: 0 }
  let first = true

  while (Date.now() - started < TIME_BUDGET_MS) {
    const { data: batch, error: claimError } = await supabase.rpc('streak_email_claim', { p_limit: BATCH })
    if (claimError) {
      console.error('[streak-email-dispatch] claim failed:', claimError.message)
      return jsonResponse(req, { error: claimError.message, ...totals }, 500)
    }
    const items = (batch ?? []) as StreakEmailItem[]
    if (items.length === 0) break
    totals.claimed += items.length

    for (const item of items) {
      if (!first) await sleep(SEND_GAP_MS)
      first = false

      let subject = ''
      let tokenHash: string | null = null
      try {
        let replyTo = config.reply_to_email || undefined
        let replyEnabled = false
        if (wantsReplyToken(item.kind) && item.day_id) {
          const token = generateReplyToken()
          const address = replyAddress(replyBase, token)
          if (address) {
            replyTo = address
            replyEnabled = true
            tokenHash = await sha256Hex(token)
          }
        }

        const email = buildEmail(item, { appUrl, replyEnabled })
        subject = email.subject
        const payload: Record<string, unknown> = {
          from: `${config.from_name} <${config.from_email}>`,
          to: [item.to_email],
          subject: email.subject,
          html: email.html,
          text: email.text,
          tags: [{ name: 'category', value: `streak_${item.kind}` }],
        }
        // A friendly name in front of the tokened address, so the reply looks like LineUp, not a random string.
        if (replyTo) payload.reply_to = replyEnabled ? replyToHeader(replyTo) : replyTo

        const result = await sendViaResend(apiKey, payload)
        if (result.ok) {
          totals.sent++
          await supabase.rpc('streak_email_complete', {
            p_id: item.id,
            p_status: 'sent',
            p_provider_message_id: result.id,
            p_subject: email.subject,
            p_reply_token_hash: tokenHash,
          })
        } else {
          if (result.retryable) totals.retrying++
          else totals.failed++
          await supabase.rpc('streak_email_complete', {
            p_id: item.id,
            p_status: 'failed',
            p_reason: result.error,
            p_subject: email.subject,
            p_retry_at: result.retryable ? new Date(Date.now() + RETRY_DELAY_MS).toISOString() : null,
          })
        }

        // Same audit trail as send-notification (SysAdmin > Notifications).
        await supabase.from('notification_send_log').insert({
          tenant_id: item.tenant_id,
          trigger_key: `streak.${item.kind}`,
          recipient_email: item.to_email,
          subject: email.subject,
          status: result.ok ? 'sent' : 'failed',
          error_message: result.ok ? null : result.error,
          sent_at: new Date().toISOString(),
          // What was sent (migration 080). Reply-To is left out: it carries the reply token.
          from_address: payload.from as string,
          body_html: email.html,
          body_text: email.text,
        })
      } catch (err) {
        totals.failed++
        const message = err instanceof Error ? err.message : String(err)
        console.error(`[streak-email-dispatch] ${item.id}:`, message)
        await supabase.rpc('streak_email_complete', {
          p_id: item.id,
          p_status: 'failed',
          p_reason: `Dispatch error: ${message}`.slice(0, 1000),
          p_subject: subject || null,
        })
      }
    }
  }

  return jsonResponse(req, totals, 200)
})
