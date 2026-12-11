import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { format } from 'date-fns'
import { CalendarDays, EyeOff, Mail, MessageSquareText, Trophy } from 'lucide-react'
import { useStreakPermissions, useStreakTimeline, isoDateDaysAgo } from '@/hooks/useStreaks'
import { useAuthStore, useUIStore } from '@/stores'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { SearchableSelect } from '@/components/ui/searchable-select'
import { TruncatedCell } from '@/components/shared/TruncatedCell'
import { Button } from '@/components/ui/button'
import { DataGrid, type DataGridColumn } from '@/components/ui/data-grid'
import { STREAK_TIMELINE_LIMIT } from '@/services/api/streaks'
import { cn } from '@/lib/utils'
import { STREAK_LEGEND, formatPeriodDate, streakPlainText } from '@/lib/streaks'
import type {
  StreakDay,
  StreakMemberWithProfile,
  StreakReview,
  StreakTimelineEntry,
  StreakWithSummary,
} from '@/types/database'

const GRID_DAYS = 30

/** Every YYYY-MM-DD from `from` to `to`, inclusive. */
function dateRange(from: string, to: string): string[] {
  const out: string[] = []
  const [y, m, d] = from.split('-').map(Number)
  const cur = new Date(y, m - 1, d)
  for (let i = 0; i < 400; i++) {
    const iso = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`
    if (iso > to) break
    out.push(iso)
    cur.setDate(cur.getDate() + 1)
  }
  return out
}

function cellLabel(day: StreakDay | undefined, now: Date): string {
  if (!day) return 'Not part of the streak'
  switch (day.status) {
    case 'completed':
      return 'Logged'
    case 'restored':
      return 'Restored'
    case 'missed':
      return 'Missed'
    default:
      return now >= new Date(day.due_at) ? 'Open, in grace' : 'Open'
  }
}

function cellClass(day: StreakDay | undefined, now: Date): string {
  if (!day) return 'bg-muted/50'
  switch (day.status) {
    case 'completed':
      return 'bg-green-500 hover:bg-green-600'
    case 'restored':
      return 'bg-sky-500 hover:bg-sky-600'
    case 'missed':
      return 'bg-red-500/80 hover:bg-red-600'
    default:
      return now >= new Date(day.due_at)
        ? 'border-2 border-red-500 bg-red-500/10'
        : 'border-2 border-amber-500 bg-amber-500/10'
  }
}

/**
 * The review section of a streak (spec 3.15 item 4): members by the last 30
 * days, with each day's entries a click away in the Quick-View panel, and the
 * entries timeline with filters.
 */
export function StreakReviewSection({
  streak,
  review,
  isLoading,
}: {
  streak: StreakWithSummary
  review: StreakReview | undefined
  isLoading: boolean
}) {
  return (
    <>
      <ReviewGrid streak={streak} review={review} isLoading={isLoading} />
      <EntriesTimeline streak={streak} />
    </>
  )
}

function ReviewGrid({
  streak,
  review,
  isLoading,
}: {
  streak: StreakWithSummary
  review: StreakReview | undefined
  isLoading: boolean
}) {
  const openDetailPanel = useUIStore(s => s.openDetailPanel)
  const now = new Date()
  const scroller = useRef<HTMLDivElement>(null)
  const teamMilestones = (review?.milestones ?? []).filter(m => m.member_id === null)

  const { dates, rows, byKey } = useMemo(() => {
    const days = review?.days ?? []
    const today = isoDateDaysAgo(0)
    // Members ahead of this browser's timezone may already be on tomorrow.
    const last = days.reduce((max, d) => (d.period_date > max ? d.period_date : max), today)
    const all = dateRange(isoDateDaysAgo(GRID_DAYS - 1), last)
    const dates = all.slice(-GRID_DAYS)
    const withDays = new Set(days.map(d => d.member_id))
    const rows: (StreakMemberWithProfile & { removed: boolean })[] = [
      ...streak.members.map(m => ({ ...m, removed: false })),
      ...streak.removed_members.filter(m => withDays.has(m.id)).map(m => ({ ...m, removed: true })),
    ]
    return { dates, rows, byKey: new Map(days.map(d => [`${d.member_id}|${d.period_date}`, d])) }
  }, [review?.days, streak.members, streak.removed_members])

  // Open on the most recent days; older ones are a scroll to the left.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el) el.scrollLeft = el.scrollWidth
  }, [dates.length, rows.length])

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <CalendarDays className="h-4 w-4" />
          Last 30 days
        </CardTitle>
        <CardDescription>Select a day to see what was logged.</CardDescription>
        {teamMilestones.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-1 text-sm">
            <span className="text-muted-foreground">Team milestones:</span>
            {teamMilestones.map(m => (
              <Badge key={m.id} variant="secondary" className="gap-1">
                <Trophy className="h-3 w-3 text-amber-500" />
                {m.milestone_value} days
              </Badge>
            ))}
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No members yet.</p>
        ) : (
          <div ref={scroller} className="overflow-x-auto rounded-md border" role="region" aria-label="Members by day" tabIndex={0}>
            <div
              className="grid w-max gap-1 p-2"
              style={{ gridTemplateColumns: `minmax(7.5rem, 10rem) repeat(${dates.length}, 1.75rem)` }}
            >
              <div className="sticky left-0 z-10 bg-card" />
              {dates.map(date => {
                const [y, mo, d] = date.split('-').map(Number)
                const dt = new Date(y, mo - 1, d)
                return (
                  <div key={date} className="text-center text-[10px] leading-tight text-muted-foreground" title={formatPeriodDate(date)}>
                    <div>{format(dt, 'EEEEE')}</div>
                    <div className={cn('tabular-nums', d === 1 && 'font-semibold text-foreground')}>
                      {d === 1 ? format(dt, 'MMM') : d}
                    </div>
                  </div>
                )
              })}

              {rows.map(member => (
                <MemberRow
                  key={member.id}
                  member={member}
                  dates={dates}
                  byKey={byKey}
                  now={now}
                  onOpen={dayId => openDetailPanel('streak_day', dayId)}
                />
              ))}
            </div>
          </div>
        )}
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Legend">
          {STREAK_LEGEND.map(l => (
            <li key={l.label} className="flex items-center gap-1.5">
              <span className={cn('inline-block h-3 w-3 rounded-sm', l.className)} />
              {l.label}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

function MemberRow({
  member,
  dates,
  byKey,
  now,
  onOpen,
}: {
  member: StreakMemberWithProfile & { removed: boolean }
  dates: string[]
  byKey: Map<string, StreakDay>
  now: Date
  onOpen: (dayId: string) => void
}) {
  const name = member.profile?.full_name || 'Unnamed'
  return (
    <>
      <div className="sticky left-0 z-10 flex min-w-0 items-center bg-card pr-2 text-sm">
        <span className={cn('truncate', member.removed && 'text-muted-foreground line-through')} title={name}>
          {name}
        </span>
      </div>
      {dates.map(date => {
        const day = byKey.get(`${member.id}|${date}`)
        const label = `${name}, ${formatPeriodDate(date)}: ${cellLabel(day, now)}`
        return day ? (
          <button
            key={date}
            type="button"
            aria-label={label}
            title={label}
            onClick={() => onOpen(day.id)}
            className={cn(
              'h-7 w-7 rounded-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
              cellClass(day, now)
            )}
          />
        ) : (
          <span key={date} aria-label={label} title={label} className={cn('h-7 w-7 rounded-sm', cellClass(undefined, now))} />
        )
      })}
    </>
  )
}

const RANGE_PRESETS = [
  { label: 'Last 7 days', days: 7 },
  { label: 'Last 30 days', days: 30 },
  { label: 'Last 90 days', days: 90 },
  { label: 'All time', days: null },
] as const

/** Whole days from `a` to `b` (both YYYY-MM-DD, calendar dates). */
function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number)
  const [by, bm, bd] = b.split('-').map(Number)
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000)
}

/** The query-string key the member panel uses to open the report on one member. */
export const ENTRIES_MEMBER_PARAM = 'entriesMember'
export const ENTRIES_SECTION_ID = 'streak-entries'

/**
 * Every logged entry of the streak as a sortable report: by day, member, the
 * member's day number or entry ID, with a member filter, a date range and an
 * Excel export. A row opens that day in the Quick-View panel.
 */
function EntriesTimeline({ streak }: { streak: StreakWithSummary }) {
  const { isAdmin } = useStreakPermissions()
  const userId = useAuthStore(s => s.user?.id)
  const openDetailPanel = useUIStore(s => s.openDetailPanel)
  const [params, setParams] = useSearchParams()
  const memberUserId = params.get(ENTRIES_MEMBER_PARAM) ?? undefined
  const setMemberUserId = (v: string | undefined) => {
    const next = new URLSearchParams(params)
    if (v) next.set(ENTRIES_MEMBER_PARAM, v)
    else next.delete(ENTRIES_MEMBER_PARAM)
    setParams(next, { replace: true })
  }
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const { data: entries, isLoading, error, refetch } = useStreakTimeline(streak.id, {
    userId: memberUserId ?? null,
    from: from || null,
    to: to || null,
  })

  const { people, joinedOn } = useMemo(() => {
    const all = [...streak.members, ...streak.removed_members]
    return {
      people: new Map(all.map(m => [m.user_id, m.profile?.full_name || 'Unnamed'])),
      joinedOn: new Map(all.map(m => [m.id, m.joined_on])),
    }
  }, [streak.members, streak.removed_members])
  const memberOptions = useMemo(
    () => [...people.entries()].map(([value, label]) => ({ value, label })),
    [people]
  )
  const ownOnly = streak.visibility === 'admins' && !isAdmin
  const nameOf = (uid: string) => (uid === userId ? 'You' : people.get(uid) || 'Former member')
  const dayNumber = (e: StreakTimelineEntry) => {
    const joined = joinedOn.get(e.member_id)
    return joined ? daysBetween(joined, e.period_date) + 1 : null
  }

  const summary = useMemo(() => {
    if (!entries?.length) return null
    return {
      members: new Set(entries.map(e => e.user_id)).size,
      days: new Set(entries.map(e => `${e.member_id}|${e.period_date}`)).size,
    }
  }, [entries])

  const columns: DataGridColumn<StreakTimelineEntry>[] = [
    {
      id: 'period_date',
      header: 'Day',
      priority: 'primary',
      hideable: false,
      width: '130px',
      accessor: e => e.period_date,
      cell: e => <span className="whitespace-nowrap">{formatPeriodDate(e.period_date)}</span>,
      exportValue: e => e.period_date,
    },
    {
      id: 'member',
      header: 'Member',
      priority: 'secondary',
      minWidth: '160px',
      accessor: e => nameOf(e.user_id),
      cell: e => <TruncatedCell value={nameOf(e.user_id)} maxLines={1} />,
    },
    {
      id: 'day_number',
      header: 'Day #',
      priority: 'secondary',
      numeric: true,
      width: '90px',
      accessor: e => dayNumber(e),
      cell: e => {
        const n = dayNumber(e)
        return n === null ? <span className="text-muted-foreground">—</span> : `Day ${n}`
      },
    },
    {
      id: 'note',
      header: 'Entry',
      priority: 'secondary',
      minWidth: '300px',
      accessor: e => streakPlainText(e.content),
      cell: e => <TruncatedCell value={streakPlainText(e.content)} maxLines={2} />,
    },
    {
      id: 'display_id',
      header: 'ID',
      priority: 'secondary',
      numeric: true,
      width: '80px',
      accessor: e => e.display_id,
      cell: e => <span className="font-mono text-xs">{e.display_id}</span>,
    },
    {
      id: 'created_at',
      header: 'Logged at',
      width: '160px',
      accessor: e => e.created_at,
      cell: e => <span className="whitespace-nowrap tabular-nums">{format(new Date(e.created_at), 'MMM d, h:mm a')}</span>,
      exportValue: e => format(new Date(e.created_at), 'yyyy-MM-dd HH:mm'),
    },
    {
      id: 'source',
      header: 'Source',
      width: '100px',
      accessor: e => e.source,
      cell: e =>
        e.source === 'email' ? (
          <Badge variant="outline" className="gap-1 text-xs">
            <Mail className="h-3 w-3" /> Email
          </Badge>
        ) : (
          'App'
        ),
      exportValue: e => (e.source === 'email' ? 'Email' : 'App'),
    },
    {
      id: 'edited',
      header: 'Edited',
      width: '90px',
      accessor: e => (e.edited_at ? 1 : 0),
      cell: e => (e.edited_at ? 'Yes' : <span className="text-muted-foreground">—</span>),
      exportValue: e => (e.edited_at ? 'Yes' : ''),
    },
  ]

  const activePreset = RANGE_PRESETS.find(p =>
    p.days === null ? !from && !to : !to && from === isoDateDaysAgo(p.days - 1)
  )
  const hasFilters = !!memberUserId || !!from || !!to

  return (
    <Card id={ENTRIES_SECTION_ID} className="scroll-mt-20">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <MessageSquareText className="h-4 w-4" />
          Entries report
        </CardTitle>
        <CardDescription>
          Everything logged on this streak. Sort by any column; select a row to read the full entry.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <Label>Member</Label>
            <SearchableSelect
              options={memberOptions}
              value={memberUserId}
              onValueChange={setMemberUserId}
              placeholder="All members"
              searchPlaceholder="Search members..."
              clearable
              aria-label="Filter by member"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="timeline-from">From</Label>
            <Input id="timeline-from" type="date" value={from} max={to || undefined} onChange={e => setFrom(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="timeline-to">To</Label>
            <Input id="timeline-to" type="date" value={to} min={from || undefined} onChange={e => setTo(e.target.value)} />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Date range">
          {RANGE_PRESETS.map(p => (
            <Button
              key={p.label}
              type="button"
              size="sm"
              variant={activePreset === p ? 'secondary' : 'outline'}
              aria-pressed={activePreset === p}
              className="coarse:h-11"
              onClick={() => {
                setFrom(p.days === null ? '' : isoDateDaysAgo(p.days - 1))
                setTo('')
              }}
            >
              {p.label}
            </Button>
          ))}
          {summary && (
            <span className="text-sm text-muted-foreground sm:ml-auto">
              {entries!.length} {entries!.length === 1 ? 'entry' : 'entries'} · {summary.days}{' '}
              {summary.days === 1 ? 'day' : 'days'} · {summary.members} {summary.members === 1 ? 'member' : 'members'}
            </span>
          )}
        </div>

        {ownOnly && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <EyeOff className="h-4 w-4 shrink-0" />
            Entries in this streak are visible to admins. You see your own.
          </p>
        )}

        <DataGrid
          columns={columns}
          data={entries}
          getRowId={e => e.id}
          isLoading={isLoading}
          error={error as Error | null}
          onRetry={() => refetch()}
          onRowClick={e => openDetailPanel('streak_day', e.streak_day_id)}
          storageKey="streak-entries-report"
          defaultSort={{ columnId: 'period_date', direction: 'asc' }}
          ariaLabel="Streak entries"
          exportOptions={{ fileName: `${streak.title} - entries`, sheetName: 'Entries' }}
          hasActiveFilters={hasFilters}
          onClearFilters={() => {
            setMemberUserId(undefined)
            setFrom('')
            setTo('')
          }}
          emptyState={{
            icon: MessageSquareText,
            title: 'No entries',
            description: 'Nothing was logged in this range. Try "All time".',
          }}
        />
        {entries && entries.length >= STREAK_TIMELINE_LIMIT && (
          <p className="text-xs text-muted-foreground">
            Showing the latest {STREAK_TIMELINE_LIMIT.toLocaleString()} entries. Narrow the dates to see older ones.
          </p>
        )}
      </CardContent>
    </Card>
  )
}
