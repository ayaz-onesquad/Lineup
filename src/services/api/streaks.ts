import { supabase } from '@/services/supabase'
import type {
  CreateStreakInput,
  Streak,
  StreakCheckIn,
  StreakDay,
  StreakDayDetail,
  StreakReview,
  StreakTimelineEntry,
  StreakTimelineFilters,
  StreakEntry,
  StreakLogEntryResult,
  StreakMember,
  StreakMilestone,
  StreakMilestoneToCelebrate,
  StreakMemberWithProfile,
  StreakStatus,
  StreakWithSummary,
  UpdateStreakSettingsInput,
} from '@/types/database'

/**
 * Streaks API. Reads go through RLS (migration 076). Every write that changes
 * status, membership, days or counts goes through a SECURITY DEFINER RPC
 * (migration 077) that checks permissions itself; settings are updated in
 * place (column grants limit what can change).
 */

type ProfileLite = StreakMemberWithProfile['profile']
type DayLite = StreakWithSummary['today']['days'][number]

/** Raise PostgREST errors as plain Errors with the database's message. */
function fail(error: { message: string; hint?: string | null } | null): never {
  const err = new Error(error?.message || 'Something went wrong')
  if (error?.hint) (err as Error & { hint?: string }).hint = error.hint
  throw err
}

async function loadProfiles(userIds: string[]): Promise<Map<string, ProfileLite>> {
  if (userIds.length === 0) return new Map()
  const { data, error } = await supabase
    .from('user_profiles')
    .select('user_id, full_name, first_name, last_name, avatar_url, timezone')
    .in('user_id', userIds)
  if (error) fail(error)
  return new Map((data ?? []).map(p => [p.user_id as string, p as ProfileLite]))
}

/** Members, profiles and the current day of each member, for a set of streaks. */
async function summarise(streaks: Streak[]): Promise<StreakWithSummary[]> {
  if (streaks.length === 0) return []
  const ids = streaks.map(s => s.id)
  const nowIso = new Date().toISOString()

  const [membersRes, daysRes] = await Promise.all([
    supabase.from('streak_members').select('*').is('deleted_at', null).in('streak_id', ids).order('created_at', { ascending: true }),
    // Each member's current local day: opened, not yet due.
    supabase
      .from('streak_days')
      .select('id, streak_id, user_id, member_id, period_date, status, due_at, closes_at, timezone')
      .is('deleted_at', null)
      .in('streak_id', ids)
      .lte('opens_at', nowIso)
      .gt('due_at', nowIso),
  ])
  if (membersRes.error) fail(membersRes.error)
  if (daysRes.error) fail(daysRes.error)

  const members = (membersRes.data ?? []) as StreakMember[]
  const days = (daysRes.data ?? []) as (DayLite & { streak_id: string })[]
  const profiles = await loadProfiles([...new Set(members.map(m => m.user_id))])

  return streaks.map(streak => {
    const mine = members
      .filter(m => m.streak_id === streak.id)
      .map(m => ({ ...m, profile: profiles.get(m.user_id) ?? null }))
    const active = mine.filter(m => !m.removed_at)
    const activeIds = new Set(active.map(m => m.id))
    const t = Date.now()
    const todayDays = days.filter(
      d =>
        d.streak_id === streak.id &&
        activeIds.has(d.member_id) &&
        // The query already limits this; keep it exact if a row slips through.
        new Date(d.due_at).getTime() > t
    )

    return {
      ...streak,
      members: active,
      removed_members: mine.filter(m => !!m.removed_at),
      today: {
        logged: todayDays.filter(d => d.status === 'completed' || d.status === 'restored').length,
        total: active.length,
        days: todayDays,
      },
    }
  })
}

/** Most entries the report loads at once; narrow the dates to reach older ones. */
export const STREAK_TIMELINE_LIMIT = 1000

