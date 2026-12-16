import { useEffect, useRef, useState } from 'react'
import { format } from 'date-fns'
import { AlertTriangle, Loader2, Lock, Mail, PartyPopper, Pencil, Trash2, Trophy } from 'lucide-react'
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
  STREAK_GRADIENT,
} from '@/lib/streaks'
import type { StreakCheckIn, StreakDay, StreakEntry, StreakLogEntryResult } from '@/types/database'
import { FlameBubble, StreakHeroNumber, TeamProgress } from './StreakFlame'

interface LoggedResult {
  result: StreakLogEntryResult
  /** True when this note completed the day (the count went up) */
  firstOfDay: boolean
}

const ON_GRADIENT_BUBBLE = 'bg-none bg-white/20 shadow-none ring-2 ring-white/40'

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
      <DialogContent className="max-h-[90dvh] overflow-y-auto pt-12 sm:max-w-xl">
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
  const [success, setSuccess] = useState<LoggedResult | null>(null)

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
    return <LogSuccess checkIn={checkIn} logged={success} onAnother={() => setSuccess(null)} onClose={onClose} />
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
  onLogged: (logged: LoggedResult) => void
}) {
  const { streak, member } = checkIn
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
  const dayDone = !!day && day.status !== 'open'

  const submit = () => {
    if (tooShort || tooLong || logEntry.isPending) return
    logEntry.mutate(
      { streakId: streak.id, content: sanitizeRichText(content), dayId: day?.id ?? null },
      {
        onSuccess: result => {
          setContent('')
          setEditorKey(k => k + 1)
          onLogged({ result, firstOfDay: dayEntries.length === 0 })
        },
      }
    )
  }

  return (
    <>
      <DialogHeader className={cn('space-y-0 rounded-xl p-4 text-left text-white sm:p-5', STREAK_GRADIENT)}>
        <div className="flex items-center gap-3">
          <FlameBubble size="md" className={ON_GRADIENT_BUBBLE} />
          <div className="min-w-0">
            <p className="line-clamp-2 break-words text-sm font-semibold text-orange-50" title={streak.title}>{streak.title}</p>
            <DialogTitle className="text-2xl font-black leading-tight text-white sm:text-3xl">
              {dayDone ? `Day ${member.current_count} is in` : `Day ${member.current_count + 1}`}
            </DialogTitle>
          </div>
        </div>
        <DialogDescription className="mt-3 flex flex-wrap items-center gap-2 text-sm text-orange-50">
          <span>
            {day
              ? `Logging for ${formatPeriodDate(day.period_date)} · closes in ${timeLeft(day.closes_at, now)}`
              : 'Logging for today'}
          </span>
          {inGrace && (
            <span className="inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-0.5 text-xs font-semibold text-white">
              <AlertTriangle className="h-3 w-3" /> Grace period
            </span>
          )}
        </DialogDescription>
        {streak.today.total > 1 && (
          <div className="mt-3 space-y-1.5">
            <TeamProgress logged={streak.today.logged} total={streak.today.total} onDark />
            <p className="text-xs font-medium text-orange-50">
              Team today: {streak.today.logged} of {streak.today.total} logged
            </p>
          </div>
        )}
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
          {dayEntries.length > 0 ? 'Add another note' : 'What did you get done today?'}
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
        <Button
          onClick={submit}
          disabled={tooShort || tooLong || logEntry.isPending}
          className={cn('w-full border-0 font-bold text-white hover:opacity-90 coarse:min-h-12 sm:w-auto', STREAK_GRADIENT)}
        >
          {logEntry.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {dayEntries.length > 0 ? 'Add note' : `Log Day ${member.current_count + 1}`}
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
  logged,
  onAnother,
  onClose,
}: {
  checkIn: StreakCheckIn
  logged: LoggedResult
  onAnother: () => void
  onClose: () => void
}) {
  const { result, firstOfDay } = logged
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

  const { logged: teamLogged, total } = checkIn.streak.today
  const wholeTeam = total > 1 && teamLogged >= total
  const count = result.current_count

  return (
    <>
      <DialogHeader className="items-center space-y-0 text-center">
        <StreakHeroNumber
          value={count}
          label="day streak"
          animate={firstOfDay}
          className="justify-center"
        />
        <DialogTitle className="mt-5 text-2xl font-black motion-safe:animate-rise-in">
          {top ? `${dayCount(top)} milestone` : firstOfDay ? `Day ${count} done` : 'Note added'}
        </DialogTitle>
        <DialogDescription className="mt-1 motion-safe:animate-rise-in">
          Logged for {formatPeriodDate(result.period_date)}. Best: {dayCount(result.best_count)}.
        </DialogDescription>
      </DialogHeader>

      {top && (
        <div className="mx-auto flex items-center gap-2 rounded-full bg-amber-500/15 px-4 py-2 text-sm font-semibold text-amber-700 motion-safe:animate-rise-in dark:text-amber-300">
          <Trophy className="h-4 w-4" />
          Badge unlocked. It is yours to keep.
        </div>
      )}

      {total > 1 && (
        <div className="space-y-2 rounded-xl border border-orange-500/20 bg-orange-500/5 p-4 motion-safe:animate-rise-in">
          {wholeTeam ? (
            <p className="flex items-center gap-2 text-sm font-semibold text-orange-700 dark:text-orange-300">
              <PartyPopper className="h-4 w-4 shrink-0" />
              The whole team logged today. Everyone gets the day&apos;s summary by email.
            </p>
          ) : (
            <p className="text-sm font-medium">
              Team today: {teamLogged} of {total} logged
            </p>
          )}
          <TeamProgress logged={teamLogged} total={total} />
        </div>
      )}

      <DialogFooter className="gap-2 sm:justify-center">
        <Button variant="outline" onClick={onAnother} className="coarse:min-h-12">
          Add another note
        </Button>
        <Button
          onClick={onClose}
          className={cn('border-0 font-bold text-white hover:opacity-90 coarse:min-h-12', STREAK_GRADIENT)}
        >
          Keep it going
        </Button>
      </DialogFooter>
    </>
  )
}
