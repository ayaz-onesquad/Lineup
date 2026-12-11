# Phase 14 (plan Phase 5) - Review, team streak and social layer: SUMMARY

Status: complete (frontend + tests; no migrations, 075-077 already held the rules). 2026-12-10.

## Built
- Streak detail page order: header, stats, Members (summary), Last 30 days, Entries, Settings, My reminders, Audit.
  Edit scrolls to Settings.
- Members grid: new "30-day rate" (closed days only) and "Milestones" columns; nudge row action
  (members visibility, member viewer, teammate's day still open; shows a check once nudged today).
- `StreakReviewSection`: members x last 30 days heatmap (green logged, blue restored, red missed, outlined open),
  team milestones, legend; opens scrolled to the latest day; cells open the day in Quick-View.
  Entries timeline, newest first, filters: member, from, to (by the day an entry counts for), 200 max.
- `details/StreakDayDetail.tsx` (`streak_day` Quick-View): status, timezone, how/when logged, restore info,
  entries (or "visible to admins only"), admin restore with a required reason.
- `NotificationBell` in the top bar: unread badge, list of in-app notifications, mark one / all read,
  follows in-app links only (nudge -> /streaks/:id?log=1 opens the log dialog).
- API: getReview, getTimeline, getDayDetail, restoreDay, sendNudge; userNotificationsApi. Hooks:
  useStreakReview, useStreakTimeline, useStreakDay, useStreakSocialMutations (optimistic "Nudged"),
  useUserNotifications (polls every minute, optimistic mark-read).

## Decisions
- Member summary lives in the members grid rather than a second table.
- The bell is generic (any notification type) and shown to every signed-in user; today only streaks write to it.
- 30-day rate = (logged + restored) / closed days; today's open day is not counted yet.
