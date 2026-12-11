// Streak email content: subjects, HTML and plain text, plus reply tokens.
// Pure (no Deno or network imports) so it runs under `node --test` too.
// The look matches the app's existing notification templates (migration 072).

export type StreakEmailKind = 'reminder' | 'last_call' | 'nudge' | 'milestone' | 'team_milestone' | 'test'

// One row as returned by public.streak_email_claim.
export interface StreakEmailItem {
  id: string
  kind: StreakEmailKind
  tenant_id: string
  to_email: string
  first_name: string | null
  streak_id: string
  streak_title: string
  is_member: boolean
  current_count: number
  best_count: number
  team_current_count: number | null
  grace_minutes: number | null
  day_id: string | null
  period_date: string | null
  period_label: string | null
  due_at: string | null
  closes_at: string | null
  minutes_left: number | null
  team_logged: number | null
  team_total: number | null
  nudge_from_name: string | null
  milestone_value: number | null
}

export interface BuildOptions {
  appUrl: string
  // True when this email carries a working Reply-To token.
  replyEnabled: boolean
}

export interface BuiltEmail {
  subject: string
  html: string
  text: string
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

// Subjects are plain text; strip anything that could break the header.
function cleanSubject(subject: string): string {
  return subject.replace(/[\r\n]+/g, ' ').slice(0, 200)
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

// "6 hours", "1 hour 30 minutes", "45 minutes"
export function durationText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes))
  const h = Math.floor(m / 60)
  const rest = m % 60
  if (h === 0) return plural(rest, 'minute')
  if (rest === 0) return plural(h, 'hour')
  return `${plural(h, 'hour')} ${plural(rest, 'minute')}`
}

// "9h 55m", "45m"
function shortDuration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes))
  const h = Math.floor(m / 60)
  return h > 0 ? `${h}h ${m % 60}m` : `${m}m`
}

function logUrl(item: StreakEmailItem, appUrl: string): string {
  const base = `${appUrl.replace(/\/+$/, '')}/streaks/${encodeURIComponent(item.streak_id)}`
  return item.day_id ? `${base}?log=1&day=${encodeURIComponent(item.day_id)}` : base
}

function streakUrl(item: StreakEmailItem, appUrl: string): string {
  return `${appUrl.replace(/\/+$/, '')}/streaks/${encodeURIComponent(item.streak_id)}`
}

export function buildSubject(item: StreakEmailItem): string {
  const title = item.streak_title
  const n = item.current_count ?? 0
  switch (item.kind) {
    case 'reminder':
      return cleanSubject(`Day ${n + 1} of ${title} - log today`)
    case 'test':
      return cleanSubject(`[Test] Day ${n + 1} of ${title} - log today`)
    case 'last_call': {
      const left = durationText(item.minutes_left ?? item.grace_minutes ?? 0)
      return cleanSubject(
        n > 0 ? `${left} left to save your ${n}-day streak` : `${left} left to log ${title} for ${item.period_label ?? 'today'}`
      )
    }
    case 'nudge':
      return cleanSubject(`${item.nudge_from_name ?? 'A teammate'} nudged you: log ${title} today`)
    case 'milestone':
      return cleanSubject(`You reached a ${item.milestone_value}-day streak on ${title}`)
    case 'team_milestone':
      return cleanSubject(`Your team reached ${item.milestone_value} days on ${title}`)
  }
}

interface Content {
  heading: string
  lines: string[] // plain text; escaped when rendered
  button: { label: string; url: string } | null
  replyLine: boolean
  footer: string
}

