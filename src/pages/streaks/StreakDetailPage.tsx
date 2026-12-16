import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import {
  Archive,
  ArrowLeft,
  BellRing,
  Check,
  Edit,
  Hand,
  Flame,
  Loader2,
  Mail,
  MoreVertical,
  Pause,
  Play,
  Save,
  Trophy,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react'
import {
  useStreak,
  useStreakMutations,
  useStreakPermissions,
  useStreakReview,
  useStreakSocialMutations,
} from '@/hooks/useStreaks'
import { StreakReviewSection } from '@/components/streaks/StreakReviewSection'
import { useTenantUsers } from '@/hooks/useTenant'
import { StreakLogDialog } from '@/components/streaks/StreakLogDialog'
import { StreakHeroNumber, TeamProgress } from '@/components/streaks/StreakFlame'
import { StreakMemberSheet } from '@/components/streaks/StreakMemberSheet'
import { useAuthStore } from '@/stores'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { DataGrid, type DataGridColumn } from '@/components/ui/data-grid'
import { MultiSearchableSelect, SearchableSelect } from '@/components/ui/searchable-select'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Breadcrumbs } from '@/components/shared/Breadcrumbs'
import { ViewEditField } from '@/components/shared/ViewEditField'
import { RichTextEditor } from '@/components/shared/RichTextEditor'
import { TruncatedCell } from '@/components/shared/TruncatedCell'
import { AuditTrail } from '@/components/shared/AuditTrail'
import { ArchiveStreakDialog } from './StreaksPage'
import { cn, formatDate } from '@/lib/utils'
import { isRichTextEmpty, sanitizeRichText } from '@/lib/sanitize'
import {
  STREAK_DAY_STATE_LABELS,
  STREAK_DAY_STATE_STYLES,
  STREAK_GRACE_OPTIONS,
  STREAK_REMINDER_TIME_OPTIONS,
  STREAK_STATUS_STYLES,
  STREAK_THRESHOLD_OPTIONS,
  STREAK_VISIBILITY_OPTIONS,
  deriveDayState,
  effectiveReminderTime,
  formatGrace,
  formatReminderTime,
  dayCount,
  streakCode,
  streakStatusLabel,
  streakVisibilityLabel,
  toHHMM,
  completionRate,
  nextStreakMilestone,
  STREAK_MILESTONE_HELP,
  STREAK_GRADIENT,
} from '@/lib/streaks'
import type { StreakMemberWithProfile, StreakReview, StreakVisibility, StreakWithSummary } from '@/types/database'

const settingsSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(255),
  description: z.string().optional(),
  default_reminder_time: z.string().min(1),
  grace_minutes: z.string().min(1),
  last_call_enabled: z.boolean(),
  min_entry_chars: z
    .string()
    .regex(/^\d+$/, 'Enter a whole number')
    .refine(v => Number(v) <= 5000, 'At most 5000'),
  visibility: z.enum(['members', 'admins']),
  team_threshold_pct: z.string().min(1),
})

type SettingsValues = z.infer<typeof settingsSchema>

const toFormValues = (s: StreakWithSummary): SettingsValues => ({
  title: s.title,
  description: s.description ?? '',
  default_reminder_time: toHHMM(s.default_reminder_time),
  grace_minutes: String(s.grace_minutes),
  last_call_enabled: s.last_call_enabled,
  min_entry_chars: String(s.min_entry_chars),
  visibility: s.visibility,
  team_threshold_pct: String(s.team_threshold_pct),
})

