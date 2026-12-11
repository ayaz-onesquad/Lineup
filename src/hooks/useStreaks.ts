import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { streaksApi } from '@/services/api/streaks'
import { useAuthStore, useTenantStore } from '@/stores'
import { useUserRole } from '@/hooks/useUserRole'
import { toast } from '@/hooks/use-toast'
import { formatPeriodDate, dayCount } from '@/lib/streaks'
import type {
  CreateStreakInput,
  StreakCheckIn,
  StreakEntry,
  StreakLogEntryResult,
  StreakMilestoneToCelebrate,
  StreakReview,
  StreakTimelineFilters,
  StreakMember,
  StreakStatus,
  StreakWithSummary,
  UpdateStreakSettingsInput,
} from '@/types/database'

/** Query keys: ['streaks', 'list', { tenantId }] and ['streaks', 'detail', id]. */
export const streakKeys = {
  all: ['streaks'] as const,
  lists: () => [...streakKeys.all, 'list'] as const,
  list: (tenantId: string | undefined) => [...streakKeys.lists(), { tenantId }] as const,
  details: () => [...streakKeys.all, 'detail'] as const,
  detail: (id: string | undefined) => [...streakKeys.details(), id] as const,
  /** The caller's active streaks with open days and entries (dashboard card, log dialog). */
  checkIns: (tenantId: string | undefined, userId: string | undefined) =>
    [...streakKeys.all, 'check-ins', { tenantId, userId }] as const,
  review: (streakId: string | undefined) => [...streakKeys.all, 'review', streakId] as const,
  timeline: (streakId: string | undefined, filters: StreakTimelineFilters) =>
    [...streakKeys.all, 'timeline', streakId, filters] as const,
  day: (dayId: string | undefined) => [...streakKeys.all, 'day', dayId] as const,
  milestonesToCelebrate: (userId: string | undefined) =>
    [...streakKeys.all, 'milestones', 'uncelebrated', { userId }] as const,
}

/** The current time, re-rendering every `intervalMs` (time-left labels). */
export function useNow(intervalMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), intervalMs)
    return () => window.clearInterval(id)
  }, [intervalMs])
  return now
}

/**
 * Who may do what (spec 3.5). The UI hides what a role cannot do; RLS and the
 * RPCs in migrations 076/077 are the security layer.
 */
export function useStreakPermissions() {
  const { role, isLoading } = useUserRole()
  const userId = useAuthStore(s => s.user?.id)
  const isAdmin = role === 'org_admin' || role === 'sys_admin'
  const isInternal = isAdmin || role === 'org_user'

  return {
    isLoading,
    isInternal,
    isAdmin,
    canCreate: isInternal,
    /** org_admin any streak; org_user only streaks they created */
    canEditSettings: (streak: Pick<StreakWithSummary, 'created_by'> | null | undefined) =>
      !!streak && (isAdmin || (isInternal && streak.created_by === userId)),
    canManageMembers: isAdmin,
    canChangeStatus: isAdmin,
  }
}

export function useStreaks() {
  const tenantId = useTenantStore(s => s.currentTenant?.id)
  return useQuery({
    queryKey: streakKeys.list(tenantId),
    queryFn: () => streaksApi.getAll(tenantId!),
    enabled: !!tenantId,
    // Today's completion changes through the day.
    staleTime: 60 * 1000,
  })
}

export function useStreak(id: string | undefined) {
  return useQuery({
    queryKey: streakKeys.detail(id),
    queryFn: () => streaksApi.getById(id!),
    enabled: !!id,
    staleTime: 60 * 1000,
  })
}

/** The caller's active streaks for check-in. Internal users only. */
export function useMyStreakCheckIns(enabled = true) {
  const tenantId = useTenantStore(s => s.currentTenant?.id)
  const userId = useAuthStore(s => s.user?.id)
  return useQuery({
    queryKey: streakKeys.checkIns(tenantId, userId),
    queryFn: () => streaksApi.getMyCheckIns(tenantId!, userId!),
    enabled: enabled && !!tenantId && !!userId,
    staleTime: 60 * 1000,
    // Days roll over and teammates log during the day.
    refetchInterval: 5 * 60 * 1000,
  })
}

/** The caller's milestones not shown yet (celebrated once, next time they open the app). */
export function useMilestonesToCelebrate(enabled = true) {
  const userId = useAuthStore(s => s.user?.id)
  return useQuery({
    queryKey: streakKeys.milestonesToCelebrate(userId),
    queryFn: () => streaksApi.getMilestonesToCelebrate(userId!),
    enabled: enabled && !!userId,
    staleTime: 5 * 60 * 1000,
  })
}