function content(item: StreakEmailItem, opts: BuildOptions): Content {
  const n = item.current_count ?? 0
  const lines: string[] = []
  const footerMember = `You get this because you are a member of ${item.streak_title} in LineUp. You can turn reminders off on the streak page under My reminders.`
  const teamLine =
    item.team_total && item.team_total > 1 && item.team_logged !== null
      ? `Team: ${item.team_logged} of ${item.team_total} logged${item.period_label ? ` for ${item.period_label}` : ' today'}.`
      : null
  const windowLine =
    item.day_id && item.period_label && item.minutes_left !== null
      ? `Logging for ${item.period_label} - closes in ${shortDuration(item.minutes_left)}.`
      : null

  switch (item.kind) {
    case 'reminder':
    case 'test':
    case 'last_call': {
      const isLast = item.kind === 'last_call'
      if (item.kind === 'test') lines.push('This is a test of the daily reminder. Nothing was logged and no reply will be read.')
      if (item.kind === 'test' && !item.is_member) lines.push('You are not a member of this streak, so the counts below are zero.')
      lines.push(n > 0 ? `Your streak: ${plural(n, 'day')}. Log today to make it ${n + 1}.` : 'Log today to start your streak.')
      if (isLast) {
        lines.push(
          `The day has ended, but you have ${durationText(item.minutes_left ?? 0)} of grace left to log it${n > 0 ? ' and keep your streak' : ''}.`
        )
      }
      if (teamLine) lines.push(teamLine)
      if (windowLine) lines.push(windowLine)
      return {
        heading: isLast ? 'Last call' : `Day ${n + 1} - log today`,
        lines,
        button: { label: item.day_id ? `Log ${item.period_label ?? 'today'}` : 'Open the streak', url: logUrl(item, opts.appUrl) },
        replyLine: opts.replyEnabled && item.kind !== 'test',
        footer: item.kind === 'test' ? 'Sent because you asked for a test reminder in LineUp.' : footerMember,
      }
    }
    case 'nudge':
      lines.push(`${item.nudge_from_name ?? 'A teammate'} nudged you to log ${item.streak_title} today.`)
      if (n > 0) lines.push(`Your streak: ${plural(n, 'day')}.`)
      if (teamLine) lines.push(teamLine)
      if (windowLine) lines.push(windowLine)
      return {
        heading: 'You were nudged',
        lines,
        button: { label: 'Log today', url: logUrl(item, opts.appUrl) },
        replyLine: false,
        footer: footerMember,
      }
    case 'milestone':
      lines.push(`You logged ${item.streak_title} ${plural(item.milestone_value ?? 0, 'day')} in a row.`)
      if (item.best_count > (item.milestone_value ?? 0)) lines.push(`Your best: ${plural(item.best_count, 'day')}.`)
      return {
        heading: `${item.milestone_value}-day streak`,
        lines,
        button: { label: 'See the streak', url: streakUrl(item, opts.appUrl) },
        replyLine: false,
        footer: `You get this because you earned a milestone on ${item.streak_title} in LineUp.`,
      }
    case 'team_milestone':
      lines.push(`Your team kept ${item.streak_title} going for ${plural(item.milestone_value ?? 0, 'day')} in a row.`)
      return {
        heading: `Team: ${item.milestone_value} days`,
        lines,
        button: { label: 'See the streak', url: streakUrl(item, opts.appUrl) },
        replyLine: false,
        footer: footerMember,
      }
  }
}

export function buildEmail(item: StreakEmailItem, opts: BuildOptions): BuiltEmail {
  const c = content(item, opts)
  const subject = buildSubject(item)
  const { html, text } = emailLayout({
    subject,
    eyebrow: item.streak_title,
    heading: c.heading,
    greeting: item.first_name ? `Hi ${item.first_name},` : 'Hi,',
    lines: c.lines,
    button: c.button,
    strongLine: c.replyLine ? 'Reply to this email with what you did to log it.' : null,
    footer: c.footer,
  })
  return { subject, html, text }
}

export interface EmailLayoutParts {
  subject: string
  /** Small line above the heading (the streak title) */
  eyebrow: string
  heading: string
  greeting: string
  /** Plain text paragraphs; escaped here */
  lines: string[]
  button: { label: string; url: string } | null
  /** Optional bold closing line */
  strongLine: string | null
  footer: string
}

