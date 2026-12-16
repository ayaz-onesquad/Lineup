/**
 * Streaks: option lists, labels and small pure helpers shared by the
 * overview, detail page, create form and Quick-View.
 * Spec: .planning/STREAKS-BUILD-PLAN.md (section 3.3 for settings).
 */
import type { StreakDay, StreakDayUiState, StreakStatus, StreakVisibility } from '@/types/database'

/** Defaults from spec 3.3. The database has the same defaults (migration 076). */
export const STREAK_DEFAULTS = {
  grace_minutes: 360,
  default_reminder_time: '20:00',
  last_call_enabled: true,
  min_entry_chars: 0,
  visibility: 'members' as StreakVisibility,
  team_threshold_pct: 100,
} as const

export const STREAK_VISIBILITY_OPTIONS: { value: StreakVisibility; label: string; description: string }[] = [
  {
    value: 'members',
    label: 'Members',
    description: 'Everyone in the streak reads each other’s entries',
  },
  {
    value: 'admins',
    label: 'Admins only',
    description: 'Members see counts and who logged, but only their own entries',
  },
]

export const STREAK_STATUS_OPTIONS: { value: StreakStatus; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'paused', label: 'Paused' },
  { value: 'archived', label: 'Archived' },
]

export const STREAK_STATUS_STYLES: Record<StreakStatus, string> = {
  active: 'border-green-500/40 bg-green-500/10 text-green-700 dark:text-green-400',
  paused: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400',
  archived: 'border-muted-foreground/30 bg-muted text-muted-foreground',
}

export function streakStatusLabel(status: StreakStatus): string {
  return STREAK_STATUS_OPTIONS.find(o => o.value === status)?.label ?? status
}

export function streakVisibilityLabel(visibility: StreakVisibility): string {
  return STREAK_VISIBILITY_OPTIONS.find(o => o.value === visibility)?.label ?? visibility
}

/** Grace period choices: 0 to 12 hours (spec 3.3). Values are minutes. */
export const STREAK_GRACE_OPTIONS = Array.from({ length: 13 }, (_, h) => ({
  value: String(h * 60),
  label: h === 0 ? 'No grace period' : `${h} hour${h === 1 ? '' : 's'}`,
}))

/** Team threshold choices: 50% to 100% in steps of 10. */
export const STREAK_THRESHOLD_OPTIONS = [50, 60, 70, 80, 90, 100].map(p => ({
  value: String(p),
  label: p === 100 ? '100% (everyone logs)' : `${p}% of members`,
}))

/** "20:00" or "20:00:00" -> "8:00 PM". */
export function formatReminderTime(time: string | null | undefined): string {
  if (!time) return '—'
  const [hStr, mStr = '00'] = time.split(':')
  const h = Number(hStr)
  if (Number.isNaN(h)) return time
  const suffix = h >= 12 ? 'PM' : 'AM'
  const hour12 = h % 12 === 0 ? 12 : h % 12
  return `${hour12}:${mStr.padStart(2, '0')} ${suffix}`
}

/** Normalise "20:00:00" to the "HH:MM" used by the selects. */
export function toHHMM(time: string | null | undefined): string {
  if (!time) return ''
  return time.slice(0, 5)
}

/** Every 15 minutes across the day (spec 3.3), values as "HH:MM". */
export const STREAK_REMINDER_TIME_OPTIONS = Array.from({ length: 96 }, (_, i) => {
  const h = Math.floor(i / 4)
  const m = (i % 4) * 15
  const value = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  return { value, label: formatReminderTime(value) }
})

export function formatGrace(minutes: number): string {
  if (minutes === 0) return 'No grace period'
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (m === 0) return `${h} hour${h === 1 ? '' : 's'}`
  return `${h}h ${m}m`
}

/** "STK-0007" */
export function streakCode(displayId: number | null | undefined): string {
  return `STK-${String(displayId ?? 0).padStart(4, '0')}`
}

/** The browser's timezone, used as the suggestion when a profile has none. */
export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/**
 * IANA timezone options for the profile picker. The database validates the
 * name against pg_timezone_names, so anything the browser offers is accepted.
 */