/** YYYY-MM-DD for `daysAgo` days before today (browser calendar). */
export function isoDateDaysAgo(daysAgo: number, now: Date = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Review section data: the last 30 days for every member, milestones, my nudges. */
export function useStreakReview(streakId: string | undefined) {
  const userId = useAuthStore(s => s.user?.id)
  // One extra day so members ahead of the browser's timezone still get 30 columns.
  const from = isoDateDaysAgo(30)
  return useQuery({
    queryKey: streakKeys.review(streakId),
    queryFn: () => streaksApi.getReview(streakId!, from, userId!),
    enabled: !!streakId && !!userId,
    staleTime: 60 * 1000,
  })
}

export function useStreakTimeline(streakId: string | undefined, filters: StreakTimelineFilters) {
  return useQuery({
    queryKey: streakKeys.timeline(streakId, filters),
    queryFn: () => streaksApi.getTimeline(streakId!, filters),
    enabled: !!streakId,
    staleTime: 60 * 1000,
  })
}

export function useStreakDay(dayId: string | undefined) {
  return useQuery({
    queryKey: streakKeys.day(dayId),
    queryFn: () => streaksApi.getDayDetail(dayId!),
    enabled: !!dayId,
  })
}

type Snapshot = [readonly unknown[], unknown][]

export function useStreakMutations() {
  const queryClient = useQueryClient()
  const tenantId = useTenantStore(s => s.currentTenant?.id)
  const userId = useAuthStore(s => s.user?.id)

  /** Apply a change to a streak everywhere it is cached; returns a rollback snapshot. */
  const patchCachedStreak = async (
    id: string,
    patch: (s: StreakWithSummary) => StreakWithSummary
  ): Promise<Snapshot> => {
    await queryClient.cancelQueries({ queryKey: streakKeys.all })
    const snapshot = queryClient.getQueriesData({ queryKey: streakKeys.all }) as Snapshot
    queryClient.setQueriesData<StreakWithSummary[]>({ queryKey: streakKeys.lists() }, old =>
      old?.map(s => (s.id === id ? patch(s) : s))
    )
    queryClient.setQueriesData<StreakWithSummary | null>({ queryKey: streakKeys.details() }, old =>
      old && old.id === id ? patch(old) : old
    )
    return snapshot
  }

  const rollback = (snapshot: Snapshot | undefined) => {
    snapshot?.forEach(([key, data]) => queryClient.setQueryData(key, data))
  }

  const invalidate = () => queryClient.invalidateQueries({ queryKey: streakKeys.all })

  const showError = (title: string) => (error: Error) => {
    console.error(`[useStreaks] ${title}:`, error)
    toast({ title, description: error.message, variant: 'destructive' })
  }

  const createStreak = useMutation({
    mutationFn: (input: Omit<CreateStreakInput, 'p_tenant_id'>) =>
      streaksApi.create({ ...input, p_tenant_id: tenantId! }),
    // Optimistic row so the overview shows the new streak instantly.
    onMutate: async input => {
      await queryClient.cancelQueries({ queryKey: streakKeys.list(tenantId) })
      const previous = queryClient.getQueryData<StreakWithSummary[]>(streakKeys.list(tenantId))
      const now = new Date().toISOString()
      const optimistic: StreakWithSummary = {
        id: `optimistic-${now}`,
        display_id: 0,
        tenant_id: tenantId!,
        title: input.p_title,
        description: input.p_description ?? null,
        frequency: 'daily',
        grace_minutes: input.p_grace_minutes ?? 360,
        default_reminder_time: input.p_default_reminder_time ?? '20:00',
        last_call_enabled: input.p_last_call_enabled ?? true,
        min_entry_chars: input.p_min_entry_chars ?? 0,
        visibility: input.p_visibility ?? 'members',
        team_threshold_pct: input.p_team_threshold_pct ?? 100,
        start_date: input.p_start_date ?? now.slice(0, 10),
        status: 'active',
        paused_at: null,
        resumed_at: null,
        archived_at: null,
        team_current_count: 0,
        team_best_count: 0,
        team_last_qualified_date: null,
        created_at: now,
        created_by: userId ?? null,
        updated_at: now,
        updated_by: userId ?? null,
        deleted_at: null,
        members: [],
        removed_members: [],
        today: { logged: 0, total: input.p_member_user_ids?.length ?? 1, days: [] },
      }
      queryClient.setQueryData<StreakWithSummary[]>(streakKeys.list(tenantId), old => [
        ...(old ?? []),
        optimistic,
      ])
      return { previous }
    },
    onError: (error: Error, _input, context) => {
      queryClient.setQueryData(streakKeys.list(tenantId), context?.previous)
      showError('Could not create streak')(error)
    },
    onSuccess: () => {
      toast({ title: 'Streak created', description: 'Today’s check-in is open for every member.' })
    },
    onSettled: invalidate,
  })

  const updateSettings = useMutation({
    mutationFn: ({ id, ...input }: { id: string } & UpdateStreakSettingsInput) =>
      streaksApi.updateSettings(id, input),
    onMutate: ({ id, ...input }) => patchCachedStreak(id, s => ({ ...s, ...input })),
    onError: (error: Error, _vars, snapshot) => {
      rollback(snapshot)
      showError('Could not save streak settings')(error)
    },
    onSuccess: () => toast({ title: 'Streak updated', description: 'Your changes have been saved.' }),
    onSettled: invalidate,
  })

  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: StreakStatus }) =>
      streaksApi.setStatus(id, status),
    onMutate: ({ id, status }) => patchCachedStreak(id, s => ({ ...s, status })),
    onError: (error: Error, _vars, snapshot) => {
      rollback(snapshot)
      showError('Could not change the streak status')(error)
    },
    onSuccess: (_data, { status }) =>
      toast({
        title:
          status === 'paused' ? 'Streak paused' : status === 'archived' ? 'Streak archived' : 'Streak resumed',
        description:
          status === 'paused'
            ? 'No new days are created and counts are frozen until you resume.'
            : status === 'archived'
              ? 'It is hidden from dashboards. Its history is kept.'
              : 'Today’s check-in is open again. Paused days never count as missed.',
      }),
    onSettled: invalidate,
  })

  const addMembers = useMutation({
    mutationFn: ({ streakId, userIds }: { streakId: string; userIds: string[] }) =>
      streaksApi.addMembers(streakId, userIds),
    onError: showError('Could not add members'),
    onSuccess: count =>
      toast({ title: count === 1 ? 'Member added' : 'Members added', description: 'They start today.' }),
    onSettled: invalidate,
  })

  const removeMember = useMutation({
    mutationFn: ({ memberId }: { streakId: string; memberId: string }) =>
      streaksApi.removeMember(memberId),
    onMutate: ({ streakId, memberId }) =>
      patchCachedStreak(streakId, s => ({
        ...s,
        members: s.members.filter(m => m.id !== memberId),
        removed_members: [
          ...s.removed_members,
          ...s.members.filter(m => m.id === memberId).map(m => ({ ...m, removed_at: new Date().toISOString() })),
        ],
      })),
    onError: (error: Error, _vars, snapshot) => {
      rollback(snapshot)
      showError('Could not remove member')(error)
    },
    onSuccess: () => toast({ title: 'Member removed', description: 'Their history stays visible.' }),
    onSettled: invalidate,
  })

  const updateMyPreferences = useMutation({
    mutationFn: ({
      memberId,
      reminder_time_override,
      reminders_enabled,
    }: { streakId: string; memberId: string } & Partial<
      Pick<StreakMember, 'reminder_time_override' | 'reminders_enabled'>
    >) =>
      streaksApi.updateMemberPreferences(memberId, {
        ...(reminder_time_override !== undefined && { reminder_time_override }),
        ...(reminders_enabled !== undefined && { reminders_enabled }),
      }),
    onMutate: ({ streakId, memberId, ...prefs }) =>
      patchCachedStreak(streakId, s => ({
        ...s,
        members: s.members.map(m => (m.id === memberId ? { ...m, ...prefs } : m)),
      })),
    onError: (error: Error, _vars, snapshot) => {
      rollback(snapshot)
      showError('Could not save your reminder settings')(error)
    },
    onSuccess: () => toast({ title: 'Reminder settings saved' }),
    onSettled: invalidate,
  })

  return { createStreak, updateSettings, setStatus, addMembers, removeMember, updateMyPreferences }
}

