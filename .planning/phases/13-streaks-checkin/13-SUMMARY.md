# Phase 13 (plan Phase 4) - Daily check-in and dashboard card: SUMMARY

Status: complete (frontend + tests; no migrations, the RPCs from 077 already covered it). 2026-12-10.

## Built
- `components/streaks/MyStreaksCard.tsx` on the dashboard (below the KPI tiles; internal users only):
  count bubble, derived state badge (Due / At risk / In grace / Done), time left, "x of y today",
  top milestone badge, and Log today / Log yesterday (in grace, red) / Add note. Empty state with Create streak.
- `components/streaks/StreakLogDialog.tsx`: "Logging for Thu Dec 10 · closes in 3h 40m", today/yesterday
  switch while both are open, Tiptap editor, length counter mirroring `streak_plain_text`, earlier notes for
  the day with edit/delete until close (locked after), success screen with the new count, team progress and
  milestone celebration.
- `components/streaks/StreakMilestoneCelebration.tsx` in MainLayout: celebrates unseen milestones once
  (e.g. earned by an email reply later), then marks them seen.
- Streak detail page: "Log today" for members; deep link `/streaks/:id?log=1&day=<dayId>` opens the dialog
  on that day (used by reminder emails in Phase 6).
- API: getMyCheckIns, logEntry, updateEntry, deleteEntry, getMilestonesToCelebrate, markMilestonesCelebrated.
- Hooks: useMyStreakCheckIns (refetch 5 min), useMilestonesToCelebrate, useStreakEntryMutations
  (optimistic log/edit/delete with rollback), useNow ticker.

## Decisions
- Milestones earned while logging are celebrated in the dialog and marked seen there; the app-wide
  celebration covers anything earned elsewhere. Team milestones are announced by notification (Phase 5 UI).
- Content is sanitized before it is sent; the database checks window, owner, whitespace and minimum length.
