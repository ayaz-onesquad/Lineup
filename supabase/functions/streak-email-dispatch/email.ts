// Streak email content: subjects, HTML and plain text, plus reply tokens.
// Pure (no Deno or network imports) so it runs under `node --test` too.
// A bright streak look: flame header with the day number (feedback FB-002).

export type StreakEmailKind = 'reminder' | 'last_call' | 'nudge' | 'milestone' | 'team_milestone' | 'test' | 'team_day'

export interface TeamEntryNote {
  html: string
  source: 'app' | 'email' | string
}

// One member in a team day summary (migration 084).
export interface TeamEntry {
  user_id: string
  name: string
  is_you: boolean
  count: number | null
  completed_at: string | null
  notes: TeamEntryNote[]
}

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
  // team_day only (migration 084)
  notes_shared?: boolean
  team_entries?: TeamEntry[] | null
  team_milestone_value?: number | null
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
      return cleanSubject(`Day ${n + 1} of ${title}: log today`)
    case 'test':
      return cleanSubject(`[Test] Day ${n + 1} of ${title}: log today`)
    case 'last_call': {
      const left = durationText(item.minutes_left ?? item.grace_minutes ?? 0)
      return cleanSubject(
        n > 0 ? `${left} left to save your ${n} day streak` : `${left} left to log ${title} for ${item.period_label ?? 'today'}`
      )
    }
    case 'nudge':
      return cleanSubject(`${item.nudge_from_name ?? 'A teammate'} nudged you: log ${title} today`)
    case 'milestone':
      return cleanSubject(`You reached a ${item.milestone_value} day streak on ${title}`)
    case 'team_milestone':
      return cleanSubject(`Your team reached ${item.milestone_value} days on ${title}`)
    case 'team_day':
      return cleanSubject(`Congratulations, Day ${teamDay(item)} done on ${title}`)
  }
}

function teamDay(item: StreakEmailItem): number {
  return Math.max(1, item.team_current_count ?? 1)
}

// ---------------------------------------------------------------------------
// Notes: stored as sanitized Tiptap HTML. In email they become escaped plain
// paragraphs, so nothing from a note can inject markup.
// ---------------------------------------------------------------------------
const NOTE_EMAIL_LIMIT = 1500