/**
 * Log, edit and delete check-in entries. Every change is applied to the cache
 * first (the dashboard card and log dialog update instantly) and rolled back
 * if the database refuses it; the database enforces the rules (window, owner,
 * minimum length).
 */
export function useStreakEntryMutations() {
  const queryClient = useQueryClient()
  const tenantId = useTenantStore(s => s.currentTenant?.id)
  const userId = useAuthStore(s => s.user?.id)
  const checkInsKey = streakKeys.checkIns(tenantId, userId)

  const snapshotAll = async (): Promise<Snapshot> => {
    await queryClient.cancelQueries({ queryKey: streakKeys.all })
    return queryClient.getQueriesData({ queryKey: streakKeys.all }) as Snapshot
  }
  const rollback = (snapshot: Snapshot | undefined) => {
    snapshot?.forEach(([key, data]) => queryClient.setQueryData(key, data))
  }
  const invalidate = () => queryClient.invalidateQueries({ queryKey: streakKeys.all })

  /** Patch one check-in, keeping the streak's "x of y today" in step with my day. */
  const patchCheckIn = (streakId: string, fn: (c: StreakCheckIn) => StreakCheckIn) => {
    queryClient.setQueryData<StreakCheckIn[]>(checkInsKey, old =>
      old?.map(c => {
        if (c.streak.id !== streakId) return c
        const next = fn(c)
        const todayDays = next.streak.today.days.map(d => {
          const mine = next.openDays.find(o => o.id === d.id)
          return mine ? { ...d, status: mine.status } : d
        })
        return {
          ...next,
          streak: {
            ...next.streak,
            today: {
              ...next.streak.today,
              days: todayDays,
              logged: todayDays.filter(d => d.status === 'completed' || d.status === 'restored').length,
            },
          },
        }
      })
    )
  }

  const showError = (title: string) => (error: Error) => {
    console.error(`[useStreaks] ${title}:`, error)
    toast({ title, description: error.message, variant: 'destructive' })
  }

  const logEntry = useMutation({
    mutationFn: ({ streakId, content, dayId }: { streakId: string; content: string; dayId?: string | null }) =>
      streaksApi.logEntry(streakId, content, dayId),
    onMutate: async ({ streakId, content, dayId }) => {
      const snapshot = await snapshotAll()
      const now = new Date().toISOString()
      patchCheckIn(streakId, c => {
        const target = dayId ?? c.openDays.find(d => d.status === 'open')?.id ?? c.openDays[c.openDays.length - 1]?.id
        if (!target) return c
        const optimistic: StreakEntry = {
          id: `optimistic-${now}`,
          display_id: 0,
          tenant_id: c.streak.tenant_id,
          streak_day_id: target,
          streak_id: streakId,
          user_id: userId!,
          content,
          plain_text_length: 0,
          source: 'app',
          email_message_id: null,
          edited_at: null,
          created_at: now,
          created_by: userId ?? null,
          updated_at: now,
          deleted_at: null,
        }
        return {
          ...c,
          openDays: c.openDays.map(d => (d.id === target && d.status === 'open' ? { ...d, status: 'completed' } : d)),
          entries: [...c.entries, optimistic],
        }
      })
      return snapshot
    },
    onError: (error: Error, _vars, snapshot) => {
      rollback(snapshot)
      showError('Could not log your note')(error)
    },
    onSuccess: (result: StreakLogEntryResult, { streakId }) => {
      patchCheckIn(streakId, c => ({
        ...c,
        member: { ...c.member, current_count: result.current_count, best_count: result.best_count },
      }))
      // The log dialog celebrates these itself; keep the global celebration
      // from showing them a second time.
      const shown = new Set(result.uncelebrated_milestones.map(m => m.id))
      queryClient.setQueryData<StreakMilestoneToCelebrate[]>(streakKeys.milestonesToCelebrate(userId), old =>
        old?.filter(m => !shown.has(m.id))
      )
      toast({
        title: `Logged for ${formatPeriodDate(result.period_date)}`,
        description: `Your streak: ${dayCount(result.current_count)}.`,
      })
    },
    onSettled: (_data, _error, { streakId }) => {
      queryClient.invalidateQueries({ queryKey: [...streakKeys.all, 'check-ins'] })
      queryClient.invalidateQueries({ queryKey: streakKeys.lists() })
      queryClient.invalidateQueries({ queryKey: streakKeys.detail(streakId) })
    },
  })

  const updateEntry = useMutation({
    mutationFn: ({ entryId, content }: { streakId: string; entryId: string; content: string }) =>
      streaksApi.updateEntry(entryId, content),
    onMutate: async ({ streakId, entryId, content }) => {
      const snapshot = await snapshotAll()
      patchCheckIn(streakId, c => ({
        ...c,
        entries: c.entries.map(e => (e.id === entryId ? { ...e, content, edited_at: new Date().toISOString() } : e)),
      }))
      return snapshot
    },
    onError: (error: Error, _vars, snapshot) => {
      rollback(snapshot)
      showError('Could not save your edit')(error)
    },
    onSuccess: () => toast({ title: 'Entry updated' }),
    onSettled: invalidate,
  })

  const deleteEntry = useMutation({
    mutationFn: ({ entryId }: { streakId: string; entryId: string }) => streaksApi.deleteEntry(entryId),
    onMutate: async ({ streakId, entryId }) => {
      const snapshot = await snapshotAll()
      patchCheckIn(streakId, c => {
        const entry = c.entries.find(e => e.id === entryId)
        const entries = c.entries.filter(e => e.id !== entryId)
        const emptied = !!entry && !entries.some(e => e.streak_day_id === entry.streak_day_id)
        return {
          ...c,
          entries,
          openDays: c.openDays.map(d =>
            emptied && d.id === entry!.streak_day_id && d.status === 'completed' ? { ...d, status: 'open' } : d
          ),
        }
      })
      return snapshot
    },
    onError: (error: Error, _vars, snapshot) => {
      rollback(snapshot)
      showError('Could not delete the entry')(error)
    },
    onSuccess: () => toast({ title: 'Entry deleted' }),
    onSettled: invalidate,
  })

  const markCelebrated = useMutation({
    mutationFn: (ids: string[]) => streaksApi.markMilestonesCelebrated(ids),
    onMutate: ids => {
      const done = new Set(ids)
      queryClient.setQueryData<StreakMilestoneToCelebrate[]>(streakKeys.milestonesToCelebrate(userId), old =>
        old?.filter(m => !done.has(m.id))
      )
    },
    onError: (error: Error) => console.error('[useStreaks] Could not mark milestones celebrated:', error),
  })

  return { logEntry, updateEntry, deleteEntry, markCelebrated }
}

