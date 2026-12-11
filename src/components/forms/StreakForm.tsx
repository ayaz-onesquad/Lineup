import { useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Loader2, Lock } from 'lucide-react'
import { useStreakMutations, useStreakPermissions } from '@/hooks/useStreaks'
import { useTenantUsers } from '@/hooks/useTenant'
import { useScrollToError } from '@/hooks/useScrollToError'
import { useAuthStore } from '@/stores'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { SearchableSelect, MultiSearchableSelect } from '@/components/ui/searchable-select'
import { RichTextEditor } from '@/components/shared/RichTextEditor'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { sanitizeRichText, isRichTextEmpty } from '@/lib/sanitize'
import {
  STREAK_DEFAULTS,
  STREAK_GRACE_OPTIONS,
  STREAK_REMINDER_TIME_OPTIONS,
  STREAK_THRESHOLD_OPTIONS,
  STREAK_VISIBILITY_OPTIONS,
} from '@/lib/streaks'
import type { StreakVisibility } from '@/types/database'

const todayLocal = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const formSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(255),
  description: z.string().optional(),
  member_user_ids: z.array(z.string()).min(1, 'Add at least one member'),
  default_reminder_time: z.string().min(1),
  grace_minutes: z.string().min(1),
  last_call_enabled: z.boolean(),
  min_entry_chars: z.coerce.number().int().min(0, 'Cannot be negative').max(5000, 'At most 5000'),
  visibility: z.enum(['members', 'admins']),
  team_threshold_pct: z.string().min(1),
  start_date: z
    .string()
    .min(1, 'Start date is required')
    .refine(v => v >= todayLocal(), 'The start date cannot be in the past'),
})

type FormValues = z.infer<typeof formSchema>

interface StreakFormProps {
  onSuccess?: () => void
}

