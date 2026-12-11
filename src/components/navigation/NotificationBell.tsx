import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { formatDistanceToNow } from 'date-fns'
import { Bell, CheckCheck, Flame, Hand, Trophy } from 'lucide-react'
import { useUserNotifications } from '@/hooks/useUserNotifications'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import type { UserNotification, UserNotificationType } from '@/types/database'

const ICONS: Record<UserNotificationType, typeof Bell> = {
  streak_reminder: Flame,
  streak_last_call: Flame,
  streak_nudge: Hand,
  streak_milestone: Trophy,
  streak_team_milestone: Trophy,
}

/**
 * In-app notification bell (top bar). Nudges, milestones and, from Phase 6,
 * reminders arrive here. Clicking one marks it read and follows its link.
 */
export function NotificationBell() {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const { notifications, unreadCount, markRead, markAllRead, isLoading } = useUserNotifications()

  const openNotification = (n: UserNotification) => {
    if (!n.read_at) markRead.mutate(n.id)
    setOpen(false)
    // Links are written by our own database functions; only follow in-app paths.
    if (n.link && n.link.startsWith('/') && !n.link.startsWith('//')) navigate(n.link)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative shrink-0 coarse:h-11 coarse:w-11"
          aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : 'Notifications'}
        >
          <Bell className="h-5 w-5" />
          {unreadCount > 0 && (
            <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-semibold leading-none text-white tabular-nums">
              {unreadCount > 9 ? '9+' : unreadCount}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,calc(100vw-1rem))] p-0">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <p className="text-sm font-semibold">Notifications</p>
          {unreadCount > 0 && (
            <Button variant="ghost" size="sm" onClick={() => markAllRead.mutate()} className="h-8 coarse:min-h-11">
              <CheckCheck className="mr-1 h-4 w-4" />
              Mark all read
            </Button>
          )}
        </div>
        {isLoading ? (
          <p className="p-4 text-sm text-muted-foreground">Loading…</p>
        ) : notifications.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">You are all caught up.</p>
        ) : (
          <ScrollArea className="max-h-[60vh]">
            <ul className="divide-y">
              {notifications.map(n => {
                const Icon = ICONS[n.type] ?? Bell
                return (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => openNotification(n)}
                      className={cn(
                        'flex w-full gap-3 px-3 py-3 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none',
                        !n.read_at && 'bg-primary/5'
                      )}
                    >
                      <Icon
                        className={cn(
                          'mt-0.5 h-4 w-4 shrink-0',
                          n.type.includes('milestone') ? 'text-amber-500' : 'text-orange-500'
                        )}
                      />
                      <span className="min-w-0 flex-1">
                        <span className={cn('block break-words text-sm', !n.read_at && 'font-semibold')}>
                          {n.title}
                        </span>
                        {n.body && <span className="block break-words text-xs text-muted-foreground">{n.body}</span>}
                        <span className="block text-xs text-muted-foreground">
                          {formatDistanceToNow(new Date(n.created_at), { addSuffix: true })}
                        </span>
                      </span>
                      {!n.read_at && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="Unread" />}
                    </button>
                  </li>
                )
              })}
            </ul>
          </ScrollArea>
        )}
      </PopoverContent>
    </Popover>
  )
}
