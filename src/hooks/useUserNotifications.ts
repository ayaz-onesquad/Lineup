import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { userNotificationsApi } from '@/services/api/userNotifications'
import { useAuthStore, useTenantStore } from '@/stores'
import type { UserNotification } from '@/types/database'

export const userNotificationKeys = {
  all: ['user-notifications'] as const,
  list: (tenantId: string | undefined, userId: string | undefined) =>
    [...userNotificationKeys.all, 'list', { tenantId, userId }] as const,
}

/** The caller's notification feed in the current tenant (polled every minute). */
export function useUserNotifications() {
  const tenantId = useTenantStore(s => s.currentTenant?.id)
  const userId = useAuthStore(s => s.user?.id)
  const queryClient = useQueryClient()
  const key = userNotificationKeys.list(tenantId, userId)

  const query = useQuery({
    queryKey: key,
    queryFn: () => userNotificationsApi.list(tenantId!),
    enabled: !!tenantId && !!userId,
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
  })

  const setRead = (match: (n: UserNotification) => boolean) => {
    const previous = queryClient.getQueryData<UserNotification[]>(key)
    const now = new Date().toISOString()
    queryClient.setQueryData<UserNotification[]>(key, old =>
      old?.map(n => (match(n) && !n.read_at ? { ...n, read_at: now } : n))
    )
    return { previous }
  }

  const markRead = useMutation({
    mutationFn: (id: string) => userNotificationsApi.markRead(id),
    onMutate: id => setRead(n => n.id === id),
    onError: (_e, _id, ctx) => queryClient.setQueryData(key, ctx?.previous),
    onSettled: () => queryClient.invalidateQueries({ queryKey: userNotificationKeys.all }),
  })

  const markAllRead = useMutation({
    mutationFn: () => userNotificationsApi.markAllRead(),
    onMutate: () => setRead(() => true),
    onError: (_e, _v, ctx) => queryClient.setQueryData(key, ctx?.previous),
    onSettled: () => queryClient.invalidateQueries({ queryKey: userNotificationKeys.all }),
  })

  const notifications = query.data ?? []
  return {
    ...query,
    notifications,
    unreadCount: notifications.filter(n => !n.read_at).length,
    markRead,
    markAllRead,
  }
}
