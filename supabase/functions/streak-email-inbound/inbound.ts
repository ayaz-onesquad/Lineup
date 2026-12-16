// Reply-by-email helpers: webhook signature, addresses and the reply token,
// quoted-text stripping, text -> stored HTML, automatic-reply detection and
// the confirmation / rejection emails.
//
// No Deno or network APIs here (Web Crypto only), so the unit tests run under
// node --test as well as Deno.

import { emailLayout, escapeHtml } from '../streak-email-dispatch/email.ts'

// ---------------------------------------------------------------------------
// Webhook signature (Resend signs with Svix)
// ---------------------------------------------------------------------------
// Signed content is "<svix-id>.<svix-timestamp>.<raw body>", HMAC-SHA256 with
// the base64 key after the "whsec_" prefix. The svix-signature header holds
// one or more space-separated "v1,<base64>" values (several during a secret
// rotation). Timestamps more than 5 minutes off are refused (replay guard).

export const SIGNATURE_TOLERANCE_SECONDS = 5 * 60

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64)
  const out = new Uint8Array(new ArrayBuffer(bin.length))
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export async function svixSignature(secret: string, id: string, timestamp: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    base64ToBytes(secret.replace(/^whsec_/, '')),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${timestamp}.${body}`))
  return bytesToBase64(new Uint8Array(sig))
}

export async function verifyWebhook(opts: {
  secret: string
  id: string | null
  timestamp: string | null
  signature: string | null
  body: string
  now?: Date
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { secret, id, timestamp, signature, body } = opts
  if (!id || !timestamp || !signature) return { ok: false, reason: 'missing signature headers' }
  const ts = Number(timestamp)
  if (!Number.isFinite(ts)) return { ok: false, reason: 'bad timestamp' }
  const nowSec = Math.floor((opts.now ?? new Date()).getTime() / 1000)
  if (Math.abs(nowSec - ts) > SIGNATURE_TOLERANCE_SECONDS) return { ok: false, reason: 'timestamp outside tolerance' }
  let expected: string
  try {
    expected = await svixSignature(secret, id, timestamp, body)
  } catch {
    return { ok: false, reason: 'bad secret' }
  }
  const match = signature
    .split(' ')
    .map(part => part.split(','))
    .some(([version, sig]) => version === 'v1' && !!sig && constantTimeEqual(sig, expected))
  return match ? { ok: true } : { ok: false, reason: 'signature mismatch' }
}

// ---------------------------------------------------------------------------
// Addresses and the reply token
// ---------------------------------------------------------------------------

/** "Ayaz <Ayaz@Example.com>" -> "ayaz@example.com"; "" when there is no address. */
export function bareAddress(value: unknown): string {
  if (typeof value !== 'string') {
    if (value && typeof value === 'object' && 'email' in value) return bareAddress((value as { email: unknown }).email)
    return ''
  }
  const angle = value.match(/<([^<>\s]+@[^<>\s]+)>/)
  const raw = angle ? angle[1] : value.trim()
  return /^[^\s@]+@[^\s@]+$/.test(raw) ? raw.toLowerCase() : ''
}

/** Every address in a field that may be a string, a comma list or an array. */
export function addressList(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(addressList)
  if (typeof value === 'string') return value.split(',').map(bareAddress).filter(Boolean)
  const one = bareAddress(value)
  return one ? [one] : []
}

/**
 * The token from reply+<token>@domain, where reply@domain is the configured
 * STREAK_REPLY_ADDRESS. Tokens are 16 letters/digits (email.ts); 40-hex tokens
 * from the first reminders sent are still accepted.
 */
export function extractToken(recipients: string[], replyBase: string | null | undefined): string | null {
  const base = bareAddress(replyBase)
  if (!base) return null
  const [local, domain] = base.split('@')
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`^${esc(local)}\\+([a-z0-9]{16}|[0-9a-f]{40})@${esc(domain)}$`)
  for (const r of recipients) {
    const m = r.toLowerCase().match(pattern)
    if (m) return m[1]
  }
  return null
}

// ---------------------------------------------------------------------------
// Automatic replies (out of office, vacation responders, bounces)
// ---------------------------------------------------------------------------

/** Headers from the received-email API, as an object or a list of {name, value}. */
export function headerMap(headers: unknown): Map<string, string> {
  const map = new Map<string, string>()
  if (Array.isArray(headers)) {
    for (const h of headers) {
      if (h && typeof h === 'object' && 'name' in h) {
        map.set(String((h as { name: unknown }).name).toLowerCase(), String((h as { value?: unknown }).value ?? ''))
      }
    }
  } else if (headers && typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
      map.set(k.toLowerCase(), Array.isArray(v) ? v.join(', ') : String(v ?? ''))
    }
  }
  return map
}

export function isAutomaticReply(headers: Map<string, string>, subject: string | null | undefined, from: string): boolean {
  const auto = headers.get('auto-submitted')
  if (auto && auto.trim().toLowerCase() !== 'no') return true
  const precedence = (headers.get('precedence') ?? '').toLowerCase()
  if (['bulk', 'junk', 'list', 'auto_reply'].includes(precedence.trim())) return true
  if (headers.has('x-autoreply') || headers.has('x-autorespond')) return true
  if (/^(mailer-daemon|postmaster|no-?reply)@/i.test(from)) return true
  return /^(auto(matic)?[ -]?reply|out of (the )?office|automatische antwort|réponse automatique|respuesta automática)\b/i.test(
    (subject ?? '').trim()
  )
}

// ---------------------------------------------------------------------------
// The member's own words: drop quoted text and signatures
// ---------------------------------------------------------------------------

const WROTE = /^(On|Le|El|Am|Op|Il|Em)\s.+\s(wrote|a écrit|escribió|schrieb|schreef|ha scritto|escreveu)\s*:?\s*$/i
const CUT_LINE = [
  /^-{2,}\s*Original Message\s*-{2,}/i,
  /^-{2,}\s*Forwarded message\s*-{2,}/i,
  /^_{8,}\s*$/, // Outlook separator
  /^-- ?$/, // signature delimiter
  /^Sent from my \w+/i,
  /^Sent from (Mail|Outlook|Yahoo Mail|Gmail)\b/i,
  /^Get Outlook for /i,
  /^>/, // quoted line
]

export function extractReply(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const kept: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd()
    const t = line.trim()
    if (CUT_LINE.some(re => re.test(t))) break
    if (WROTE.test(t)) break
    // "On Mon, Jan 4, 2027 at 8:00 PM LineUp <x@y>\nwrote:" wrapped over two lines
    if (/^(On|Le|El|Am|Op)\s/i.test(t) && i + 1 < lines.length && WROTE.test(`${t} ${lines[i + 1].trim()}`)) break
    // Outlook header block: "From: ..." followed by Sent/Date/To/Subject
    if (/^From:\s/i.test(t) && lines.slice(i + 1, i + 5).some(l => /^(Sent|Date|To|Subject):\s/i.test(l.trim()))) break
    kept.push(line)
  }
  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Plain text of an HTML body, quoted blocks removed (used when there is no text part). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, '')
    .replace(/<div[^>]*class="[^"]*(gmail_quote|OutlookMessageHeader)[^"]*"[\s\S]*$/i, '')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&amp;/g, '&')
}

export const MAX_ENTRY_CHARS = 20000
/** Mirrors the streak_entries_content_size check on stored HTML (migration 076). */
export const MAX_ENTRY_HTML = 100000

/**
 * Stored entry HTML (the editor's format): paragraphs from blank-line breaks,
 * <br> inside a paragraph. Everything is escaped, so no markup from the email
 * survives: the result is safe by construction.
 */
export function textToEntryHtml(text: string): string {
  // Escaping can grow the text up to six times (" becomes &quot;), so clip
  // until the HTML fits the streak_entries_content_size check (migration 076).
  let limit = MAX_ENTRY_CHARS
  for (;;) {
    const html = renderEntryHtml(text, limit)
    if (html.length <= MAX_ENTRY_HTML || limit <= 0) return html
    limit = Math.max(0, Math.floor((limit * MAX_ENTRY_HTML) / html.length) - 16)
  }
}

function renderEntryHtml(text: string, limit: number): string {
  const clipped = text.length > limit ? `${text.slice(0, limit)}…` : text
  return clipped
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean)
    .map(p => `<p>${p.split('\n').map(escapeHtml).join('<br>')}</p>`)
    .join('')
}

// ---------------------------------------------------------------------------
// Our answer
// ---------------------------------------------------------------------------

export interface InboundResult {
  id: string
  status: 'accepted' | 'rejected' | 'ignored' | 'duplicate' | 'error'
  code: string | null
  reason: string | null
  duplicate: boolean
  reply: boolean
  reply_to?: string | null
  streak_id?: string | null
  streak_title?: string | null
  day_id?: string | null
  period_label?: string | null
  current_count?: number | null
  first_name?: string | null
}

function days(n: number): string {
  return `${n} ${n === 1 ? 'day' : 'days'}`
}

function reSubject(subject: string | null | undefined): string {
  const s = (subject ?? '').replace(/[\r\n]+/g, ' ').trim()
  if (!s) return 'Your streak reply'
  return (/^re:/i.test(s) ? s : `Re: ${s}`).slice(0, 300)
}

export function buildAnswer(
  r: InboundResult,
  opts: { appUrl: string; originalSubject: string | null | undefined }
): { subject: string; html: string; text: string } {
  const app = opts.appUrl.replace(/\/+$/, '')
  const title = r.streak_title || 'your streak'
  const streakUrl = r.streak_id ? `${app}/streaks/${r.streak_id}` : app
  const subject = reSubject(opts.originalSubject)
  const greeting = r.first_name ? `Hi ${r.first_name},` : 'Hi,'
  const footer = 'You get this because you replied to a LineUp streak reminder.'

  if (r.status === 'accepted') {
    const label = r.period_label || 'today'
    const { html, text } = emailLayout({
      subject,
      eyebrow: title,
      heading: `Logged for ${label}`,
      hero: (r.current_count ?? 0) > 0 ? { value: String(r.current_count), label: 'day streak' } : null,
      greeting,
      lines: [`Logged for ${label}. Your streak: ${days(r.current_count ?? 0)}.`],
      button: { label: 'View the streak', url: streakUrl },
      strongLine: null,
      footer,
    })
    return { subject, html, text }
  }

  const advice: Record<string, string> = {
    sender_mismatch: 'Reply from the address the reminder was sent to, or log it in LineUp.',
    window_closed: r.period_label
      ? `${r.period_label} has closed for entries. Today's entry can be logged in LineUp.`
      : 'Today\'s entry can be logged in LineUp.',
    too_short: 'Reply again with a little more, or log it in LineUp.',
    empty: 'Write your note above the quoted reminder and send it again, or log it in LineUp.',
  }
  const lines = [r.reason || 'Your reply could not be logged.', advice[r.code ?? ''] ?? 'You can log it in LineUp.']
  const { html, text } = emailLayout({
    subject,
    eyebrow: title,
    heading: 'Not logged',
    tone: 'neutral',
    greeting,
    lines,
    button: { label: 'Open LineUp', url: r.streak_id ? `${streakUrl}?log=1` : app },
    strongLine: null,
    footer,
  })
  return { subject, html, text }
}