/** Nudges (spec 3.11) and admin restore (spec 3.12). */
export function useStreakSocialMutations() {
  const queryClient = useQueryClient()
  const invalidate = () => queryClient.invalidateQueries({ queryKey: streakKeys.all })

  const sendNudge = useMutation({
    mutationFn: ({ streakId, toUserId }: { streakId: string; toUserId: string; name?: string }) =>
      streaksApi.sendNudge(streakId, toUserId),
    // Show "Nudged" at once; one nudge per person per day.
    onMutate: async ({ streakId, toUserId }) => {
      await queryClient.cancelQueries({ queryKey: streakKeys.review(streakId) })
      const previous = queryClient.getQueryData(streakKeys.review(streakId))
      queryClient.setQueryData<StreakReview>(streakKeys.review(streakId), old =>
        old ? { ...old, nudgedUserIds: [...old.nudgedUserIds, toUserId] } : old
      )
      return { previous }
    },
    onError: (error: Error, { streakId }, context) => {
      queryClient.setQueryData(streakKeys.review(streakId), context?.previous)
      toast({ title: 'Could not send the nudge', description: error.message, variant: 'destructive' })
    },
    onSuccess: (_d, { name }) =>
      toast({ title: 'Nudge sent', description: `${name || 'They'} will see it in their notifications.` }),
    onSettled: (_d, _e, { streakId }) => queryClient.invalidateQueries({ queryKey: streakKeys.review(streakId) }),
  })

  const restoreDay = useMutation({
    mutationFn: ({ dayId, reason }: { dayId: string; reason: string }) => streaksApi.restoreDay(dayId, reason),
    onError: (error: Error) =>
      toast({ title: 'Could not restore the day', description: error.message, variant: 'destructive' }),
    onSuccess: () =>
      toast({ title: 'Day restored', description: 'It now counts toward the streak. Counts were recalculated.' }),
    onSettled: invalidate,
  })

  // Phase 6: an admin emails themselves a sample reminder.
  const sendTestReminder = useMutation({
    mutationFn: (streakId: string) => streaksApi.sendTestReminder(streakId),
    onError: (error: Error) =>
      toast({ title: 'Could not send the test reminder', description: error.message, variant: 'destructive' }),
    onSuccess: ({ email }) =>
      toast({ title: 'Test reminder sent', description: `On its way to ${email}. It should arrive within a minute.` }),
  })

  return { sendNudge, restoreDay, sendTestReminder }
}