export function StreakDetailPage() {
  const { streakId } = useParams<{ streakId: string }>()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const userId = useAuthStore(s => s.user?.id)

  const { data: streak, isLoading } = useStreak(streakId)
  const { data: review, isLoading: reviewLoading } = useStreakReview(streakId)
  const { updateSettings, setStatus } = useStreakMutations()
  const perms = useStreakPermissions()
  const canEdit = perms.canEditSettings(streak)
  const { sendTestReminder } = useStreakSocialMutations()

  const [isEditing, setIsEditing] = useState(searchParams.get('edit') === 'true')
  const [archiveOpen, setArchiveOpen] = useState(false)
  // ?log=1[&day=<id>] opens the check-in (deep link from reminder emails).
  const [logOpen, setLogOpen] = useState(searchParams.get('log') === '1')
  const logDayId = searchParams.get('day')
  const closeLog = () => {
    setLogOpen(false)
    if (searchParams.has('log') || searchParams.has('day')) {
      const next = new URLSearchParams(searchParams)
      next.delete('log')
      next.delete('day')
      setSearchParams(next, { replace: true })
    }
  }

  const form = useForm<SettingsValues>({
    resolver: zodResolver(settingsSchema),
    defaultValues: {
      title: '',
      description: '',
      default_reminder_time: '20:00',
      grace_minutes: '360',
      last_call_enabled: true,
      min_entry_chars: '0',
      visibility: 'members',
      team_threshold_pct: '100',
    },
  })

  // Hydrate from fresh data unless mid-edit (never clobber an edit in progress).
  useEffect(() => {
    if (streak && !isEditing) form.reset(toFormValues(streak))
  }, [streak, isEditing, form])

  const setEditParam = (on: boolean) => {
    const next = new URLSearchParams(searchParams)
    if (on) next.set('edit', 'true')
    else next.delete('edit')
    setSearchParams(next, { replace: true })
  }

  const startEditing = () => {
    setIsEditing(true)
    setEditParam(true)
    // Settings sit below the review section; bring them into view.
    requestAnimationFrame(() =>
      document.getElementById('streak-settings')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    )
  }

  const cancelEditing = () => {
    setIsEditing(false)
    setEditParam(false)
    if (streak) form.reset(toFormValues(streak))
  }

  const onSave = async (values: SettingsValues) => {
    if (!streak) return
    await updateSettings.mutateAsync({
      id: streak.id,
      title: values.title.trim(),
      description:
        values.description && !isRichTextEmpty(values.description)
          ? sanitizeRichText(values.description)
          : null,
      default_reminder_time: values.default_reminder_time,
      grace_minutes: Number(values.grace_minutes),
      last_call_enabled: values.last_call_enabled,
      min_entry_chars: Number(values.min_entry_chars),
      visibility: values.visibility as StreakVisibility,
      team_threshold_pct: Number(values.team_threshold_pct),
    })
    setIsEditing(false)
    setEditParam(false)
  }

  const myMembership = streak?.members.find(m => m.user_id === userId)

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-5 w-72" />
        <Skeleton className="h-10 w-full max-w-96" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }

  if (!streak) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Streak not found</AlertTitle>
        <AlertDescription className="space-y-3">
          <p>This streak does not exist, was removed, or you are not a member of it.</p>
          <Button variant="outline" size="sm" onClick={() => navigate('/streaks')}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to Streaks
          </Button>
        </AlertDescription>
      </Alert>
    )
  }

  const saving = updateSettings.isPending

  return (
    <div className="space-y-6">
      <Breadcrumbs
        items={[
          { label: 'Streaks', href: '/streaks' },
          { label: streak.title, displayId: streak.display_id ?? undefined },
        ]}
      />

      {/* Header: Edit top-right per the one-page view/edit pattern */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <Flame className="mt-1 h-7 w-7 shrink-0 text-orange-500" />
          <div className="min-w-0">
            <h1 className="break-words text-2xl font-bold tracking-tight">{streak.title}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="font-mono text-xs">
                {streakCode(streak.display_id)}
              </Badge>
              <Badge variant="outline" className={cn('text-xs', STREAK_STATUS_STYLES[streak.status])}>
                {streakStatusLabel(streak.status)}
              </Badge>
              <Badge variant="secondary">Daily</Badge>
              <Badge variant="outline" className="text-xs">
                Entries: {streakVisibilityLabel(streak.visibility)}
              </Badge>
            </div>
          </div>
        </div>

        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto md:shrink-0">
          {!isEditing ? (
            <>
              {myMembership && streak.status === 'active' && (
                <Button
                  onClick={() => setLogOpen(true)}
                  className={cn('flex-1 border-0 font-bold text-white hover:opacity-90 sm:flex-none', STREAK_GRADIENT)}
                >
                  <Flame className="mr-2 h-4 w-4 fill-white/80" />
                  Log today
                </Button>
              )}
              {canEdit && (
                <Button
                  onClick={startEditing}
                  variant={myMembership && streak.status === 'active' ? 'outline' : 'default'}
                  className="flex-1 sm:flex-none"
                >
                  <Edit className="mr-2 h-4 w-4" />
                  Edit
                </Button>
              )}
              {perms.canChangeStatus && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="icon" aria-label="Admin actions">
                      <MoreVertical className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="z-50">
                    {streak.status === 'active' ? (
                      <DropdownMenuItem onClick={() => setStatus.mutate({ id: streak.id, status: 'paused' })}>
                        <Pause className="mr-2 h-4 w-4" />
                        Pause streak
                      </DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem onClick={() => setStatus.mutate({ id: streak.id, status: 'active' })}>
                        <Play className="mr-2 h-4 w-4" />
                        Resume streak
                      </DropdownMenuItem>
                    )}
                    {streak.status !== 'archived' && (
                      <DropdownMenuItem onClick={() => setArchiveOpen(true)}>
                        <Archive className="mr-2 h-4 w-4" />
                        Archive streak
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </>
          ) : (
            <>
              <Button variant="outline" onClick={cancelEditing} disabled={saving} className="flex-1 sm:flex-none">
                <X className="mr-2 h-4 w-4" />
                Cancel
              </Button>
              <Button onClick={form.handleSubmit(onSave)} disabled={saving} className="flex-1 sm:flex-none">
                {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                Save
              </Button>
            </>
          )}
        </div>
      </div>

      {streak.status === 'paused' && (
        <Alert>
          <Pause className="h-4 w-4" />
          <AlertTitle>Paused</AlertTitle>
          <AlertDescription>
            No new days are created and counts are frozen. Paused days never count as missed.
          </AlertDescription>
        </Alert>
      )}
      {streak.status === 'archived' && (
        <Alert>
          <Archive className="h-4 w-4" />
          <AlertTitle>Archived</AlertTitle>
          <AlertDescription>This streak is hidden from dashboards. Its history is kept.</AlertDescription>
        </Alert>
      )}

      {/* Headline numbers: the streak hero (feedback FB-002) */}
      <Card className="overflow-hidden border-0">
        <div className={cn('p-5 text-white md:p-6', STREAK_GRADIENT)}>
          <div className="flex flex-col gap-5">
            <div className="min-w-0">
              <p className="mb-3 text-xs font-bold uppercase tracking-[0.15em] text-orange-50">
                {myMembership ? 'Your streak' : 'Team streak'}
              </p>
              <StreakHeroNumber
                value={myMembership ? myMembership.current_count : streak.team_current_count}
                label={myMembership ? 'day streak' : 'team days in a row'}
                onDark
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <HeroTile
                icon={Users}
                label="Team streak"
                value={dayCount(streak.team_current_count)}
                hint={`Best ${streak.team_best_count} · counts at ${streak.team_threshold_pct}%`}
              />
              <HeroTile
                icon={Flame}
                label="Logged today"
                value={`${streak.today.logged} of ${streak.today.total}`}
                hint={streak.status === 'active' ? undefined : 'Not running'}
              >
                {streak.status === 'active' && (
                  <TeamProgress logged={streak.today.logged} total={streak.today.total} onDark />
                )}
              </HeroTile>
              <HeroTile
                icon={Trophy}
                label="Your best"
                value={myMembership ? dayCount(myMembership.best_count) : 'Not joined'}
                hint={myMembership ? undefined : 'You are not a member of this streak'}
              />
            </div>
          </div>
        </div>
      </Card>

      <MembersCard streak={streak} review={review} />

      <StreakReviewSection streak={streak} review={review} isLoading={reviewLoading} />

      {/* Settings (view / edit) */}
      <Card id="streak-settings" className="scroll-mt-20">
        <CardHeader className="flex flex-col gap-3 space-y-0 md:flex-row md:items-start md:justify-between">
          <div>
            <CardTitle className="text-base">Settings</CardTitle>
            <CardDescription>
              Changes to the grace period apply from the next new day. Started {formatDate(streak.start_date)}.
            </CardDescription>
          </div>
          {canEdit && streak.status !== 'archived' && (
            <Button
              variant="outline"
              className="w-full md:w-auto"
              onClick={() => sendTestReminder.mutate(streak.id)}
              disabled={sendTestReminder.isPending}
            >
              {sendTestReminder.isPending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Mail className="mr-2 h-4 w-4" />
              )}
              Send me a test reminder
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <ViewEditField
              type="text"
              label="Title"
              required
              isEditing={isEditing}
              value={form.watch('title')}
              onChange={v => form.setValue('title', v, { shouldDirty: true })}
              error={form.formState.errors.title?.message}
            />
            <ViewEditField
              type="select"
              label="Who can read entries"
              required
              isEditing={isEditing}
              value={form.watch('visibility')}
              onChange={v => form.setValue('visibility', (v || 'members') as StreakVisibility, { shouldDirty: true })}
              options={STREAK_VISIBILITY_OPTIONS}
              searchable
            />
            <ViewEditField
              type="select"
              label="Default reminder time"
              required
              isEditing={isEditing}
              value={form.watch('default_reminder_time')}
              onChange={v => form.setValue('default_reminder_time', v || '20:00', { shouldDirty: true })}
              options={STREAK_REMINDER_TIME_OPTIONS}
              searchable
            />
            <ViewEditField
              type="select"
              label="Grace period"
              required
              isEditing={isEditing}
              value={form.watch('grace_minutes')}
              onChange={v => form.setValue('grace_minutes', v || '360', { shouldDirty: true })}
              options={STREAK_GRACE_OPTIONS}
              searchable
            />
            <ViewEditField
              type="select"
              label="Team streak counts a day when"
              required
              isEditing={isEditing}
              value={form.watch('team_threshold_pct')}
              onChange={v => form.setValue('team_threshold_pct', v || '100', { shouldDirty: true })}
              options={STREAK_THRESHOLD_OPTIONS}
              searchable
            />
            <ViewEditField
              type="text"
              label="Minimum note length (characters, 0 = none)"
              isEditing={isEditing}
              value={form.watch('min_entry_chars')}
              onChange={v => form.setValue('min_entry_chars', v.replace(/\D/g, ''), { shouldDirty: true })}
              error={form.formState.errors.min_entry_chars?.message}
            />
            <ViewEditField
              type="switch"
              label="Last-call reminder"
              isEditing={isEditing}
              value={form.watch('last_call_enabled')}
              onChange={v => form.setValue('last_call_enabled', v, { shouldDirty: true })}
              description={`Email at the end of the day if not logged yet (${formatGrace(streak.grace_minutes)} grace after)`}
            />
          </div>

          <ViewEditField
            type="custom"
            label="Description"
            isEditing={isEditing}
            viewContent={
              streak.description ? (
                <div
                  className="prose prose-sm max-w-none break-words dark:prose-invert"
                  // Sanitized on save and again on render.
                  dangerouslySetInnerHTML={{ __html: sanitizeRichText(streak.description) }}
                />
              ) : (
                <span className="text-muted-foreground">No description</span>
              )
            }
            editContent={
              <RichTextEditor
                content={form.watch('description') ?? ''}
                onChange={v => form.setValue('description', v, { shouldDirty: true })}
              />
            }
          />
        </CardContent>
      </Card>

      {myMembership && <MyRemindersCard streak={streak} member={myMembership} />}

      <AuditTrail
        created_at={streak.created_at}
        created_by={streak.created_by ?? undefined}
        updated_at={streak.updated_at}
        updated_by={streak.updated_by ?? undefined}
      />

      <StreakLogDialog
        streakId={streak.id}
        open={logOpen}
        onOpenChange={open => (open ? setLogOpen(true) : closeLog())}
        initialDayId={logDayId}
      />
      <ArchiveStreakDialog
        streak={archiveOpen ? streak : null}
        onCancel={() => setArchiveOpen(false)}
        onConfirm={async () => {
          await setStatus.mutateAsync({ id: streak.id, status: 'archived' })
          setArchiveOpen(false)
        }}
      />
    </div>
  )
}

function HeroTile({
  label,
  value,
  hint,
  icon: Icon,
  children,
}: {
  label: string
  value: string
  hint?: string
  icon: typeof Flame
  children?: ReactNode
}) {
  return (
    <div className="min-w-0 space-y-2 rounded-xl bg-white/15 p-3 ring-1 ring-inset ring-white/20">
      <p className="flex min-w-0 items-center gap-1.5 break-words text-xs font-semibold text-orange-50">
        <Icon className="h-3.5 w-3.5" aria-hidden />
        {label}
      </p>
      <p className="text-xl font-extrabold tabular-nums">{value}</p>
      {children}
      {hint && <p className="text-xs text-orange-50">{hint}</p>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// The signed-in member's own reminder preferences (spec 3.15 item 5)
// ---------------------------------------------------------------------------
const USE_DEFAULT = '__default__'

function MyRemindersCard({ streak, member }: { streak: StreakWithSummary; member: StreakMemberWithProfile }) {
  const { updateMyPreferences } = useStreakMutations()
  const timeOptions = useMemo(
    () => [
      { value: USE_DEFAULT, label: `Streak default (${formatReminderTime(streak.default_reminder_time)})` },
      ...STREAK_REMINDER_TIME_OPTIONS,
    ],
    [streak.default_reminder_time]
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <BellRing className="h-4 w-4" />
          My reminders
        </CardTitle>
        <CardDescription>
          Times are in your own timezone ({member.profile?.timezone || 'UTC'}). Change your timezone in Settings.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-5 md:grid-cols-2">
        <div className="space-y-2">
          <p className="text-sm font-medium">Reminder time</p>
          <SearchableSelect
            options={timeOptions}
            value={member.reminder_time_override ? toHHMM(member.reminder_time_override) : USE_DEFAULT}
            onValueChange={v =>
              updateMyPreferences.mutate({
                streakId: streak.id,
                memberId: member.id,
                reminder_time_override: !v || v === USE_DEFAULT ? null : v,
              })
            }
            aria-label="My reminder time"
          />
        </div>
        <div className="flex items-center justify-between gap-4 rounded-md border p-3">
          <div>
            <p className="text-sm font-medium">Email reminders</p>
            <p className="text-xs text-muted-foreground">Daily reminder and last call, only if you have not logged.</p>
          </div>
          <Switch
            checked={member.reminders_enabled}
            onCheckedChange={checked =>
              updateMyPreferences.mutate({ streakId: streak.id, memberId: member.id, reminders_enabled: checked })
            }
            aria-label="Email reminders"
          />
        </div>
      </CardContent>
    </Card>
  )
}

// ---------------------------------------------------------------------------
// Members (searchable multi-select to add; admin-only remove)
// ---------------------------------------------------------------------------
function MembersCard({ streak, review }: { streak: StreakWithSummary; review: StreakReview | undefined }) {
  const { addMembers, removeMember } = useStreakMutations()
  const { canManageMembers } = useStreakPermissions()
  const { sendNudge } = useStreakSocialMutations()
  const userId = useAuthStore(s => s.user?.id)
  const iAmMember = streak.members.some(m => m.user_id === userId)
  const canNudge = iAmMember && streak.visibility === 'members' && streak.status === 'active'
  const nudged = useMemo(() => new Set(review?.nudgedUserIds ?? []), [review?.nudgedUserIds])
  const milestonesByMember = useMemo(() => {
    const map = new Map<string, number[]>()
    for (const m of review?.milestones ?? []) {
      if (!m.member_id) continue
      map.set(m.member_id, [...(map.get(m.member_id) ?? []), m.milestone_value])
    }
    return map
  }, [review?.milestones])
  const { data: tenantUsers } = useTenantUsers()
  const [toAdd, setToAdd] = useState<string[]>([])
  const [toRemove, setToRemove] = useState<StreakMemberWithProfile | null>(null)
  const [selected, setSelected] = useState<StreakMemberWithProfile | null>(null)

  const dayByMember = useMemo(() => new Map(streak.today.days.map(d => [d.member_id, d])), [streak.today.days])

  const addOptions = useMemo(() => {
    const current = new Set(streak.members.map(m => m.user_id))
    return (tenantUsers ?? [])
      .filter(tu => (tu.role === 'org_admin' || tu.role === 'org_user') && !current.has(tu.user_id))
      .map(tu => ({ value: tu.user_id, label: tu.user_profiles?.full_name || 'Unnamed user' }))
  }, [tenantUsers, streak.members])

  const columns = useMemo<DataGridColumn<StreakMemberWithProfile>[]>(
    () => [
      {
        id: 'name',
        header: 'Member',
        priority: 'primary',
        hideable: false,
        minWidth: '180px',
        accessor: m => m.profile?.full_name ?? '',
        cell: m => <TruncatedCell value={m.profile?.full_name || 'Unnamed'} maxLines={1} />,
      },
      {
        id: 'today',
        header: 'Today',
        priority: 'secondary',
        width: '120px',
        accessor: m => {
          const d = dayByMember.get(m.id)
          return d ? deriveDayState(d, effectiveReminderTime(m, streak)) : ''
        },
        cell: m => {
          const d = dayByMember.get(m.id)
          if (!d || streak.status !== 'active') return <span className="text-muted-foreground">—</span>
          const state = deriveDayState(d, effectiveReminderTime(m, streak))
          return (
            <Badge variant="outline" className={cn('text-xs', STREAK_DAY_STATE_STYLES[state])}>
              {STREAK_DAY_STATE_LABELS[state]}
            </Badge>
          )
        },
      },
      {
        id: 'current_count',
        header: 'Current',
        priority: 'secondary',
        numeric: true,
        width: '100px',
        accessor: m => m.current_count,
      },
      {
        id: 'best_count',
        header: 'Best',
        priority: 'secondary',
        numeric: true,
        width: '90px',
        accessor: m => m.best_count,
      },
      {
        id: 'rate',
        header: '30-day rate',
        priority: 'secondary',
        numeric: true,
        width: '120px',
        accessor: m => (review ? (completionRate(review.days, m.id) ?? -1) : -1),
        cell: m => {
          const rate = review ? completionRate(review.days, m.id) : null
          return rate === null ? <span className="text-muted-foreground">—</span> : `${rate}%`
        },
      },
      {
        id: 'milestones',
        header: 'Milestones',
        minWidth: '140px',
        accessor: m => Math.max(0, ...(milestonesByMember.get(m.id) ?? [])),
        cell: m => {
          const values = milestonesByMember.get(m.id) ?? []
          if (values.length === 0) {
            const next = nextStreakMilestone([])
            return (
              <span className="text-xs text-muted-foreground" title={STREAK_MILESTONE_HELP}>
                First at {next} days ({Math.min(m.current_count, next)}/{next})
              </span>
            )
          }
          return (
            <span className="flex flex-wrap gap-1">
              {values.map(v => (
                <Badge key={v} variant="secondary" className="gap-1 text-xs">
                  <Trophy className="h-3 w-3 text-amber-500" />
                  {v}
                </Badge>
              ))}
            </span>
          )
        },
      },
      {
        id: 'reminder',
        header: 'Reminder',
        width: '130px',
        accessor: m => effectiveReminderTime(m, streak),
        cell: m =>
          m.reminders_enabled ? (
            formatReminderTime(effectiveReminderTime(m, streak))
          ) : (
            <span className="text-muted-foreground">Off</span>
          ),
      },
      {
        id: 'timezone',
        header: 'Timezone',
        width: '170px',
        accessor: m => m.profile?.timezone || 'UTC',
      },
      {
        id: 'joined_on',
        header: 'Joined',
        width: '120px',
        accessor: m => m.joined_on,
        cell: m => formatDate(m.joined_on),
      },
    ],
    [dayByMember, streak, review, milestonesByMember]
  )

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 space-y-0 md:flex-row md:items-start md:justify-between">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <Users className="h-4 w-4" />
            Members ({streak.members.length})
          </CardTitle>
          <CardDescription>
            New members start on the day they are added, in their own timezone. Select a member to see their
            details, milestones and recent days.
          </CardDescription>
        </div>
        {canManageMembers && streak.status !== 'archived' && (
          <div className="flex w-full flex-col gap-2 sm:flex-row md:w-auto md:min-w-[22rem]">
            <MultiSearchableSelect
              options={addOptions}
              value={toAdd}
              onValueChange={setToAdd}
              placeholder="Add team members..."
              searchPlaceholder="Search team members..."
              aria-label="Add members"
              className="flex-1"
            />
            <Button
              onClick={async () => {
                await addMembers.mutateAsync({ streakId: streak.id, userIds: toAdd })
                setToAdd([])
              }}
              disabled={toAdd.length === 0 || addMembers.isPending}
            >
              {addMembers.isPending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <UserPlus className="mr-2 h-4 w-4" />
              )}
              Add
            </Button>
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        <DataGrid
          columns={columns}
          data={streak.members}
          getRowId={m => m.id}
          storageKey="streak-members"
          defaultSort={{ columnId: 'current_count', direction: 'desc' }}
          ariaLabel="Streak members"
          onRowClick={setSelected}
          emptyState={{ icon: Users, title: 'No members', description: 'Add team members to start the streak.' }}
          rowActions={
            canManageMembers || canNudge
              ? m => {
                  const today = dayByMember.get(m.id)
                  const nudgeable = canNudge && m.user_id !== userId && today?.status === 'open'
                  const alreadyNudged = nudged.has(m.user_id)
                  const name = m.profile?.full_name || 'this member'
                  return (
                    <span className="flex items-center gap-1">
                      {nudgeable && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={alreadyNudged ? `Already nudged ${name} today` : `Nudge ${name}`}
                          title={alreadyNudged ? 'Nudged today' : 'Nudge to log today'}
                          disabled={alreadyNudged || sendNudge.isPending}
                          onClick={() => sendNudge.mutate({ streakId: streak.id, toUserId: m.user_id, name })}
                        >
                          {alreadyNudged ? <Check className="h-4 w-4 text-green-600" /> : <Hand className="h-4 w-4" />}
                        </Button>
                      )}
                      {canManageMembers && (
                        <Button variant="ghost" size="icon-sm" aria-label="Remove member" onClick={() => setToRemove(m)}>
                          <UserMinus className="h-4 w-4" />
                        </Button>
                      )}
                    </span>
                  )
                }
              : undefined
          }
        />

        {streak.removed_members.length > 0 && (
          <p className="text-sm text-muted-foreground">
            Removed earlier (history kept):{' '}
            {streak.removed_members.map(m => m.profile?.full_name || 'Unnamed').join(', ')}
          </p>
        )}
      </CardContent>

      <StreakMemberSheet
        streak={streak}
        review={review}
        member={selected}
        onOpenChange={open => !open && setSelected(null)}
      />

      <AlertDialog open={!!toRemove} onOpenChange={open => !open && setToRemove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {toRemove?.profile?.full_name || 'this member'}?</AlertDialogTitle>
            <AlertDialogDescription>
              No new days are created for them. Their entries and history stay visible. You can add them again
              later; they would start a new count.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={async () => {
                if (!toRemove) return
                await removeMember.mutateAsync({ streakId: streak.id, memberId: toRemove.id })
                setToRemove(null)
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}
