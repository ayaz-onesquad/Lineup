import { useEffect, useRef, useState } from 'react'
import { format } from 'date-fns'
import { Flame, Loader2, Lock, Mail, Pencil, Trash2, Trophy } from 'lucide-react'
import { useMyStreakCheckIns, useNow, useStreakEntryMutations } from '@/hooks/useStreaks'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { RichTextEditor, RichTextView } from '@/components/shared/RichTextEditor'
import { sanitizeRichText } from '@/lib/sanitize'
import { cn } from '@/lib/utils'
import {
  dayCount,
  defaultLogDay,
  formatPeriodDate,
  isDayWindowOpen,
  streakPlainText,
  streakEntryTooLong,
  timeLeft,
} from '@/lib/streaks'
import type { StreakCheckIn, StreakDay, StreakEntry, StreakLogEntryResult } from '@/types/database'

interface StreakLogDialogProps {
  streakId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /** File under this day if it is still open (deep links from reminder emails). */
  initialDayId?: string | null
}

/**
 * The daily check-in (spec 3.7, 3.15 item 2): which day the note files under
 * and the time until it closes, the rich text editor, a length counter when
 * the streak has a minimum, and the day's earlier notes with edit and delete
 * until the day closes.
 */
export function StreakLogDialog({ streakId, open, onOpenChange, initialDayId }: StreakLogDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        {open && streakId && (
          <LogDialogBody streakId={streakId} initialDayId={initialDayId} onClose={() => onOpenChange(false)} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function LogDialogBody({
  streakId,
  initialDayId,
  onClose,
}: {
  streakId: string
  initialDayId?: string | null
  onClose: () => void
}) {
  const { data: checkIns, isLoading } = useMyStreakCheckIns()
  const checkIn = checkIns?.find(c => c.streak.id === streakId)
  const now = useNow(15_000)
  const [success, setSuccess] = useState<StreakLogEntryResult | null>(null)

  if (isLoading) {
    return (
      <div className="space-y-3">
        <DialogHeader>
          <DialogTitle>Log today</DialogTitle>
          <DialogDescription>Loading your streak…</DialogDescription>
        </DialogHeader>
        <Skeleton className="h-32 w-full" />
      </div>
    )
  }

  if (!checkIn) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Nothing to log</DialogTitle>
          <DialogDescription>
            You are not an active member of this streak, or it is paused or archived.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={onClose}>Close</Button>
        </DialogFooter>
      </>
    )
  }

  if (success) {
    return <LogSuccess checkIn={checkIn} result={success} onAnother={() => setSuccess(null)} onClose={onClose} />
  }

  return (
    <LogForm checkIn={checkIn} now={now} initialDayId={initialDayId} onLogged={setSuccess} />
  )
}

function LogForm({
  checkIn,
  now,
  initialDayId,
  onLogged,
}: {
  checkIn: StreakCheckIn
  now: Date
  initialDayId?: string | null
  onLogged: (result: StreakLogEntryResult) => void
}) {
  const { streak } = checkIn
  const { logEntry } = useStreakEntryMutations()
  const days = checkIn.openDays.filter(d => isDayWindowOpen(d, now))

  const [chosenDayId, setChosenDayId] = useState<string | null>(() =>
    initialDayId && days.some(d => d.id === initialDayId) ? initialDayId : null
  )
  // Follow the attribution rule unless the user picked a day; fall back when
  // the picked day closes while the dialog is open.
  const day: StreakDay | undefined = days.find(d => d.id === chosenDayId) ?? defaultLogDay(days)

  const [content, setContent] = useState('')
  const [editorKey, setEditorKey] = useState(0)
  const length = streakPlainText(content).length
  const min = streak.min_entry_chars
  const tooShort = length === 0 || length < min
  const tooLong = streakEntryTooLong(content)
  const dayEntries = day ? checkIn.entries.filter(e => e.streak_day_id === day.id) : []
  const inGrace = !!day && now.getTime() >= new Date(day.due_at).getTime()

  const submit = () => {
    if (tooShort || tooLong || logEntry.isPending) return
    logEntry.mutate(
      { streakId: streak.id, content: sanitizeRichText(content), dayId: day?.id ?? null },
      {
        onSuccess: result => {
          setContent('')
          setEditorKey(k => k + 1)
          onLogged(result)
        },
      }
    )
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-start gap-2 pr-6">
          <Flame className="mt-0.5 h-5 w-5 shrink-0 text-orange-500" />
          <span className="break-words">{streak.title}</span>
        </DialogTitle>
        <DialogDescription className={cn(inGrace && 'font-medium text-red-600 dark:text-red-400')}>
          {day
            ? `Logging for ${formatPeriodDate(day.period_date)} · closes in ${timeLeft(day.closes_at, now)}`
            : 'Logging for today'}
          {inGrace && ' (grace period)'}
        </DialogDescription>
      </DialogHeader>

      {days.length > 1 && (
        <div role="radiogroup" aria-label="Day to log for" className="flex flex-wrap gap-2">
          {days.map(d => {
            const selected = d.id === day?.id
            const grace = now.getTime() >= new Date(d.due_at).getTime()
            return (
              <Button
                key={d.id}
                type="button"
                role="radio"
                aria-checked={selected}
                variant={selected ? 'default' : 'outline'}
                className="flex-1 coarse:min-h-11 sm:flex-none"
                onClick={() => setChosenDayId(d.id)}
              >
                {formatPeriodDate(d.period_date)}
                <span className="ml-1 text-xs opacity-80">
                  {grace ? '(yesterday, in grace)' : '(today)'}
                  {d.status !== 'open' && ' ✓'}
                </span>
              </Button>
            )
          })}
        </div>
      )}

      {dayEntries.length > 0 && day && (
        <div className="space-y-2">
          <p className="text-sm font-medium">
            Already logged ({dayEntries.length})
          </p>
          <ul className="space-y-2">
            {dayEntries.map(entry => (
              <EntryItem key={entry.id} entry={entry} streakId={streak.id} min={min} locked={!isDayWindowOpen(day, now)} />
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-1">
        <p className="text-sm font-medium">
          {dayEntries.length > 0 ? 'Add another note' : 'What did you do today?'}
        </p>
        <RichTextEditor
          key={editorKey}
          content=""
          onChange={setContent}
          placeholder="A few lines on what you got done…"
          minHeight="120px"
        />
        <div className="flex justify-between text-xs text-muted-foreground">
          <span className={cn(tooLong && 'font-medium text-destructive')}>
            {tooLong ? 'This note is too long to save. Shorten it or split it into two notes.' : min > 0 ? `At least ${min} characters` : ''}
          </span>
          {min > 0 && (
            <span className={cn('tabular-nums', length >= min ? 'text-green-600 dark:text-green-400' : '')}>
              {length} / {min}
            </span>
          )}
        </div>
      </div>

      <DialogFooter>
        <Button onClick={submit} disabled={tooShort || tooLong || logEntry.isPending} className="w-full coarse:min-h-12 sm:w-auto">
          {logEntry.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {dayEntries.length > 0 ? 'Add note' : 'Log it'}
        </Button>
      </DialogFooter>
    </>
  )
}

function EntryItem({
  entry,
  streakId,
  min,
  locked,
}: {
  entry: StreakEntry
  streakId: string
  min: number
  locked: boolean
}) {
  const { updateEntry, deleteEntry } = useStreakEntryMutations()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(entry.content)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const pending = entry.id.startsWith('optimistic-')
  const draftLength = streakPlainText(draft).length
  const draftTooLong = streakEntryTooLong(draft)

  return (
    <li className="rounded-md border p-3">
      <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="tabular-nums">{format(new Date(entry.created_at), 'h:mm a')}</span>
        {entry.source === 'email' && (
          <Badge variant="outline" className="gap-1 text-xs">
            <Mail className="h-3 w-3" /> Email
          </Badge>
        )}
        {entry.edited_at && <span>· edited</span>}
        {locked && (
          <span className="flex items-center gap-1">
            <Lock className="h-3 w-3" /> Locked
          </span>
        )}
        {!locked && !editing && !pending && (
          <span className="ml-auto flex gap-1">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 coarse:h-11 coarse:w-11"
              aria-label="Edit entry"
              onClick={() => {
                setDraft(entry.content)
                setEditing(true)
              }}
            >
              <Pencil className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-destructive coarse:h-11 coarse:w-11"
              aria-label="Delete entry"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </span>
        )}
      </div>

      {editing ? (
        <div className="space-y-2">
          <RichTextEditor content={entry.content} onChange={setDraft} minHeight="80px" />
          {draftTooLong && (
            <p className="text-xs font-medium text-destructive">This note is too long to save. Shorten it.</p>
          )}
          {min > 0 && (
            <p className="text-right text-xs tabular-nums text-muted-foreground">
              {draftLength} / {min}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={draftLength === 0 || draftLength < min || draftTooLong || updateEntry.isPending}
              onClick={() =>
                updateEntry.mutate(
                  { streakId, entryId: entry.id, content: sanitizeRichText(draft) },
                  { onSuccess: () => setEditing(false) }
                )
              }
            >
              Save
            </Button>
          </div>
        </div>
      ) : (
        <RichTextView content={entry.content} className={cn('text-sm [&_p]:mb-1', pending && 'opacity-60')} />
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this entry?</AlertDialogTitle>
            <AlertDialogDescription>
              If it is the only note for this day, the day goes back to not logged.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleteEntry.mutate({ streakId, entryId: entry.id })}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  )
}

function LogSuccess({
  checkIn,
  result,
  onAnother,
  onClose,
}: {
  checkIn: StreakCheckIn
  result: StreakLogEntryResult
  onAnother: () => void
  onClose: () => void
}) {
  const { markCelebrated } = useStreakEntryMutations()
  const milestones = result.uncelebrated_milestones
  const top = milestones.length ? Math.max(...milestones.map(m => m.value)) : null

  // Seen now: mark them once so the app does not celebrate them again later.
  const marked = useRef(false)
  const { mutate: markSeen } = markCelebrated
  useEffect(() => {
    if (marked.current || milestones.length === 0) return
    marked.current = true
    markSeen(milestones.map(m => m.id))
  }, [milestones, markSeen])

  const { logged, total } = checkIn.streak.today

  return (
    <>
      <DialogHeader className="items-center text-center">
        <div
          className={cn(
            'mb-2 flex h-16 w-16 items-center justify-center rounded-full',
            top ? 'bg-amber-500/15' : 'bg-orange-500/15'
          )}
        >
          {top ? <Trophy className="h-8 w-8 text-amber-500" /> : <Flame className="h-8 w-8 text-orange-500" />}
        </div>
        <DialogTitle className="text-2xl">
          {top ? `${dayCount(top)} milestone!` : `${dayCount(result.current_count)} streak`}
        </DialogTitle>
        <DialogDescription>
          Logged for {formatPeriodDate(result.period_date)}.{' '}
          {top
            ? `Your streak is ${dayCount(result.current_count)}. That badge is yours to keep.`
            : `Best: ${dayCount(result.best_count)}.`}
        </DialogDescription>
      </DialogHeader>
      {total > 1 && (
        <p className="text-center text-sm text-muted-foreground">
          Team today: {logged} of {total} logged
        </p>
      )}
      <DialogFooter className="gap-2 sm:justify-center">
        <Button variant="outline" onClick={onAnother} className="coarse:min-h-12">
          Add another note
        </Button>
        <Button onClick={onClose} className="coarse:min-h-12">
          Done
        </Button>
      </DialogFooter>
    </>
  )
}
