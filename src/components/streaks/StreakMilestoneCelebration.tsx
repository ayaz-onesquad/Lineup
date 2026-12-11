import { Trophy } from 'lucide-react'
import { useMilestonesToCelebrate, useStreakEntryMutations, useStreakPermissions } from '@/hooks/useStreaks'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { dayCount } from '@/lib/streaks'

/**
 * Celebrates milestones the member earned but has not seen yet (spec 3.10),
 * the next time they open the app: for example a reply by email that reached
 * 7 days. Milestones earned in the log dialog are celebrated there instead.
 */
export function StreakMilestoneCelebration() {
  const perms = useStreakPermissions()
  const { data: milestones } = useMilestonesToCelebrate(perms.isInternal)
  const { markCelebrated } = useStreakEntryMutations()

  if (!perms.isInternal || !milestones?.length) return null

  const top = milestones.reduce((a, b) => (b.milestone_value > a.milestone_value ? b : a))
  const others = milestones.filter(m => m.id !== top.id)

  return (
    <Dialog open onOpenChange={open => !open && markCelebrated.mutate(milestones.map(m => m.id))}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="items-center text-center">
          <div className="mb-2 flex h-16 w-16 items-center justify-center rounded-full bg-amber-500/15">
            <Trophy className="h-8 w-8 text-amber-500" />
          </div>
          <DialogTitle className="text-2xl">{dayCount(top.milestone_value)} milestone!</DialogTitle>
          <DialogDescription className="break-words">
            You reached {dayCount(top.milestone_value)} in a row on “{top.streak_title}”. That badge is yours to keep.
          </DialogDescription>
        </DialogHeader>
        {others.length > 0 && (
          <ul className="space-y-1 text-center text-sm text-muted-foreground">
            {others.map(m => (
              <li key={m.id} className="break-words">
                Also: {dayCount(m.milestone_value)} on “{m.streak_title}”
              </li>
            ))}
          </ul>
        )}
        <DialogFooter className="sm:justify-center">
          <Button onClick={() => markCelebrated.mutate(milestones.map(m => m.id))} className="coarse:min-h-12">
            Keep it going
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