export function noteToText(html: string): string {
  return String(html ?? '')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/(p|div|h[1-6]|blockquote|ul|ol)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** A member's notes for the day as plain text, trimmed for email. */
export function memberNoteText(notes: TeamEntryNote[]): { text: string; trimmed: boolean } {
  const full = notes.map(n => noteToText(n.html)).filter(Boolean).join('\n\n')
  if (full.length <= NOTE_EMAIL_LIMIT) return { text: full, trimmed: false }
  const cut = full.slice(0, NOTE_EMAIL_LIMIT)
  const at = Math.max(cut.lastIndexOf(' '), NOTE_EMAIL_LIMIT - 40)
  return { text: `${cut.slice(0, at).trimEnd()}…`, trimmed: true }
}

interface Content {
  heading: string
  hero: { value: string; label: string } | null
  lines: string[] // plain text; escaped when rendered
  sections: EmailSection[]
  button: { label: string; url: string } | null
  replyLine: boolean
  footer: string
}

function streakHero(n: number): { value: string; label: string } | null {
  return n > 0 ? { value: String(n), label: 'day streak' } : null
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
      ? `Logging for ${item.period_label} closes in ${shortDuration(item.minutes_left)}.`
      : null
  const none = { hero: null, sections: [] as EmailSection[] }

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
        ...none,
        heading: isLast ? 'Last call' : n > 0 ? `Day ${n + 1} is waiting` : 'Day 1 starts today',
        hero: streakHero(n),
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
        ...none,
        heading: 'You were nudged',
        hero: streakHero(n),
        lines,
        button: { label: 'Log today', url: logUrl(item, opts.appUrl) },
        replyLine: false,
        footer: footerMember,
      }
    case 'milestone':
      lines.push(`You logged ${item.streak_title} ${plural(item.milestone_value ?? 0, 'day')} in a row.`)
      if (item.best_count > (item.milestone_value ?? 0)) lines.push(`Your best: ${plural(item.best_count, 'day')}.`)
      return {
        ...none,
        heading: 'Milestone reached',
        hero: { value: String(item.milestone_value ?? 0), label: 'day streak' },
        lines,
        button: { label: 'See the streak', url: streakUrl(item, opts.appUrl) },
        replyLine: false,
        footer: `You get this because you earned a milestone on ${item.streak_title} in LineUp.`,
      }
    case 'team_milestone':
      lines.push(`Your team kept ${item.streak_title} going for ${plural(item.milestone_value ?? 0, 'day')} in a row.`)
      return {
        ...none,
        heading: 'Team milestone',
        hero: { value: String(item.milestone_value ?? 0), label: 'days as a team' },
        lines,
        button: { label: 'See the streak', url: streakUrl(item, opts.appUrl) },
        replyLine: false,
        footer: footerMember,
      }
    case 'team_day': {
      const day = teamDay(item)
      const entries = item.team_entries ?? []
      lines.push(
        `Everyone on ${item.streak_title} logged ${item.period_label ?? 'today'}. ` +
          (day > 1 ? `That makes ${plural(day, 'day')} in a row as a team.` : 'Day one of your team streak is in the books.')
      )
      if (item.team_milestone_value) lines.push(`That is a ${item.team_milestone_value} day team milestone. Well done, all of you.`)
      if (!item.notes_shared) lines.push('Notes on this streak are visible to admins only, so they are not included here.')
      const sections: EmailSection[] = entries.map(e => {
        const note = item.notes_shared ? memberNoteText(e.notes ?? []) : { text: '', trimmed: false }
        const viaEmail = (e.notes ?? []).some(x => x.source === 'email')
        const meta = [`${Math.max(0, e.count ?? 0)} day streak`, viaEmail ? 'logged by email' : null]
          .filter(Boolean)
          .join(' · ')
        return {
          title: e.is_you ? `${e.name} (you)` : e.name,
          meta,
          body: note.text,
          more: note.trimmed ? { label: 'Read the rest in LineUp', url: streakUrl(item, opts.appUrl) } : null,
        }
      })
      return {
        heading: `Congratulations, Day ${day}`,
        hero: { value: String(day), label: day === 1 ? 'team day' : 'team days in a row' },
        lines,
        sections,
        button: { label: 'See the streak', url: streakUrl(item, opts.appUrl) },
        replyLine: false,
        footer: `You get this because you are a member of ${item.streak_title} in LineUp and everyone logged for the day.`,
      }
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
    hero: c.hero,
    greeting: item.first_name ? `Hi ${item.first_name},` : 'Hi,',
    lines: c.lines,
    sections: c.sections,
    button: c.button,
    strongLine: c.replyLine ? 'Reply to this email with what you did to log it.' : null,
    footer: c.footer,
  })
  return { subject, html, text }
}

export interface EmailSection {
  title: string
  meta: string
  /** Plain text; escaped and split into paragraphs here */
  body: string
  more: { label: string; url: string } | null
}

export interface EmailLayoutParts {
  subject: string
  /** Small line above the heading (the streak title) */
  eyebrow: string
  heading: string
  /** Big flame and number at the top, e.g. 12 / "day streak" */
  hero?: { value: string; label: string } | null
  /** 'streak' is the bright flame header; 'neutral' is for problems */
  tone?: 'streak' | 'neutral'
  greeting: string
  /** Plain text paragraphs; escaped here */
  lines: string[]
  /** Cards under the paragraphs (the team summary's notes) */
  sections?: EmailSection[]
  button: { label: string; url: string } | null
  /** Optional bold closing line */
  strongLine: string | null
  footer: string
}

const FLAME = '🔥'
const ORANGE = '#ea580c'

