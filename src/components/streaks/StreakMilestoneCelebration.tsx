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
import { dayCount, STREAK_GRADIENT } from '@/lib/streaks'
import { cn } from '@/lib/utils'
import { StreakHeroNumber } from './StreakFlame'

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
        <DialogHeader className="items-center space-y-0 pt-4 text-center">
          <StreakHeroNumber value={top.milestone_value} label="days in a row" animate from={0} className="justify-center" />
          <DialogTitle className="mt-5 text-2xl font-black motion-safe:animate-rise-in">
            {dayCount(top.milestone_value)} milestone
          </DialogTitle>
          <DialogDescription className="mt-1 break-words motion-safe:animate-rise-in">
            You reached {dayCount(top.milestone_value)} in a row on “{top.streak_title}”.
          </DialogDescription>
        </DialogHeader>
        <div className="mx-auto flex items-center gap-2 rounded-full bg-amber-500/15 px-4 py-2 text-sm font-semibold text-amber-700 motion-safe:animate-rise-in dark:text-amber-300">
          <Trophy className="h-4 w-4" />
          Badge unlocked. It is yours to keep.
        </div>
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
          <Button
            onClick={() => markCelebrated.mutate(milestones.map(m => m.id))}
            className={cn('border-0 font-bold text-white hover:opacity-90 coarse:min-h-12', STREAK_GRADIENT)}
          >
            Keep it going
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
