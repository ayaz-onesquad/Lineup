import { useState } from 'react'
import { format } from 'date-fns'
import { EyeOff, History, Loader2, Mail, RotateCcw } from 'lucide-react'
import { useStreakDay, useStreakPermissions, useStreakSocialMutations } from '@/hooks/useStreaks'
import { useAuthStore } from '@/stores'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { RichTextView } from '@/components/shared/RichTextEditor'
import { cn } from '@/lib/utils'
import { STREAK_DAY_STATE_LABELS, STREAK_DAY_STATE_STYLES, formatPeriodDate } from '@/lib/streaks'
import type { StreakDay, StreakDayUiState } from '@/types/database'

function stateOf(day: StreakDay): StreakDayUiState {
  if (day.status === 'completed') return 'done'
  if (day.status === 'restored') return 'restored'
  if (day.status === 'missed') return 'missed'
  return new Date() >= new Date(day.due_at) ? 'in_grace' : 'due'
}

/**
 * Quick-View for one member-day (a cell in the review grid): its entries,
 * how it was completed, and, for admins, restoring a missed day (spec 3.12).
 */
export function StreakDayDetail({ id }: { id: string }) {
  const { data, isLoading } = useStreakDay(id)
  const userId = useAuthStore(s => s.user?.id)
  const { isAdmin } = useStreakPermissions()
  const { restoreDay } = useStreakSocialMutations()
  const [reason, setReason] = useState('')

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-24 w-full" />
      </div>
    )
  }
  if (!data) return <p className="text-sm text-muted-foreground">Day not found.</p>

  const { day, streak, profile, entries, restored_by_name } = data
  const state = stateOf(day)
  const isOwn = day.user_id === userId
  // 'admins' visibility: teammates see that a day was logged, not what was written.
  const hidden = streak.visibility === 'admins' && !isOwn && !isAdmin && entries.length === 0

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm text-muted-foreground break-words">{streak.title}</p>
        <h3 className="break-words text-lg font-semibold">{profile?.full_name || 'Unnamed member'}</h3>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Badge variant="outline">{formatPeriodDate(day.period_date)}</Badge>
          <Badge variant="outline" className={cn('text-xs', STREAK_DAY_STATE_STYLES[state])}>
            {STREAK_DAY_STATE_LABELS[state]}
          </Badge>
          <span className="text-xs text-muted-foreground">{day.timezone}</span>
        </div>
      </div>

      {day.status === 'completed' && day.completed_at && (
        <p className="text-sm text-muted-foreground">
          Logged at {format(new Date(day.completed_at), 'h:mm a, MMM d')}
          {day.completed_via === 'email' ? ' by email reply' : ' in the app'}.
        </p>
      )}

      {day.status === 'restored' && (
        <div className="rounded-md border border-sky-500/40 bg-sky-500/5 p-3 text-sm">
          <p className="flex items-center gap-2 font-medium">
            <History className="h-4 w-4" />
            Restored by {restored_by_name || 'an admin'}
            {day.restored_at && ` on ${format(new Date(day.restored_at), 'MMM d')}`}
          </p>
          {day.restore_reason && <p className="mt-1 break-words text-muted-foreground">{day.restore_reason}</p>}
        </div>
      )}

      <Separator />

      <div className="space-y-2">
        <p className="text-sm font-medium">Entries</p>
        {hidden ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <EyeOff className="h-4 w-4" />
            {day.status === 'completed' ? 'Logged. ' : ''}Entries in this streak are visible to admins only.
          </p>
        ) : entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">No entries for this day.</p>
        ) : (
          <ul className="space-y-2">
            {entries.map(e => (
              <li key={e.id} className="rounded-md border p-3">
                <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="tabular-nums">{format(new Date(e.created_at), 'h:mm a')}</span>
                  {e.source === 'email' && (
                    <Badge variant="outline" className="gap-1 text-xs">
                      <Mail className="h-3 w-3" /> Email
                    </Badge>
                  )}
                  {e.edited_at && <span>· edited</span>}
                </div>
                <RichTextView content={e.content} className="text-sm [&_p]:mb-1" />
              </li>
            ))}
          </ul>
        )}
      </div>

      {isAdmin && day.status === 'missed' && (
        <>
          <Separator />
          <div className="space-y-2">
            <p className="text-sm font-medium">Restore this day</p>
            <p className="text-xs text-muted-foreground">
              For system failures only, such as an outage or a reminder that never sent. The day will count toward
              the streak and counts are recalculated.
            </p>
            <Label htmlFor="restore-reason">
              Reason <span className="text-red-500">*</span>
            </Label>
            <Textarea
              id="restore-reason"
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="e.g. Reminder emails were down on this date"
              rows={3}
            />
            <Button
              className="w-full coarse:min-h-12"
              disabled={!reason.trim() || restoreDay.isPending}
              onClick={() => restoreDay.mutate({ dayId: day.id, reason: reason.trim() }, { onSuccess: () => setReason('') })}
            >
              {restoreDay.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RotateCcw className="mr-2 h-4 w-4" />}
              Restore day
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
