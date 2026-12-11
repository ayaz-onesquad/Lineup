import { supabase } from '@/services/supabase'
import type { UserNotification } from '@/types/database'

/**
 * In-app notification feed (the bell). Rows are written by database functions
 * (nudges, milestones, reminders); users read their own and mark them read.
 */
export const userNotificationsApi = {
  list: async (tenantId: string, limit = 30): Promise<UserNotification[]> => {
    const { data, error } = await supabase
      .from('user_notifications')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .limit(limit)
    if (error) throw new Error(error.message)
    return (data ?? []) as UserNotification[]
  },

  markRead: async (id: string): Promise<void> => {
    const { error } = await supabase
      .from('user_notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', id)
      .is('read_at', null)
    if (error) throw new Error(error.message)
  },

  markAllRead: async (): Promise<number> => {
    const { data, error } = await supabase.rpc('mark_all_notifications_read')
    if (error) throw new Error(error.message)
    return (data as number) ?? 0
  },
}