export function timezoneOptions(): { value: string; label: string; description?: string }[] {
  let zones: string[] = []
  try {
    const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
    zones = intl.supportedValuesOf?.('timeZone') ?? []
  } catch {
    zones = []
  }
  if (!zones.includes('UTC')) zones = ['UTC', ...zones]

  const now = new Date()
  return zones.map(zone => {
    let offset = ''
    try {
      offset =
        new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
          .formatToParts(now)
          .find(p => p.type === 'timeZoneName')?.value ?? ''
    } catch {
      offset = ''
    }
    return { value: zone, label: zone.replace(/_/g, ' '), description: offset || undefined }
  })
}

// ---------------------------------------------------------------------------
// Derived day state (spec 3.6) - never stored
// ---------------------------------------------------------------------------

/** Minutes since local midnight of `now` in `timeZone`. */
export function localMinutesOfDay(now: Date, timeZone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now)
    const h = Number(parts.find(p => p.type === 'hour')?.value ?? 0)
    const m = Number(parts.find(p => p.type === 'minute')?.value ?? 0)
    return h * 60 + m
  } catch {
    return now.getUTCHours() * 60 + now.getUTCMinutes()
  }
}

function minutesOf(time: string): number {
  const [h, m] = time.split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

/**
 * Done, Due, At risk (after reminder time), In grace (after due_at, before
 * closes_at), Missed or Restored.
 */
export function deriveDayState(
  day: Pick<StreakDay, 'status' | 'due_at' | 'closes_at'> & { timezone?: string },
  reminderTime: string,
  now: Date = new Date()
): StreakDayUiState {
  if (day.status === 'completed') return 'done'
  if (day.status === 'restored') return 'restored'
  if (day.status === 'missed') return 'missed'
  const t = now.getTime()
  if (t >= new Date(day.closes_at).getTime()) return 'missed' // job has not closed it yet
  if (t >= new Date(day.due_at).getTime()) return 'in_grace'
  const tz = day.timezone || 'UTC'
  return localMinutesOfDay(now, tz) >= minutesOf(reminderTime) ? 'at_risk' : 'due'
}

export const STREAK_DAY_STATE_LABELS: Record<StreakDayUiState, string> = {
  done: 'Done',
  due: 'Due',
  at_risk: 'At risk',
  in_grace: 'In grace',
  missed: 'Missed',
  restored: 'Restored',
}

export const STREAK_DAY_STATE_STYLES: Record<StreakDayUiState, string> = {
  done: 'border-green-500/40 bg-green-500/10 text-green-700 dark:text-green-400',
  restored: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-400',
  due: 'border-muted-foreground/30 bg-muted text-muted-foreground',
  at_risk: 'border-amber-500/50 bg-amber-500/15 text-amber-800 dark:text-amber-300',
  in_grace: 'border-red-500/50 bg-red-500/15 text-red-700 dark:text-red-400',
  missed: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400',
}

/** "3h 40m" until `iso`, or "now" when it has passed. */
export function timeLeft(iso: string, now: Date = new Date()): string {
  const ms = new Date(iso).getTime() - now.getTime()
  if (ms <= 0) return 'now'
  const totalMin = Math.floor(ms / 60000)
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  if (h === 0) return `${m}m`
  return `${h}h ${m}m`
}

/** The member's effective reminder time ("HH:MM"). */
export function effectiveReminderTime(
  member: { reminder_time_override: string | null },
  streak: { default_reminder_time: string }
): string {
  return toHHMM(member.reminder_time_override || streak.default_reminder_time)
}

/**
 * Largest stored entry, in characters of HTML. Mirrors the
 * streak_entries_content_size check (migration 076) so the dialog can say
 * "too long" instead of surfacing a constraint error.
 */
export const STREAK_ENTRY_MAX_HTML = 100000

/** True when a rich text entry is too large to save. */
export function streakEntryTooLong(html: string): boolean {
  return (html || '').length > STREAK_ENTRY_MAX_HTML
}

/**
 * Plain text of a rich text HTML string, whitespace collapsed and trimmed.
 * Mirrors public.streak_plain_text() (migration 077) so the length counter in
 * the log dialog agrees with what the database enforces.
 */
export function streakPlainText(html: string): string {
  return (html || '')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/blockquote)[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/[\s\u00a0\u200b\ufeff]+/g, ' ')
    .trim()
}