export const streaksApi = {
  /** Streaks the caller can see in this tenant (RLS: admins all, members theirs). */
  getAll: async (tenantId: string): Promise<StreakWithSummary[]> => {
    const { data, error } = await supabase
      .from('streaks')
      .select('*')
      .eq('tenant_id', tenantId)
      .is('deleted_at', null)
      .order('title', { ascending: true })
    if (error) fail(error)
    return summarise((data ?? []) as Streak[])
  },

  getById: async (id: string): Promise<StreakWithSummary | null> => {
    const { data, error } = await supabase.from('streaks').select('*').eq('id', id).is('deleted_at', null).maybeSingle()
    if (error) fail(error)
    if (!data) return null
    const [summary] = await summarise([data as Streak])
    return summary
  },

  /** Creates the streak, its members and today's day rows in one transaction. */
  create: async (input: CreateStreakInput): Promise<string> => {
    const { data, error } = await supabase.rpc('streak_create', input)
    if (error) fail(error)
    return data as string
  },

  updateSettings: async (id: string, input: UpdateStreakSettingsInput): Promise<Streak> => {
    const { data, error } = await supabase.from('streaks').update(input).eq('id', id).select('*').single()
    if (error) fail(error)
    return data as Streak
  },

  /** Pause, resume ('active') or archive. org_admin only (enforced by the RPC). */
  setStatus: async (id: string, status: StreakStatus): Promise<void> => {
    const { error } = await supabase.rpc('streak_set_status', {
      p_streak_id: id,
      p_status: status,
    })
    if (error) fail(error)
  },

  addMembers: async (streakId: string, userIds: string[]): Promise<number> => {
    const { data, error } = await supabase.rpc('streak_add_members', {
      p_streak_id: streakId,
      p_user_ids: userIds,
    })
    if (error) fail(error)
    return data as number
  },

  removeMember: async (memberId: string): Promise<void> => {
    const { error } = await supabase.rpc('streak_remove_member', {
      p_member_id: memberId,
    })
    if (error) fail(error)
  },

  /** A member's own reminder preferences (column grants limit this to two fields). */
  updateMemberPreferences: async (
    memberId: string,
    prefs: Partial<Pick<StreakMember, 'reminder_time_override' | 'reminders_enabled'>>
  ): Promise<StreakMember> => {
    const { data, error } = await supabase.from('streak_members').update(prefs).eq('id', memberId).select('*').single()
    if (error) fail(error)
    return data as StreakMember
  },

  /**
   * The caller's active streaks with their open days and entries: everything
   * the dashboard card and the log dialog need, in four queries.
   */
  getMyCheckIns: async (tenantId: string, userId: string): Promise<StreakCheckIn[]> => {
    const { data: memberRows, error: mErr } = await supabase
      .from('streak_members')
      .select('streak_id')
      .is('deleted_at', null)
      .eq('tenant_id', tenantId)
      .eq('user_id', userId)
      .is('removed_at', null)
    if (mErr) fail(mErr)
    const streakIds = [...new Set((memberRows ?? []).map(r => r.streak_id as string))]
    if (streakIds.length === 0) return []

    const { data: streakRows, error: sErr } = await supabase
      .from('streaks')
      .select('*')
      .is('deleted_at', null)
      .in('id', streakIds)
      .eq('status', 'active')
      .order('title', { ascending: true })
    if (sErr) fail(sErr)
    const streaks = await summarise((streakRows ?? []) as Streak[])

    const mine = streaks
      .map(streak => ({
        streak,
        member: streak.members.find(m => m.user_id === userId),
      }))
      .filter(
        (
          x
        ): x is {
          streak: StreakWithSummary
          member: StreakMemberWithProfile
        } => !!x.member
      )
    if (mine.length === 0) return []
    const memberIds = mine.map(x => x.member.id)
    const nowIso = new Date().toISOString()

    const [daysRes, milestonesRes] = await Promise.all([
      supabase
        .from('streak_days')
        .select('*')
        .is('deleted_at', null)
        .in('member_id', memberIds)
        .lte('opens_at', nowIso)
        .gt('closes_at', nowIso)
        .order('period_date', { ascending: true }),
      supabase
        .from('streak_milestones')
        .select('member_id, milestone_value')
        .is('deleted_at', null)
        .in('member_id', memberIds)
        .order('milestone_value', { ascending: true }),
    ])
    if (daysRes.error) fail(daysRes.error)
    if (milestonesRes.error) fail(milestonesRes.error)
    const days = (daysRes.data ?? []) as StreakDay[]

    let entries: StreakEntry[] = []
    if (days.length > 0) {
      const { data, error } = await supabase
        .from('streak_entries')
        .select('*')
        .is('deleted_at', null)
        .in(
          'streak_day_id',
          days.map(d => d.id)
        )
        .eq('user_id', userId)
        .order('created_at', { ascending: true })
      if (error) fail(error)
      entries = (data ?? []) as StreakEntry[]
    }
    const milestones = (milestonesRes.data ?? []) as Pick<StreakMilestone, 'member_id' | 'milestone_value'>[]

    return mine.map(({ streak, member }) => {
      const openDays = days.filter(d => d.member_id === member.id)
      const dayIds = new Set(openDays.map(d => d.id))
      return {
        streak,
        member,
        openDays,
        entries: entries.filter(e => dayIds.has(e.streak_day_id)),
        milestones: milestones.filter(m => m.member_id === member.id).map(m => m.milestone_value),
      }
    })
  },

  /**
   * Log a note. Without a day it files under the oldest open day (spec 3.7);
   * the database checks the window, membership and minimum length.
   */
  logEntry: async (streakId: string, content: string, dayId?: string | null): Promise<StreakLogEntryResult> => {
    const { data, error } = await supabase.rpc('streak_log_entry', {
      p_streak_id: streakId,
      p_content: content,
      p_day_id: dayId ?? null,
    })
    if (error) fail(error)
    return data as StreakLogEntryResult
  },

  /** Edit your own entry while its day is open. */
  updateEntry: async (entryId: string, content: string): Promise<void> => {
    const { error } = await supabase.rpc('streak_update_entry', {
      p_entry_id: entryId,
      p_content: content,
    })
    if (error) fail(error)
  },

  /** Delete your own entry while its day is open; the last one re-opens the day. */
  deleteEntry: async (entryId: string): Promise<void> => {
    const { error } = await supabase.rpc('streak_delete_entry', {
      p_entry_id: entryId,
    })
    if (error) fail(error)
  },

  /** The caller's own milestones that have not been celebrated yet. */
  getMilestonesToCelebrate: async (userId: string): Promise<StreakMilestoneToCelebrate[]> => {
    const { data, error } = await supabase
      .from('streak_milestones')
      .select('*, streaks(title)')
      .is('deleted_at', null)
      .eq('user_id', userId)
      .is('celebrated_at', null)
      .order('milestone_value', { ascending: true })
    if (error) fail(error)
    return (data ?? [])
      .filter(row => row.user_id === userId && !row.celebrated_at)
      .map(row => {
        const { streaks, ...rest } = row as StreakMilestone & {
          streaks: { title: string } | null
        }
        return { ...rest, streak_title: streaks?.title ?? 'your streak' }
      })
  },

  markMilestonesCelebrated: async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return
    const { error } = await supabase.rpc('streak_mark_milestones_celebrated', {
      p_ids: ids,
    })
    if (error) fail(error)
  },

  /** Review section: every member's days since `from`, milestones, and who I nudged today. */
  getReview: async (streakId: string, from: string, userId: string): Promise<StreakReview> => {
    const since = new Date(Date.now() - 36 * 3600 * 1000).toISOString()
    const [daysRes, msRes, nudgeRes, todayRes] = await Promise.all([
      supabase
        .from('streak_days')
        .select('*')
        .is('deleted_at', null)
        .eq('streak_id', streakId)
        .gte('period_date', from)
        .order('period_date', { ascending: true }),
      supabase
        .from('streak_milestones')
        .select('*')
        .is('deleted_at', null)
        .eq('streak_id', streakId)
        .order('milestone_value', { ascending: true }),
      supabase
        .from('streak_nudges')
        .select('to_user_id, period_date')
        .is('deleted_at', null)
        .eq('streak_id', streakId)
        .eq('from_user_id', userId)
        .gte('created_at', since),
      // Each member's current day, to match a nudge to "today" in their timezone.
      supabase
        .from('streak_days')
        .select('user_id, period_date')
        .is('deleted_at', null)
        .eq('streak_id', streakId)
        .lte('opens_at', new Date().toISOString())
        .gt('closes_at', new Date().toISOString()),
    ])
    if (daysRes.error) fail(daysRes.error)
    if (msRes.error) fail(msRes.error)
    if (nudgeRes.error) fail(nudgeRes.error)
    if (todayRes.error) fail(todayRes.error)

    const current = new Set((todayRes.data ?? []).map(d => `${d.user_id}|${d.period_date}`))
    return {
      days: (daysRes.data ?? []) as StreakDay[],
      milestones: (msRes.data ?? []) as StreakMilestone[],
      nudgedUserIds: (nudgeRes.data ?? [])
        .filter(n => current.has(`${n.to_user_id}|${n.period_date}`))
        .map(n => n.to_user_id as string),
      from,
    }
  },

  /**
   * Entries timeline, newest first. RLS decides whose content the caller can
   * read ('admins' visibility: members see only their own).
   */
  getTimeline: async (streakId: string, filters: StreakTimelineFilters): Promise<StreakTimelineEntry[]> => {
    let query = supabase
      .from('streak_entries')
      .select('*, streak_days!inner(period_date, member_id)')
      .eq('streak_id', streakId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(STREAK_TIMELINE_LIMIT)
    if (filters.userId) query = query.eq('user_id', filters.userId)
    if (filters.from) query = query.gte('streak_days.period_date', filters.from)
    if (filters.to) query = query.lte('streak_days.period_date', filters.to)
    const { data, error } = await query
    if (error) fail(error)
    return (data ?? []).map(row => {
      const { streak_days, ...entry } = row as StreakEntry & {
        streak_days: { period_date: string; member_id: string }
      }
      return { ...entry, period_date: streak_days.period_date, member_id: streak_days.member_id }
    })
  },

  /** One member-day with its entries, for the Quick-View panel. */
  getDayDetail: async (dayId: string): Promise<StreakDayDetail | null> => {
    const { data: day, error } = await supabase.from('streak_days').select('*').eq('id', dayId).is('deleted_at', null).maybeSingle()
    if (error) fail(error)
    if (!day) return null
    const d = day as StreakDay
    const [streakRes, entriesRes] = await Promise.all([
      supabase.from('streaks').select('id, title, visibility, tenant_id, status').eq('id', d.streak_id).is('deleted_at', null).single(),
      supabase.from('streak_entries').select('*').eq('streak_day_id', d.id).is('deleted_at', null).order('created_at', { ascending: true }),
    ])
    if (streakRes.error) fail(streakRes.error)
    if (entriesRes.error) fail(entriesRes.error)
    const profiles = await loadProfiles([d.user_id, ...(d.restored_by ? [d.restored_by] : [])])
    return {
      day: d,
      streak: streakRes.data as StreakDayDetail['streak'],
      profile: profiles.get(d.user_id) ?? null,
      entries: (entriesRes.data ?? []) as StreakEntry[],
      restored_by_name: d.restored_by ? (profiles.get(d.restored_by)?.full_name ?? null) : null,
    }
  },

  /** Admin: mark a missed day restored, with a reason; counts are recalculated. */
  restoreDay: async (dayId: string, reason: string): Promise<void> => {
    const { error } = await supabase.rpc('streak_restore_day', {
      p_day_id: dayId,
      p_reason: reason,
    })
    if (error) fail(error)
  },

  /** Nudge a teammate who has not logged yet (one per sender, recipient and day). */
  sendNudge: async (streakId: string, toUserId: string): Promise<void> => {
    const { error } = await supabase.rpc('streak_send_nudge', {
      p_streak_id: streakId,
      p_to_user_id: toUserId,
    })
    if (error) fail(error)
  },

  /** Email the signed-in manager a sample reminder for this streak (one per minute). */
  sendTestReminder: async (streakId: string): Promise<{ id: string; email: string }> => {
    const { data, error } = await supabase.rpc('streak_send_test_reminder', { p_streak_id: streakId })
    if (error) fail(error)
    return data as { id: string; email: string }
  },

  /** Recent days for the review grid (Phase 5) and Quick-View. */
  getDays: async (streakId: string, fromDate: string): Promise<StreakDay[]> => {
    const { data, error } = await supabase
      .from('streak_days')
      .select('*')
      .is('deleted_at', null)
      .eq('streak_id', streakId)
      .gte('period_date', fromDate)
      .order('period_date', { ascending: true })
    if (error) fail(error)
    return (data ?? []) as StreakDay[]
  },
}

export type { ProfileLite as StreakProfile }