/** The LineUp streak email look (migration 072 template), as HTML and plain text. */
export function emailLayout(p: EmailLayoutParts): { html: string; text: string } {
  const paragraphs = [p.greeting, ...p.lines]
    .map(l => `<p style="margin: 0 0 14px; color: #3f3f46; font-size: 15px; line-height: 1.5;">${escapeHtml(l)}</p>`)
    .join('\n')
  const button = p.button
    ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin-top: 24px;">
<tr><td style="background-color: #0f62fe; border-radius: 6px;">
<a href="${escapeHtml(p.button.url)}" style="display: inline-block; padding: 12px 24px; color: #ffffff; text-decoration: none; font-size: 15px; font-weight: 600;">${escapeHtml(p.button.label)}</a>
</td></tr></table>`
    : ''
  const strong = p.strongLine
    ? `<p style="margin: 24px 0 0; color: #18181b; font-size: 15px; font-weight: 600;">${escapeHtml(p.strongLine)}</p>`
    : ''

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${escapeHtml(p.subject)}</title></head>
<body style="margin: 0; padding: 0; background-color: #f4f4f5; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;">
<table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" style="background-color: #f4f4f5;">
<tr><td style="padding: 40px 20px;">
<table role="presentation" cellspacing="0" cellpadding="0" border="0" width="600" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; overflow: hidden;">
<tr><td style="background-color: #0f62fe; padding: 28px 40px;">
<p style="margin: 0; color: #dbe7ff; font-size: 14px; font-weight: 600;">${escapeHtml(p.eyebrow)}</p>
<h1 style="margin: 6px 0 0; color: #ffffff; font-size: 24px; font-weight: 600;">${escapeHtml(p.heading)}</h1>
</td></tr>
<tr><td style="padding: 32px 40px;">
${paragraphs}
${button}
${strong}
</td></tr>
<tr><td style="padding: 20px 40px; background-color: #fafafa; border-top: 1px solid #e4e4e7;">
<p style="margin: 0; color: #71717a; font-size: 13px;">${escapeHtml(p.footer)}</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`

  const text = [
    p.greeting,
    '',
    ...p.lines,
    '',
    ...(p.button ? [`${p.button.label}: ${p.button.url}`, ''] : []),
    ...(p.strongLine ? [p.strongLine, ''] : []),
    '--',
    p.footer,
  ].join('\n')

  return { html, text }
}

// Kinds whose Reply-To carries a token that Phase 7 turns into an entry.
export function wantsReplyToken(kind: StreakEmailKind): boolean {
  return kind === 'reminder' || kind === 'last_call'
}

// 160 random bits, lowercase hex: survives mail systems that change case.
// 16 characters from a 32-letter alphabet without look-alikes (0/o, 1/l):
// 80 random bits. Short enough not to look like spam in a Reply-To, and only
// usable together with the member's own sender address before the day closes.
const TOKEN_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'
export const REPLY_TOKEN_LENGTH = 16

export function generateReplyToken(): string {
  const bytes = new Uint8Array(REPLY_TOKEN_LENGTH)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => TOKEN_ALPHABET[b & 31]).join('')
}

/** The Reply-To header value: a friendly name in front of the tokened address. */
export function replyToHeader(address: string, name = 'LineUp Streaks'): string {
  return `${name} <${address}>`
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

// "reply@in.example.com" + token -> "reply+<token>@in.example.com".
// Returns null when the configured address is not usable.
export function replyAddress(base: string | undefined | null, token: string): string | null {
  const trimmed = (base ?? '').trim().toLowerCase()
  const match = /^([a-z0-9._-]+)@([a-z0-9.-]+\.[a-z]{2,})$/.exec(trimmed)
  if (!match) return null
  return `${match[1]}+${token}@${match[2]}`
}
