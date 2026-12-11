# Phase 12 (plan Phase 3) - Streak setup: SUMMARY

Status: complete (frontend only; no migrations in this phase). 2026-12-10.

## Built
- Navigation: "Streaks" (Flame) in Command Center, `requiredRole: 'internal'` (org_admin + org_user; hidden for client users). Sidebar + MobileSidebar filters.
- Routes `/streaks`, `/streaks/:streakId` behind `InternalGuard` (client_user -> /portal).
- `src/lib/streaks.ts` - defaults, option lists, formatters, timezone helpers, day-state derivation.
- `src/services/api/streaks.ts` + `src/hooks/useStreaks.ts` - TanStack Query v5 keys `['streaks','list',{tenantId}]` / `['streaks','detail',id]`, optimistic mutations with rollback.
- `StreakForm` in the global CreateModal ("Streak (daily check-in)"): zod + RHF, Tiptap description (sanitized), member picker (admins) / "Just you" (org users), reminder, grace, visibility, threshold, min chars, start date, last call.
- `StreaksPage` - DataGrid overview, filters, search, row actions (pause/resume/archive for admins). Single click = Quick-View, double click = detail.
- `StreakDetailPage` - breadcrumbs, view/edit toggle with ViewEditField, stat cards, settings, My reminders (override + email toggle), members grid with today's state, add/remove members (admin), audit trail.
- Quick-View `components/details/StreakDetail.tsx` + DetailPanel case.
- Profile timezone picker on Settings (SearchableSelect, IANA zones with offsets, suggests the browser zone until saved).
- Mobile layout suite: mock fixtures for streaks/members/days; `/streaks` and `/streaks/:id` added.

## Decisions
- Permissions mirror the DB: settings editable by streak creator or org admin; member management and pause/archive are admin-only (RPCs enforce it; UI hides it).
- Org users can only create streaks for themselves (RPC enforces; UI locks the member field).
- Archive is a soft delete; archived streaks are hidden from the overview unless the status filter is set.