/** "Mon Dec 8" for a YYYY-MM-DD period date (a calendar date, no timezone shift). */
export function formatPeriodDate(periodDate: string): string {
  const [y, m, d] = periodDate.split('-').map(Number)
  return new Date(y, (m || 1) - 1, d || 1).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  })
}

/** "1 day" / "12 days" */
export function dayCount(n: number): string {
  return `${n} ${n === 1 ? 'day' : 'days'}`
}

/**
 * The day a new note files under by default (spec 3.7): the oldest day that
 * is still open, otherwise the newest day in its window (today).
 */
export function defaultLogDay<T extends Pick<StreakDay, 'status' | 'period_date'>>(days: T[]): T | undefined {
  const sorted = [...days].sort((a, b) => a.period_date.localeCompare(b.period_date))
  return sorted.find(d => d.status === 'open') ?? sorted[sorted.length - 1]
}

/** Whether a day still accepts entries at `now` (the database enforces this too). */
export function isDayWindowOpen(day: Pick<StreakDay, 'opens_at' | 'closes_at'>, now: Date = new Date()): boolean {
  const t = now.getTime()
  return t >= new Date(day.opens_at).getTime() && t < new Date(day.closes_at).getTime()
}

/** Short time-left text for a day's state: "4h 10m left", "1h 5m grace left". */
export function dayTimeLeftLabel(
  day: Pick<StreakDay, 'due_at' | 'closes_at'>,
  state: StreakDayUiState,
  now: Date = new Date()
): string | null {
  if (state === 'due' || state === 'at_risk') return `${timeLeft(day.due_at, now)} left`
  if (state === 'in_grace') return `${timeLeft(day.closes_at, now)} grace left`
  return null
}

/** Review grid legend (cell colours match StreakReviewSection). */
export const STREAK_LEGEND = [
  { label: 'Logged', className: 'bg-green-500' },
  { label: 'Restored', className: 'bg-sky-500' },
  { label: 'Missed', className: 'bg-red-500/80' },
  { label: 'Open (today)', className: 'border-2 border-amber-500 bg-amber-500/10' },
  { label: 'Not in streak', className: 'bg-muted/50' },
]

/** 30-day completion rate over closed days (open days are not counted yet). */
export function completionRate(days: StreakDay[], memberId: string): number | null {
  const closed = days.filter(d => d.member_id === memberId && d.status !== 'open')
  if (closed.length === 0) return null
  const done = closed.filter(d => d.status === 'completed' || d.status === 'restored').length
  return Math.round((done / closed.length) * 100)
}

/**
 * Milestone thresholds, mirroring public.streak_milestone_values() (migration
 * 077): 3, 7, 14, 30, 50, 100, 200, 365, then every 100 (400, 500, ...).
 */
export const STREAK_MILESTONE_STEPS = [3, 7, 14, 30, 50, 100, 200, 365] as const

/** Every threshold up to and including `max`, plus the first one above it. */
export function streakMilestoneLadder(max: number): number[] {
  const out: number[] = []
  for (const v of STREAK_MILESTONE_STEPS) {
    out.push(v)
    if (v > max) return out
  }
  for (let v = 400; ; v += 100) {
    out.push(v)
    if (v > max) return out
  }
}

/** The lowest threshold not yet earned: the one the member is working toward. */
export function nextStreakMilestone(earned: number[]): number {
  const have = new Set(earned)
  const top = Math.max(0, ...earned)
  return streakMilestoneLadder(top).find(v => !have.has(v)) ?? top + 100
}

export const STREAK_MILESTONE_HELP =
  'Milestones are earned at 3, 7, 14, 30, 50, 100, 200 and 365 days in a row, then every 100 days. ' +
  'Logging (or a restored day) adds one to the count; a missed day resets it to zero. ' +
  'Once earned, a milestone is kept even if the count later resets. Each one brings an in-app celebration and an email.'

/** The warm flame gradient (Tailwind classes) shared by every streak surface (feedback FB-002). */
export const STREAK_GRADIENT = 'bg-gradient-to-br from-amber-400 via-orange-500 to-rose-500'
