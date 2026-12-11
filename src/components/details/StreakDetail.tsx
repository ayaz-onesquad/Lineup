import { useNavigate } from 'react-router-dom'
import { ExternalLink, Flame } from 'lucide-react'
import { useStreak } from '@/hooks/useStreaks'
import { useUIStore } from '@/stores'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import {
  STREAK_DAY_STATE_LABELS,
  STREAK_DAY_STATE_STYLES,
  STREAK_STATUS_STYLES,
  deriveDayState,
  effectiveReminderTime,
  formatGrace,
  formatReminderTime,
  streakCode,
  streakStatusLabel,
  streakVisibilityLabel,
} from '@/lib/streaks'

/** Quick-View (single click in the Streaks grid). */
export function StreakDetail({ id }: { id: string }) {
  const navigate = useNavigate()
  const closeDetailPanel = useUIStore(s => s.closeDetailPanel)
  const { data: streak, isLoading } = useStreak(id)

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-24 w-full" />
      </div>
    )
  }
  if (!streak) return <p className="text-sm text-muted-foreground">Streak not found.</p>

  const dayByMember = new Map(streak.today.days.map(d => [d.member_id, d]))

  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-start gap-2">
          <Flame className="mt-0.5 h-5 w-5 shrink-0 text-orange-500" />
          <h3 className="break-words text-lg font-semibold">{streak.title}</h3>
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <Badge variant="outline" className="font-mono text-xs">
            {streakCode(streak.display_id)}
          </Badge>
          <Badge variant="outline" className={cn('text-xs', STREAK_STATUS_STYLES[streak.status])}>
            {streakStatusLabel(streak.status)}
          </Badge>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Stat label="Team streak" value={String(streak.team_current_count)} hint={`Best ${streak.team_best_count}`} />
        <Stat label="Logged today" value={`${streak.today.logged} of ${streak.today.total}`} />
      </div>

      <Separator />

      <div className="space-y-2">
        <p className="text-sm font-medium">Members</p>
        <ul className="space-y-2">
          {streak.members.map(m => {
            const day = dayByMember.get(m.id)
            const state = day && streak.status === 'active' ? deriveDayState(day, effectiveReminderTime(m, streak)) : null
            return (
              <li key={m.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate">{m.profile?.full_name || 'Unnamed'}</span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="tabular-nums text-muted-foreground">{m.current_count}d</span>
                  {state && (
                    <Badge variant="outline" className={cn('text-xs', STREAK_DAY_STATE_STYLES[state])}>
                      {STREAK_DAY_STATE_LABELS[state]}
                    </Badge>
                  )}
                </span>
              </li>
            )
          })}
        </ul>
      </div>

      <Separator />

      <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
        <Field label="Reminder" value={formatReminderTime(streak.default_reminder_time)} />
        <Field label="Grace" value={formatGrace(streak.grace_minutes)} />
        <Field label="Entries visible to" value={streakVisibilityLabel(streak.visibility)} />
        <Field label="Team threshold" value={`${streak.team_threshold_pct}%`} />
      </dl>

      <Button
        className="w-full"
        onClick={() => {
          closeDetailPanel()
          navigate(`/streaks/${streak.id}`)
        }}
      >
        <ExternalLink className="mr-2 h-4 w-4" />
        Open streak
      </Button>
    </div>
  )
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-md border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-xl font-bold tabular-nums">{value}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}