function paragraphsHtml(text: string, style: string): string {
  return text
    .split(/\n{2,}|\n(?=• )/)
    .map(p => p.trim())
    .filter(Boolean)
    .map(p => `<p style="${style}">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('\n')
}

/** The LineUp Streaks email look: a bright flame header, as HTML and plain text. */
export function emailLayout(p: EmailLayoutParts): { html: string; text: string } {
  const neutral = p.tone === 'neutral'
  const headerBg = neutral
    ? 'background-color: #3f3f46;'
    : `background-color: ${ORANGE}; background-image: linear-gradient(135deg, #fb923c 0%, #ea580c 55%, #e11d48 100%);`
  const accent = neutral ? '#3f3f46' : ORANGE
  const paragraphs = [p.greeting, ...p.lines]
    .map(l => `<p style="margin: 0 0 14px; color: #3f3f46; font-size: 15px; line-height: 1.55;">${escapeHtml(l)}</p>`)
    .join('\n')
  const hero = p.hero
    ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin: 18px 0 4px;"><tr>
<td style="font-size: 44px; line-height: 1; padding-right: 12px; vertical-align: middle;">${FLAME}</td>
<td style="vertical-align: middle;">
<p style="margin: 0; color: #ffffff; font-size: 52px; line-height: 1; font-weight: 800; letter-spacing: -1px;">${escapeHtml(p.hero.value)}</p>
<p style="margin: 4px 0 0; color: #ffedd5; font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: 1.5px;">${escapeHtml(p.hero.label)}</p>
</td></tr></table>`
    : ''
  const sections = (p.sections ?? [])
    .map(
      s => `<table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" style="margin: 0 0 12px; background-color: #fff7ed; border-left: 4px solid #fb923c; border-radius: 8px;">
<tr><td style="padding: 16px 18px;">
<p style="margin: 0; color: #18181b; font-size: 15px; font-weight: 700;">${FLAME} ${escapeHtml(s.title)}</p>
${s.meta ? `<p style="margin: 2px 0 0; color: #9a3412; font-size: 12px; font-weight: 600;">${escapeHtml(s.meta)}</p>` : ''}
${s.body ? `<div style="margin-top: 10px;">${paragraphsHtml(s.body, 'margin: 0 0 8px; color: #3f3f46; font-size: 14px; line-height: 1.55;')}</div>` : ''}
${s.more ? `<p style="margin: 6px 0 0;"><a href="${escapeHtml(s.more.url)}" style="color: ${ORANGE}; font-size: 13px; font-weight: 600;">${escapeHtml(s.more.label)}</a></p>` : ''}
</td></tr></table>`
    )
    .join('\n')
  const button = p.button
    ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin-top: 24px;">
<tr><td style="background-color: ${accent}; border-radius: 999px;">
<a href="${escapeHtml(p.button.url)}" style="display: inline-block; padding: 13px 28px; color: #ffffff; text-decoration: none; font-size: 15px; font-weight: 700;">${escapeHtml(p.button.label)}</a>
</td></tr></table>`
    : ''
  const strong = p.strongLine
    ? `<p style="margin: 24px 0 0; color: #18181b; font-size: 15px; font-weight: 600;">${escapeHtml(p.strongLine)}</p>`
    : ''

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${escapeHtml(p.subject)}</title></head>
<body style="margin: 0; padding: 0; background-color: #fff7ed; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;">
<table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" style="background-color: #fff7ed;">
<tr><td style="padding: 32px 16px;">
<table role="presentation" cellspacing="0" cellpadding="0" border="0" width="600" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden;">
<tr><td style="${headerBg} padding: 28px 36px 30px;">
<p style="margin: 0; color: #ffedd5; font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 1.5px;">${escapeHtml(p.eyebrow)}</p>
${hero}
<h1 style="margin: 10px 0 0; color: #ffffff; font-size: 26px; line-height: 1.2; font-weight: 800;">${escapeHtml(p.heading)}</h1>
</td></tr>
<tr><td style="padding: 30px 36px;">
${paragraphs}
${sections ? `<div style="margin-top: 18px;">${sections}</div>` : ''}
${button}
${strong}
</td></tr>
<tr><td style="padding: 18px 36px; background-color: #fafafa; border-top: 1px solid #f4f4f5;">
<p style="margin: 0; color: #71717a; font-size: 12px; line-height: 1.5;">${escapeHtml(p.footer)}</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`

  const sectionText = (p.sections ?? []).flatMap(s => [
    `${FLAME} ${s.title}${s.meta ? ` (${s.meta})` : ''}`,
    ...(s.body ? [s.body] : []),
    ...(s.more ? [`${s.more.label}: ${s.more.url}`] : []),
    '',
  ])
  const text = [
    ...(p.hero ? [`${FLAME} ${p.hero.value} ${p.hero.label}`, ''] : []),
    p.greeting,
    '',
    ...p.lines,
    '',
    ...sectionText,
    ...(p.button ? [`${p.button.label}: ${p.button.url}`, ''] : []),
    ...(p.strongLine ? [p.strongLine, ''] : []),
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
