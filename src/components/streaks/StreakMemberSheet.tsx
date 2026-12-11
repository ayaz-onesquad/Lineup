import { useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Bell,
  BellOff,
  CalendarDays,
  Check,
  ChevronRight,
  Clock,
  Flame,
  Globe,
  ListOrdered,
  Lock,
  Trophy,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ENTRIES_MEMBER_PARAM, ENTRIES_SECTION_ID } from '@/components/streaks/StreakReviewSection'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { useUIStore } from '@/stores'
import { cn, formatDate } from '@/lib/utils'
import {
  STREAK_DAY_STATE_LABELS,
  STREAK_DAY_STATE_STYLES,
  STREAK_MILESTONE_HELP,
  completionRate,
  dayCount,
  deriveDayState,
  effectiveReminderTime,
  formatPeriodDate,
  formatReminderTime,
  nextStreakMilestone,
  streakMilestoneLadder,
} from '@/lib/streaks'
import type { StreakMemberWithProfile, StreakReview, StreakWithSummary } from '@/types/database'

const RECENT_DAYS = 14

/**
 * One member of a streak: their counts, today's state, how milestones work
 * and how close the next one is, and their recent days (each opens in the
 * Quick-View panel).
 */
export function StreakMemberSheet({
  streak,
  review,
  member,
  onOpenChange,
}: {
  streak: StreakWithSummary
  review: StreakReview | undefined
  member: StreakMemberWithProfile | null
  onOpenChange: (open: boolean) => void
}) {
  const openDetailPanel = useUIStore(s => s.openDetailPanel)
  const [params, setParams] = useSearchParams()
  const now = new Date()

  // Filter the entries report to this member and bring it into view.
  const showAllEntries = () => {
    if (!member) return
    const next = new URLSearchParams(params)
    next.set(ENTRIES_MEMBER_PARAM, member.user_id)
    setParams(next, { replace: true })
    onOpenChange(false)
    window.setTimeout(
      () => document.getElementById(ENTRIES_SECTION_ID)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
      250
    )
  }

  const data = useMemo(() => {
    if (!member) return null
    const milestones = (review?.milestones ?? []).filter(m => m.member_id === member.id)
    const earned = milestones.map(m => m.milestone_value)
    const earnedOn = new Map(milestones.map(m => [m.milestone_value, m.achieved_on]))
    const next = nextStreakMilestone(earned)
    const ladder = streakMilestoneLadder(Math.max(next, member.best_count))
    const days = (review?.days ?? [])
      .filter(d => d.member_id === member.id)
      .sort((a, b) => b.period_date.localeCompare(a.period_date))
    const closed = days.filter(d => d.status !== 'open')
    return {
      earned,
      earnedOn,
      next,
      ladder,
      recent: days.slice(0, RECENT_DAYS),
      logged: closed.filter(d => d.status === 'completed').length,
      restored: closed.filter(d => d.status === 'restored').length,
      missed: closed.filter(d => d.status === 'missed').length,
      rate: completionRate(review?.days ?? [], member.id),
    }
  }, [member, review])

  const today = member ? streak.today.days.find(d => d.member_id === member.id) : undefined
  const reminder = member ? effectiveReminderTime(member, streak) : ''
  const todayState = today && streak.status === 'active' ? deriveDayState(today, reminder, now) : null
  const name = member?.profile?.full_name || 'Unnamed'

  return (
    <Sheet open={!!member} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-5 overflow-y-auto sm:max-w-md">
        <SheetHeader className="pr-8 text-left">
          <SheetTitle className="break-words">{name}</SheetTitle>
          <SheetDescription>Member of {streak.title}</SheetDescription>
        </SheetHeader>

        {member && data && (
          <>
            {/* Counts */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <Stat icon={<Flame className="h-4 w-4 text-orange-500" />} label="Current" value={dayCount(member.current_count)} />
              <Stat icon={<Trophy className="h-4 w-4 text-amber-500" />} label="Best" value={dayCount(member.best_count)} />
              <Stat
                icon={<CalendarDays className="h-4 w-4 text-muted-foreground" />}
                label="30-day rate"
                value={data.rate === null ? '—' : `${data.rate}%`}
              />
            </div>

            {/* Today and settings */}
            <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[7.5rem_1fr]">
              <dt className="text-muted-foreground">Today</dt>
              <dd>
                {todayState ? (
                  <Badge variant="outline" className={cn('text-xs', STREAK_DAY_STATE_STYLES[todayState])}>
                    {STREAK_DAY_STATE_LABELS[todayState]}
                  </Badge>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </dd>
              <dt className="text-muted-foreground">Reminder</dt>
              <dd className="flex items-center gap-1.5">
                {member.reminders_enabled ? (
                  <>
                    <Bell className="h-3.5 w-3.5 text-muted-foreground" />
                    {formatReminderTime(reminder)}
                    {member.reminder_time_override ? '' : ' (streak default)'}
                  </>
                ) : (
                  <>
                    <BellOff className="h-3.5 w-3.5 text-muted-foreground" />
                    Off
                  </>
                )}
              </dd>
              <dt className="text-muted-foreground">Timezone</dt>
              <dd className="flex items-center gap-1.5">
                <Globe className="h-3.5 w-3.5 text-muted-foreground" />
                {member.profile?.timezone || 'UTC'}
              </dd>
              <dt className="text-muted-foreground">Joined</dt>
              <dd>{formatDate(member.joined_on)}</dd>
              <dt className="text-muted-foreground">Last 30 days</dt>
              <dd>
                {data.logged} logged, {data.restored} restored, {data.missed} missed
              </dd>
            </dl>

            {/* Milestones */}
            <section className="space-y-3" aria-labelledby="member-milestones">
              <h3 id="member-milestones" className="flex items-center gap-2 text-sm font-semibold">
                <Trophy className="h-4 w-4 text-amber-500" />
                Milestones
              </h3>
              <div className="space-y-1.5 rounded-md border p-3">
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <span>
                    Next: <span className="font-semibold">{data.next} days</span>
                  </span>
                  <span className="tabular-nums text-muted-foreground">
                    {Math.min(member.current_count, data.next)} / {data.next}
                  </span>
                </div>
                <Progress value={Math.min(100, (member.current_count / data.next) * 100)} aria-label="Progress to next milestone" />
                <p className="text-xs text-muted-foreground">
                  {member.current_count >= data.next
                    ? 'Reached; it is awarded when the day is counted.'
                    : `${dayCount(data.next - member.current_count)} more in a row to earn it.`}
                </p>
              </div>
              <ul className="flex flex-wrap gap-1.5" aria-label="Milestone ladder">
                {data.ladder.map(v => {
                  const on = data.earnedOn.get(v)
                  return (
                    <li key={v}>
                      <Badge
                        variant={on ? 'secondary' : 'outline'}
                        className={cn('gap-1 text-xs', !on && 'text-muted-foreground')}
                        title={on ? `Earned ${formatPeriodDate(on)}` : 'Not earned yet'}
                      >
                        {on ? <Check className="h-3 w-3 text-green-600" /> : <Lock className="h-3 w-3" />}
                        {v}
                      </Badge>
                    </li>
                  )
                })}
              </ul>
              <p className="text-xs text-muted-foreground">{STREAK_MILESTONE_HELP}</p>
            </section>

            <Button variant="outline" className="w-full" onClick={showAllEntries}>
              <ListOrdered className="mr-2 h-4 w-4" />
              See all their entries
            </Button>

            {/* Recent days */}
            <section className="space-y-2" aria-labelledby="member-recent">
              <h3 id="member-recent" className="flex items-center gap-2 text-sm font-semibold">
                <Clock className="h-4 w-4" />
                Recent days
              </h3>
              {data.recent.length === 0 ? (
                <p className="text-sm text-muted-foreground">No days yet.</p>
              ) : (
                <ul className="divide-y rounded-md border">
                  {data.recent.map(d => {
                    const state = deriveDayState(d, reminder, now)
                    return (
                      <li key={d.id}>
                        <button
                          type="button"
                          onClick={() => {
                            onOpenChange(false)
                            openDetailPanel('streak_day', d.id)
                          }}
                          className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted/50"
                        >
                          <span>{formatPeriodDate(d.period_date)}</span>
                          <span className="flex items-center gap-2">
                            <Badge variant="outline" className={cn('text-xs', STREAK_DAY_STATE_STYLES[state])}>
                              {STREAK_DAY_STATE_LABELS[state]}
                            </Badge>
                            <ChevronRight className="h-4 w-4 text-muted-foreground" />
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}

function Stat({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-md border p-3">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {icon}
        {label}
      </div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
    </div>
  )
}
