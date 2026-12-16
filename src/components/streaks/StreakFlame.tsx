import { Flame } from 'lucide-react'
import { cn } from '@/lib/utils'
import { STREAK_GRADIENT } from '@/lib/streaks'
import { useStreakCountUp } from '@/hooks/useStreakCountUp'

/**
 * The bright streak look (feedback FB-002): a flame bubble and a big day
 * number. Motion is subtle: the flame pops in and the number counts up once,
 * about a second, and neither moves when the user prefers reduced motion.
 */

const BUBBLE_SIZES = {
  sm: { box: 'h-12 w-12', icon: 'h-3.5 w-3.5', num: 'text-lg' },
  md: { box: 'h-14 w-14', icon: 'h-7 w-7', num: '' },
  lg: { box: 'h-20 w-20', icon: 'h-10 w-10', num: '' },
} as const

/**
 * Round flame badge. `sm` shows the number inside (dashboard rows); `md` and
 * `lg` show only the flame (heroes put the number beside it).
 */
export function FlameBubble({
  value,
  size = 'md',
  lit = true,
  pop = false,
  className,
}: {
  value?: number
  size?: keyof typeof BUBBLE_SIZES
  lit?: boolean
  pop?: boolean
  className?: string
}) {
  const s = BUBBLE_SIZES[size]
  return (
    <div
      className={cn(
        'relative flex shrink-0 flex-col items-center justify-center rounded-full',
        s.box,
        lit
          ? cn(STREAK_GRADIENT, 'text-white shadow-lg shadow-orange-500/30')
          : 'bg-muted text-muted-foreground ring-1 ring-inset ring-border',
        pop && 'motion-safe:animate-flame-pop',
        className
      )}
    >
      <Flame className={cn(s.icon, lit && 'fill-white/90')} aria-hidden />
      {size === 'sm' && value !== undefined && (
        <span className={cn('font-extrabold leading-none tabular-nums', s.num)}>{value}</span>
      )}
    </div>
  )
}

/** Big flame and day number for heroes: "🔥 12 DAY STREAK". */
export function StreakHeroNumber({
  value,
  label,
  animate = false,
  from,
  onDark = false,
  className,
}: {
  value: number
  label: string
  animate?: boolean
  from?: number
  /** White text for use on the flame gradient */
  onDark?: boolean
  className?: string
}) {
  const shown = useStreakCountUp(value, animate, from)
  return (
    <div className={cn('flex items-center gap-4', className)}>
      <FlameBubble size="lg" pop={animate} className={onDark ? 'bg-none bg-white/20 shadow-none ring-2 ring-white/40' : undefined} />
      <div className="min-w-0">
        <p
          className={cn(
            'text-6xl font-black leading-none tracking-tight tabular-nums',
            onDark ? 'text-white' : 'bg-gradient-to-br from-amber-500 via-orange-600 to-rose-600 bg-clip-text text-transparent'
          )}
          aria-label={`${value} ${label}`}
        >
          {shown}
        </p>
        <p
          className={cn(
            'mt-1 text-xs font-bold uppercase tracking-[0.15em]',
            onDark ? 'text-orange-50' : 'text-orange-700 dark:text-orange-300'
          )}
        >
          {label}
        </p>
      </div>
    </div>
  )
}

/** Thin progress bar for "2 of 3 logged". */
export function TeamProgress({ logged, total, onDark = false }: { logged: number; total: number; onDark?: boolean }) {
  const pct = total > 0 ? Math.round((logged / total) * 100) : 0
  return (
    <div
      className={cn('h-2 w-full overflow-hidden rounded-full', onDark ? 'bg-white/25' : 'bg-orange-500/15')}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={logged}
      aria-label={`${logged} of ${total} logged`}
    >
      <div
        className={cn('h-full rounded-full transition-[width] duration-700', onDark ? 'bg-white' : STREAK_GRADIENT)}
        style={{ width: `${pct}%` }}
      />
    </div>
  )
}
