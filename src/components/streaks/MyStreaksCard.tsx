import { useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, CheckCircle2, Hourglass, Plus, Trophy, Users } from 'lucide-react'
import { useMyStreakCheckIns, useNow, useStreakPermissions } from '@/hooks/useStreaks'
import { useUIStore } from '@/stores'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import {
  STREAK_DAY_STATE_LABELS,
  STREAK_DAY_STATE_STYLES,
  dayCount,
  dayTimeLeftLabel,
  defaultLogDay,
  deriveDayState,
  effectiveReminderTime,
  isDayWindowOpen,
  STREAK_GRADIENT,
} from '@/lib/streaks'
import type { StreakCheckIn, StreakDayUiState } from '@/types/database'
import { StreakLogDialog } from './StreakLogDialog'
import { FlameBubble, TeamProgress } from './StreakFlame'

const ROW_URGENCY: Partial<Record<StreakDayUiState, string>> = {
  at_risk: 'border-amber-500/60 bg-amber-500/5',
  in_grace: 'border-red-500/60 bg-red-500/5',
  done: 'border-orange-500/30 bg-orange-500/5',
}

/**
 * My Streaks on the home dashboard (spec 3.15 item 1): one row per active
 * streak the user belongs to, with the count, today's state and time left,
 * the team's progress and a "Log today" action that opens the log dialog in
 * place. Internal users only.
 */
export function MyStreaksCard() {
  const perms = useStreakPermissions()
  const { data: checkIns, isLoading } = useMyStreakCheckIns(perms.isInternal)
  const openCreateModal = useUIStore(s => s.openCreateModal)
  const now = useNow(30_000)
  const [logFor, setLogFor] = useState<string | null>(null)

  if (perms.isLoading || !perms.isInternal) return null

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0 pb-3">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2 text-base">
            <FlameBubble size="md" className="h-8 w-8 [&>svg]:h-4 [&>svg]:w-4" />
            My Streaks
          </CardTitle>
          <CardDescription>Post what you got done today to keep each flame lit.</CardDescription>
        </div>
        <Button variant="ghost" size="sm" asChild className="shrink-0 coarse:min-h-11">
          <Link to="/streaks">View all</Link>
        </Button>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : !checkIns?.length ? (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <p className="text-sm text-muted-foreground">You are not in any active streak.</p>
            {perms.canCreate && (
              <Button variant="outline" onClick={() => openCreateModal('streak')} className="coarse:min-h-12">
                <Plus className="mr-2 h-4 w-4" />
                Create streak
              </Button>
            )}
          </div>
        ) : (
          <ul className="space-y-2">
            {checkIns.map(c => (
              <StreakRow key={c.streak.id} checkIn={c} now={now} onLog={() => setLogFor(c.streak.id)} />
            ))}
          </ul>
        )}
      </CardContent>

      <StreakLogDialog streakId={logFor} open={!!logFor} onOpenChange={open => !open && setLogFor(null)} />
    </Card>
  )
}

function StreakRow({ checkIn, now, onLog }: { checkIn: StreakCheckIn; now: Date; onLog: () => void }) {
  const { streak, member } = checkIn
  const days = checkIn.openDays.filter(d => isDayWindowOpen(d, now))
  const day = defaultLogDay(days)
  const state: StreakDayUiState = day ? deriveDayState(day, effectiveReminderTime(member, streak), now) : 'due'
  const left = day ? dayTimeLeftLabel(day, state, now) : null
  const done = state === 'done'
  const topMilestone = checkIn.milestones[checkIn.milestones.length - 1]
  const StateIcon = state === 'in_grace' ? AlertTriangle : state === 'at_risk' ? Hourglass : done ? CheckCircle2 : null

  return (
    <li
      className={cn(
        'flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center',
        ROW_URGENCY[state]
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div aria-label={`${dayCount(member.current_count)} streak${done ? ', logged today' : ''}`} role="img">
          <FlameBubble size="sm" value={member.current_count} lit={done} />
        </div>
        <div className="min-w-0 flex-1">
          <Link to={`/streaks/${streak.id}`} className="block break-words font-medium hover:underline">
            {streak.title}
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <Badge variant="outline" className={cn('gap-1 text-xs', STREAK_DAY_STATE_STYLES[state])}>
              {StateIcon && <StateIcon className="h-3 w-3" />}
              {STREAK_DAY_STATE_LABELS[state]}
            </Badge>
            {left && (
              <span className={cn('tabular-nums', state === 'in_grace' && 'font-medium text-red-600 dark:text-red-400')}>
                {left}
              </span>
            )}
            {streak.today.total > 1 && (
              <span className="flex items-center gap-1">
                <Users className="h-3 w-3" />
                {streak.today.logged} of {streak.today.total} today
              </span>
            )}
            {topMilestone && (
              <Badge
                variant="secondary"
                className="gap-1 bg-amber-500/15 text-xs text-amber-700 dark:text-amber-300"
                title={`Milestones: ${checkIn.milestones.join(', ')} days`}
              >
                <Trophy className="h-3 w-3" /> {topMilestone}
              </Badge>
            )}
          </div>
          {streak.today.total > 1 && (
            <div className="mt-2 max-w-xs">
              <TeamProgress logged={streak.today.logged} total={streak.today.total} />
            </div>
          )}
        </div>
      </div>
      <Button
        onClick={onLog}
        variant={done ? 'outline' : 'default'}
        className={cn(
          'w-full shrink-0 coarse:min-h-12 sm:w-auto',
          !done && state !== 'in_grace' && cn('border-0 font-bold text-white hover:opacity-90', STREAK_GRADIENT),
          state === 'in_grace' && 'bg-red-600 text-white hover:bg-red-700'
        )}
      >
        {done ? 'Add note' : state === 'in_grace' ? 'Log yesterday' : `Log Day ${member.current_count + 1}`}
      </Button>
    </li>
  )
}