export function StreakForm({ onSuccess }: StreakFormProps) {
  const navigate = useNavigate()
  const userId = useAuthStore(s => s.user?.id)
  const { isAdmin } = useStreakPermissions()
  const { createStreak } = useStreakMutations()
  const { data: tenantUsers } = useTenantUsers()

  // Internal team members only: never client users (spec 3.4).
  const memberOptions = useMemo(
    () =>
      (tenantUsers ?? [])
        .filter(tu => tu.role === 'org_admin' || tu.role === 'org_user')
        .map(tu => ({
          value: tu.user_id,
          label: tu.user_profiles?.full_name || 'Unnamed user',
          description: tu.user_id === userId ? 'You' : tu.role === 'org_admin' ? 'Admin' : 'Team member',
        })),
    [tenantUsers, userId]
  )

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      title: '',
      description: '',
      member_user_ids: userId ? [userId] : [],
      default_reminder_time: STREAK_DEFAULTS.default_reminder_time,
      grace_minutes: String(STREAK_DEFAULTS.grace_minutes),
      last_call_enabled: STREAK_DEFAULTS.last_call_enabled,
      min_entry_chars: STREAK_DEFAULTS.min_entry_chars,
      visibility: STREAK_DEFAULTS.visibility,
      team_threshold_pct: String(STREAK_DEFAULTS.team_threshold_pct),
      start_date: todayLocal(),
    },
  })
  useScrollToError(form.formState.errors)

  const onSubmit = async (values: FormValues) => {
    const description =
      values.description && !isRichTextEmpty(values.description)
        ? sanitizeRichText(values.description)
        : null

    // org_users may only create streaks for themselves (spec 3.5); the RPC
    // enforces the same rule.
    const members = isAdmin ? values.member_user_ids : userId ? [userId] : []

    const id = await createStreak.mutateAsync({
      p_title: values.title.trim(),
      p_description: description,
      p_member_user_ids: members,
      p_default_reminder_time: values.default_reminder_time,
      p_grace_minutes: Number(values.grace_minutes),
      p_last_call_enabled: values.last_call_enabled,
      p_min_entry_chars: values.min_entry_chars,
      p_visibility: values.visibility as StreakVisibility,
      p_team_threshold_pct: Number(values.team_threshold_pct),
      p_start_date: values.start_date,
    })
    onSuccess?.()
    navigate(`/streaks/${id}`)
  }

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">
        <FormField
          control={form.control}
          name="title"
          render={({ field }) => (
            <FormItem>
              <FormLabel required>Title</FormLabel>
              <FormControl>
                <Input {...field} placeholder="Daily DriveCommand work" className="coarse:h-12" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="description"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Description</FormLabel>
              <FormControl>
                <RichTextEditor content={field.value ?? ''} onChange={field.onChange} />
              </FormControl>
              <FormDescription>What should people write about each day?</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="member_user_ids"
          render={({ field }) => (
            <FormItem>
              <FormLabel required>Members</FormLabel>
              <FormControl>
                {isAdmin ? (
                  <MultiSearchableSelect
                    options={memberOptions}
                    value={field.value}
                    onValueChange={field.onChange}
                    placeholder="Choose team members..."
                    searchPlaceholder="Search team members..."
                    aria-label="Members"
                    error={!!form.formState.errors.member_user_ids}
                  />
                ) : (
                  <div className="flex min-h-10 items-center gap-2 rounded-md border bg-muted px-3 py-2 text-sm text-muted-foreground coarse:min-h-12">
                    <Lock className="h-3.5 w-3.5 shrink-0" />
                    Just you. Ask an admin to create a team streak.
                  </div>
                )}
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField
            control={form.control}
            name="default_reminder_time"
            render={({ field }) => (
              <FormItem>
                <FormLabel required>Reminder time</FormLabel>
                <FormControl>
                  <SearchableSelect
                    options={STREAK_REMINDER_TIME_OPTIONS}
                    value={field.value}
                    onValueChange={v => field.onChange(v || STREAK_DEFAULTS.default_reminder_time)}
                    placeholder="8:00 PM"
                    aria-label="Reminder time"
                  />
                </FormControl>
                <FormDescription>In each member’s own timezone. Members can change theirs.</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="grace_minutes"
            render={({ field }) => (
              <FormItem>
                <FormLabel required>Grace period</FormLabel>
                <FormControl>
                  <SearchableSelect
                    options={STREAK_GRACE_OPTIONS}
                    value={field.value}
                    onValueChange={v => field.onChange(v || String(STREAK_DEFAULTS.grace_minutes))}
                    aria-label="Grace period"
                  />
                </FormControl>
                <FormDescription>How long after midnight yesterday can still be logged.</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="visibility"
            render={({ field }) => (
              <FormItem>
                <FormLabel required>Who can read entries</FormLabel>
                <FormControl>
                  <SearchableSelect
                    options={STREAK_VISIBILITY_OPTIONS}
                    value={field.value}
                    onValueChange={v => field.onChange(v || STREAK_DEFAULTS.visibility)}
                    aria-label="Visibility"
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="team_threshold_pct"
            render={({ field }) => (
              <FormItem>
                <FormLabel required>Team streak counts a day when</FormLabel>
                <FormControl>
                  <SearchableSelect
                    options={STREAK_THRESHOLD_OPTIONS}
                    value={field.value}
                    onValueChange={v => field.onChange(v || String(STREAK_DEFAULTS.team_threshold_pct))}
                    aria-label="Team threshold"
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="min_entry_chars"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Minimum note length</FormLabel>
                <FormControl>
                  <Input type="number" min={0} max={5000} inputMode="numeric" {...field} className="coarse:h-12" />
                </FormControl>
                <FormDescription>Characters of plain text. 0 means no minimum.</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="start_date"
            render={({ field }) => (
              <FormItem>
                <FormLabel required>Start date</FormLabel>
                <FormControl>
                  <Input type="date" min={todayLocal()} {...field} className="coarse:h-12" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        <FormField
          control={form.control}
          name="last_call_enabled"
          render={({ field }) => (
            <FormItem className="flex items-center justify-between gap-4 rounded-md border p-3">
              <div className="space-y-0.5">
                <FormLabel>Last-call reminder</FormLabel>
                <FormDescription>Email at the end of the day if a member has not logged yet.</FormDescription>
              </div>
              <FormControl>
                <Switch checked={field.value} onCheckedChange={field.onChange} aria-label="Last-call reminder" />
              </FormControl>
            </FormItem>
          )}
        />

        <div className="flex justify-end">
          <Button type="submit" disabled={createStreak.isPending} className="w-full sm:w-auto coarse:h-12">
            {createStreak.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Create streak
          </Button>
        </div>
      </form>
    </Form>
  )
}
