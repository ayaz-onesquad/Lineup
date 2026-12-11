import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Archive, Eye, Flame, MoreVertical, Pause, Play, Plus, Users } from 'lucide-react'
import { useStreaks, useStreakMutations, useStreakPermissions } from '@/hooks/useStreaks'
import { useUIStore } from '@/stores'
import { PageShell } from '@/components/layouts/PageShell'
import { DataGrid, type DataGridColumn } from '@/components/ui/data-grid'
import { GridToolbar, GridSearch, GridFilterSelect } from '@/components/shared/GridToolbar'
import { TruncatedCell } from '@/components/shared/TruncatedCell'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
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
import { cn } from '@/lib/utils'
import {
  STREAK_STATUS_OPTIONS,
  STREAK_STATUS_STYLES,
  STREAK_VISIBILITY_OPTIONS,
  formatReminderTime,
  streakCode,
  streakStatusLabel,
  streakVisibilityLabel,
} from '@/lib/streaks'
import type { StreakWithSummary } from '@/types/database'

function memberNames(streak: StreakWithSummary): string {
  return streak.members.map(m => m.profile?.full_name || 'Unnamed').join(', ')
}

export function StreaksPage() {
  const navigate = useNavigate()
  const { data: streaks, isLoading, error, refetch } = useStreaks()
  const { setStatus } = useStreakMutations()
  const { canCreate, canChangeStatus } = useStreakPermissions()
  const { openCreateModal, openDetailPanel } = useUIStore()

  const [search, setSearch] = useState('')
  // Empty = everything except archived (archived streaks are hidden by default).
  const [statusFilter, setStatusFilter] = useState('')
  const [visibilityFilter, setVisibilityFilter] = useState('')
  const [toArchive, setToArchive] = useState<StreakWithSummary | null>(null)

  const hasActiveFilters = !!search || !!statusFilter || !!visibilityFilter
  const clearFilters = () => {
    setSearch('')
    setStatusFilter('')
    setVisibilityFilter('')
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (streaks ?? []).filter(s => {
      if (statusFilter ? s.status !== statusFilter : s.status === 'archived') return false
      if (visibilityFilter && s.visibility !== visibilityFilter) return false
      if (!q) return true
      return s.title.toLowerCase().includes(q) || memberNames(s).toLowerCase().includes(q)
    })
  }, [streaks, search, statusFilter, visibilityFilter])

  const archivedCount = (streaks ?? []).filter(s => s.status === 'archived').length

  const columns = useMemo<DataGridColumn<StreakWithSummary>[]>(
    () => [
      {
        id: 'display_id',
        header: 'ID',
        hideOnMobile: true,
        hideable: false,
        width: '100px',
        accessor: row => row.display_id ?? 0,
        exportValue: row => streakCode(row.display_id),
        cell: row => (
          <Badge variant="outline" className="font-mono text-xs">
            {streakCode(row.display_id)}
          </Badge>
        ),
      },
      {
        id: 'title',
        header: 'Streak',
        priority: 'primary',
        hideable: false,
        minWidth: '220px',
        accessor: row => row.title,
        cell: row => (
          <div className="flex min-w-0 items-center gap-2">
            <Flame className="h-3.5 w-3.5 shrink-0 text-orange-500" />
            <TruncatedCell value={row.title} maxLines={1} />
          </div>
        ),
      },
      {
        id: 'today',
        header: 'Today',
        priority: 'secondary',
        numeric: true,
        width: '120px',
        accessor: row => (row.today.total ? row.today.logged / row.today.total : 0),
        exportValue: row => `${row.today.logged} of ${row.today.total}`,
        cell: row =>
          row.status === 'active' ? (
            <span
              className={cn(
                'tabular-nums',
                row.today.total > 0 && row.today.logged === row.today.total && 'font-medium text-green-700 dark:text-green-400'
              )}
            >
              {row.today.logged} of {row.today.total}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: 'team_current_count',
        header: 'Team streak',
        priority: 'secondary',
        mobileLabel: 'Team',
        numeric: true,
        width: '130px',
        accessor: row => row.team_current_count,
        exportValue: row => `${row.team_current_count} (best ${row.team_best_count})`,
        cell: row => (
          <span className="tabular-nums">
            {row.team_current_count}
            <span className="ml-1 text-xs text-muted-foreground">best {row.team_best_count}</span>
          </span>
        ),
      },
      {
        id: 'members',
        header: 'Members',
        priority: 'secondary',
        minWidth: '180px',
        accessor: row => row.members.length,
        exportValue: row => memberNames(row),
        cell: row => (
          <div className="flex min-w-0 items-center gap-1.5">
            <Users className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <TruncatedCell value={memberNames(row) || '—'} maxLines={1} />
          </div>
        ),
      },
      {
        id: 'status',
        header: 'Status',
        priority: 'secondary',
        width: '120px',
        accessor: row => streakStatusLabel(row.status),
        cell: row => (
          <Badge variant="outline" className={cn('text-xs', STREAK_STATUS_STYLES[row.status])}>
            {streakStatusLabel(row.status)}
          </Badge>
        ),
      },
      {
        id: 'visibility',
        header: 'Visibility',
        width: '130px',
        accessor: row => streakVisibilityLabel(row.visibility),
      },
      {
        id: 'reminder',
        header: 'Reminder',
        width: '120px',
        accessor: row => row.default_reminder_time,
        exportValue: row => formatReminderTime(row.default_reminder_time),
        cell: row => formatReminderTime(row.default_reminder_time),
      },
    ],
    []
  )

  const createButton = (label: string) =>
    canCreate ? (
      <Button onClick={() => openCreateModal('streak')} className="w-full sm:w-auto">
        <Plus className="mr-2 h-4 w-4" />
        {label}
      </Button>
    ) : null

  return (
    <PageShell
      title="Streaks"
      description="Daily check-ins: post what you did every day to keep your streak alive"
      icon={Flame}
      actions={createButton('Create Streak')}
    >
      <DataGrid
        columns={columns}
        data={filtered}
        getRowId={row => row.id}
        isLoading={isLoading}
        error={error as Error | null}
        onRetry={refetch}
        storageKey="streaks"
        defaultSort={{ columnId: 'title', direction: 'asc' }}
        ariaLabel="Streaks"
        onRowClick={row => openDetailPanel('streak', row.id, row)}
        onRowOpen={row => navigate(`/streaks/${row.id}`)}
        exportOptions={{ fileName: 'Streaks' }}
        hasActiveFilters={hasActiveFilters}
        onClearFilters={clearFilters}
        emptyState={{
          icon: Flame,
          title: 'No streaks yet',
          description: 'Create a streak and post a short note every day about what you did.',
          action: createButton('Create First Streak') ?? undefined,
        }}
        toolbar={
          <GridToolbar
            activeFilterCount={[statusFilter, visibilityFilter].filter(Boolean).length}
            onClearFilters={clearFilters}
            search={<GridSearch value={search} onChange={setSearch} placeholder="Search by title or member..." />}
          >
            <GridFilterSelect
              label={archivedCount > 0 && !statusFilter ? `Status (${archivedCount} archived hidden)` : 'Status'}
              options={STREAK_STATUS_OPTIONS}
              value={statusFilter}
              onChange={setStatusFilter}
            />
            <GridFilterSelect
              label="Visibility"
              options={STREAK_VISIBILITY_OPTIONS}
              value={visibilityFilter}
              onChange={setVisibilityFilter}
            />
          </GridToolbar>
        }
        rowActions={row => (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Streak actions">
                <MoreVertical className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="z-50">
              <DropdownMenuItem onClick={() => navigate(`/streaks/${row.id}`)}>
                <Eye className="mr-2 h-4 w-4" />
                Open
              </DropdownMenuItem>
              {canChangeStatus && (
                <>
                  <DropdownMenuSeparator />
                  {row.status === 'active' ? (
                    <DropdownMenuItem onClick={() => setStatus.mutate({ id: row.id, status: 'paused' })}>
                      <Pause className="mr-2 h-4 w-4" />
                      Pause
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem onClick={() => setStatus.mutate({ id: row.id, status: 'active' })}>
                      <Play className="mr-2 h-4 w-4" />
                      Resume
                    </DropdownMenuItem>
                  )}
                  {row.status !== 'archived' && (
                    <DropdownMenuItem onClick={() => setToArchive(row)}>
                      <Archive className="mr-2 h-4 w-4" />
                      Archive
                    </DropdownMenuItem>
                  )}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      />

      <ArchiveStreakDialog
        streak={toArchive}
        onCancel={() => setToArchive(null)}
        onConfirm={async () => {
          if (!toArchive) return
          await setStatus.mutateAsync({ id: toArchive.id, status: 'archived' })
          setToArchive(null)
        }}
      />
    </PageShell>
  )
}

export function ArchiveStreakDialog({
  streak,
  onCancel,
  onConfirm,
}: {
  streak: Pick<StreakWithSummary, 'title'> | null
  onCancel: () => void
  onConfirm: () => void | Promise<void>
}) {
  return (
    <AlertDialog open={!!streak} onOpenChange={open => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Archive this streak?</AlertDialogTitle>
          <AlertDialogDescription>
            {streak?.title} will stop creating days and disappear from dashboards. All entries and
            counts are kept, and you can resume it later.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Archive</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
