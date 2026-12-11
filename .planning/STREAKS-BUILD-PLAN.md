# LineUp Streaks - Build Plan for Claude Code

Owner: Ayaz
Target: about 3 days of build time, paced by Ayaz's review and testing
How to use: put this file in the repo at `.planning/STREAKS-BUILD-PLAN.md`, then tell Claude Code: "Read .planning/STREAKS-BUILD-PLAN.md and begin."

---

## 1. How you (Claude Code) run this plan

### The loop
1. When told "begin", run Phase 0 only.
2. Work one phase at a time, in order. Never start the next phase until Ayaz says "continue" (or equivalent).
3. At the end of every phase, stop and post the Phase Report (format below).
4. If Ayaz gives feedback, apply it, re-verify, post an updated report for the same phase, then show the NEXT block again.
5. If an approach fails, say what failed and propose an alternative, then stop. Do not silently switch approaches, and never leave a half-applied migration.

### Use the project's workflow
- If the GSD workflow is available in this repo (`.planning/` with ROADMAP.md and STATE.md), use the GSD skill to build this feature: register these phases as a new milestone called "Streaks", continue the existing phase numbering, and create plan, summary and verification files per its conventions. Update STATE.md at the end of each phase.
- If GSD is not available, track progress in `.planning/streaks/PROGRESS.md` (phase, status, date, summary, open issues).
- This file is the product spec. CLAUDE.md wins on HOW to build; this file wins on WHAT to build. If they conflict, flag it in the phase report.

### Phase Report format (use exactly)

```
PHASE [n] COMPLETE: [name]

Built:
- ...

How to test (steps for Ayaz):
1. ...

Decisions and assumptions:
- ...

New dependencies (name, version, why):
- none / ...

Known gaps or follow-ups:
- ...

NEXT: Phase [n+1] - [name]
[2-3 lines: what it will build, and anything Ayaz must do first, such as API keys or DNS]
Reply "continue" to start, or give feedback.
```

---

## 2. Ground rules

### Work with the existing systems, not against them
- Before building anything, find the existing pattern for it and reuse it: page layouts, navigation, the one-page detail view/edit pattern, data grids, the Quick-View sidebar, dialogs, form validation, searchable dropdowns, the rich text editor, toasts, notifications, data fetching hooks and query keys, the API service layer, optimistic updates, role checks, RLS helper functions, migrations and Edge Functions.
- Do not create a parallel version of something that already exists (a second editor, a second dropdown, a second toast system, a new data fetching pattern).
- If an existing system cannot support a requirement, stop and propose a minimal extension of that system in the phase report instead of working around it.
- This plan describes behavior on purpose. File names, component names and code structure are your call, based on what the repo already does.
- Do not refactor or restyle unrelated features. Keep changes additive.

### Dependencies and versions
- Prefer what is already installed. Add a dependency only when no existing package or platform feature covers the need.
- Before adding anything, check the current stable version from the registry (for example `npm view <pkg> version`), confirm it is actively maintained and not deprecated, and confirm it is compatible with the repo's current framework versions.
- For Supabase work (migrations, RLS, scheduling, Edge Functions), follow the conventions in the repo's existing migrations and functions, and check current Supabase documentation for anything new (scheduling options, Edge Function runtime and imports). Do not copy patterns from outdated tutorials.
- Do not upgrade existing framework or library versions as part of this work.
- List every new dependency in the phase report.

### Security and data
- Every new table follows the repo's rules: tenant_id, RLS enabled, policies using the existing tenant isolation pattern and role helpers, UUID plus display_id, audit fields, soft deletes. sys_admin bypass follows the existing convention.
- Service role keys stay server-side (Edge Functions only).
- Sanitize rich text HTML before storing or rendering it, especially content arriving by email.
- Migrations are additive and numbered per repo convention. Never edit an applied migration.

### Time and timezone (critical)
- Store all instants as timestamptz.
- A "streak day" is a calendar date in the member's timezone, taken from their user profile (UTC if missing).
- Compute day boundaries in the database with proper timezone conversion so daylight saving changes are handled. A DST day is 23 or 25 hours long, and that is correct.
- If a member changes their timezone, it applies from their next new day. Existing day rows keep their stored times.
- Functions that depend on the current time accept an optional "now" parameter so they can be tested without waiting.

---

## 3. Product spec

### 3.1 What this is
Streaks are a daily accountability system for internal team members (never client users). An admin or user creates a streak (for example "Daily DriveCommand work"), assigns members, and every day each member must post a check-in note saying what they did. Notes are rich text. Admins and teammates can review each member's history day by day. Missing a day breaks the member's streak count.

Strict by design: a daily streak means every day. There are no holidays, weekends or excused days in v1. On a day off, the member posts a short note (for example "Eid today") to keep the streak alive.

Design ideas taken from Snapchat streaks: a visible running count, an "at risk" (hourglass) warning before the deadline, a shared team streak so people feel responsible to each other, milestone badges, nudges from teammates, and a very fast way to check in (one tap from the dashboard, or reply to an email).

### 3.2 Concepts
- Streak: the configuration (title, description, settings, members).
- Member: a user assigned to a streak. Has a current count and a best count.
- Streak day: one record per member per calendar day while the streak is active. This is the unit admins review.
- Entry: a rich text note posted for a streak day. A day can have several entries.
- Team streak: consecutive days on which the team met the completion threshold.
- Milestone: a permanent badge earned at specific counts.

### 3.3 Streak settings
- Title (required); description (rich text, optional).
- Frequency: daily only for now. Store a frequency field so weekly and other options can be added later without a migration.
- Grace period: default 6 hours, range 0 to 12, set per streak.
- Default reminder time: default 8:00 PM in the member's local time, in 15-minute steps.
- Last-call reminder: on by default.
- Minimum note length: off by default (0). Optional number of characters, measured on plain text.
- Visibility: "members" (default: all members see each other's entries and counts) or "admins" (members see only their own entry content, but still see counts and who has logged today).
- Team streak threshold: default 100% (everyone must log). Configurable from 50% to 100%.
- Start date: default today.
- Status: active, paused or archived. Pausing is admin-only, creates no new days and freezes counts. Archiving hides the streak from dashboards and keeps its history.

### 3.4 Members
- Members are internal users of the tenant (org_admin, org_user). Never client_user.
- Each member can set their own reminder time and turn reminders on or off for themselves.
- A member added mid-streak starts on the day they are added (their local date). That day's reminder is sent only if their reminder time is still ahead.
- Removing a member is a soft remove: their history stays visible and no new days are created for them.

### 3.5 Permissions
- org_admin: create, edit, pause and archive any streak in the tenant; manage members; see all entries regardless of visibility; restore missed days.
- org_user: create streaks where they are the only member, and edit those streaks; see entries according to each streak's visibility; cannot restore days.
- client_user: no access to streaks at all (no navigation, no data through RLS).
- sys_admin: the existing global rules apply.

### 3.6 The day lifecycle
For each member and each date from the start date while the streak is active:
- opens_at: 00:00 local time on that date
- due_at: 00:00 local time on the next date (end of the day)
- closes_at: due_at plus the grace period

Stored statuses:
- open: no entry yet, before closes_at
- completed: at least one entry posted before closes_at
- missed: closes_at passed with no entry
- restored: was missed and an admin restored it (counts toward continuity, shown distinctly in review)

Derived UI states (not stored):
- Done: completed
- Due: open, before the member's reminder time
- At risk (hourglass): open, after the member's reminder time
- In grace: open, after due_at and before closes_at
- Missed: missed

### 3.7 Which day a note counts for (attribution rule)
- A note posted in the app goes to the oldest day for that member and streak that is still open. In practice, during the grace window, if yesterday is still open the note goes to yesterday; otherwise it goes to today.
- The log dialog always shows which day it is filing under and the time left, for example "Logging for Mon Dec 8 - closes in 3h 40m". If both yesterday (in grace) and today are open, the user can switch to today explicitly.
- An email reply always goes to the exact day its reminder was for (via the reply token), regardless of this rule.
- Once a day closes, no entries can be added to it. No backfilling.

### 3.8 Entries
- Rich text, using the app's existing rich text editor and its storage format.
- The minimum length is enforced if the streak has one. Whitespace-only content is always rejected.
- The first entry completes the day. Later entries are added below it, shown in order with timestamps and their source (app or email).
- Authors can edit or delete their own entries until the day closes. Deleting the last entry before close returns the day to open. After close, entries are locked for everyone.
- Admins cannot edit other people's entries.
- These rules are enforced in the database, not only in the UI.

### 3.9 Counts
- Member current count: the number of consecutive completed or restored days, ending today if today is completed, otherwise ending yesterday. An open day never breaks the count. A missed day resets it to 0.
- Member best count: the highest current count ever reached. It never decreases.
- Team current count: consecutive days on which (completed + restored members) divided by (active members that day) is at least the threshold. Today cannot break it until today has closed for every member. A day below the threshold resets it to 0. A team best count is kept too.
- Counts are stored for fast dashboards. A single database function is the source of truth and recalculates them whenever a day changes status or an entry is added or removed. Also provide a full recalculation function for admin restores and repairs.

### 3.10 Milestones
- Member milestones at 3, 7, 14, 30, 50, 100, 200 and 365 days, then every 100.
- Earned milestones are permanent, even if the streak later breaks. Show earned badges on the member's streak card and in the member summary.
- When a milestone is earned: a celebration the next time the member views the app (using existing toast or modal patterns), and an in-app notification to the other streak members if visibility is "members".
- Team milestones use the same thresholds and are announced to all members.

### 3.11 Nudges
- In "members" visibility, a member can nudge a teammate who has not logged today (Due, At risk or In grace).
- A nudge sends an in-app notification, plus an email once email exists (Phase 6).
- Limit: one nudge per sender per recipient per day. Members cannot nudge themselves.

### 3.12 Admin restore
- An org_admin can restore a missed day with a required reason (for example a system outage or a reminder that never sent). This marks the day "restored", records who did it, when and why, and recalculates counts.
- Restore is meant for system failures, not convenience. Self-restore by members is out of scope in v1.

### 3.13 Reminders and emails
Sent per member, in their timezone, only if the day is not completed and the member has reminders on:
- Daily reminder at the member's reminder time. The subject leads with the count, for example "Day 13 of Daily DriveCommand work - log today" or "Your 12-day streak is waiting".
- Last call at due_at (the end of the day), if enabled. Example: "6 hours left to save your 12-day streak" (use the streak's actual grace period).
- Never send a reminder for a day that is already completed. Never send the same reminder twice.

Email content: the streak title, the current count, team status ("2 of 4 logged today"), a button that deep-links to the log dialog for that day, and the line "Reply to this email with what you did to log it."

Other emails (in addition to in-app notifications): nudges, and milestones (sent to the person who earned them). Keep emails short and match the app's existing email look if one exists.

### 3.14 Reply by email
- Each reminder email has a unique Reply-To address containing a random token tied to one member and one streak day. Store only a hash of the token.
- Inbound replies reach an Edge Function through the email provider's inbound webhook.
- Verify the webhook signature. Require the sender address to match the member's email (case-insensitive). Reject the reply if the day has closed.
- Strip quoted earlier emails and signatures (use the provider's stripped-reply field if it has one). Convert the text to the rich text storage format and sanitize it.
- Dedupe on the provider's message ID so a retried webhook never creates two entries.
- Send a confirmation reply: "Logged for Mon Dec 8. Your streak: 13 days." If a reply is rejected, reply with the reason (window closed, unrecognized sender) and a link to the app.
- Log every inbound email with its status and reason, for debugging.

### 3.15 Screens
Build all of these with the app's existing layout, navigation and component systems.

1. My Streaks card on the home dashboard: one row per active streak the user belongs to. Shows the count, today's derived state with time left, team status ("3 of 4 today"), and a primary "Log today" action that opens the log dialog in place. At risk and In grace must look urgent. Empty state with a "Create streak" link where the user is allowed to create one.
2. Log dialog: shows which day it is filing for and the time until close, the rich text editor, a length counter if a minimum is set, and submit. On success, show the updated count, plus a milestone celebration if one was earned.
3. Streaks overview page (a navigation entry for internal users only): a data grid of streaks with title, members, today's completion, team count and status. Single click opens Quick-View and double click opens the detail page, following the app's grid conventions.
4. Streak detail page (one-page view/edit pattern): settings, members (searchable multi-select of the tenant's internal users), and the review section:
   - A grid of members (rows) by the last 30 days (columns). Each cell is colored by status (completed, restored, missed, open or today). Clicking a cell opens that day's entries in the Quick-View sidebar.
   - Member summary: current count, best count, milestones, 30-day completion rate.
   - Entries timeline: newest first, filterable by member and date range.
   - Team streak count and team best.
   - Admin actions: restore a missed day (with reason), pause, archive.
5. Member preferences: reminder time and reminders on/off for each of the member's streaks, placed wherever personal settings already live in the app (or on the streak detail page if there is no better place).

### 3.16 Out of scope for v1
Weekly or custom frequencies, excused or holiday days, self-serve restores, member-controlled freezes, attachments on entries, linking entries to projects or requirements, leaderboards across streaks, push or SMS notifications, and streaks for client users.

---

## 4. Data model (conceptual)
Adapt names, types and conventions (IDs, audit fields, soft delete, tenant_id, RLS) to the repo's standards. This is the shape, not the exact SQL.

- streaks: title, description, frequency, grace_minutes, default_reminder_time, last_call_enabled, min_entry_chars, visibility, team_threshold_pct, start_date, status, team_current_count, team_best_count, team_last_qualified_date.
- streak_members: streak, user, reminder_time_override, reminders_enabled, joined_on, removed_at, current_count, best_count, last_completed_date. One active membership per streak and user.
- streak_days: streak, member, user, period_date, opens_at, due_at, closes_at, status, completed_at, completed_via (app or email), reminder_sent_at, last_call_sent_at, reply_token_hash, restored_by, restored_at, restore_reason. Unique per member and period_date.
- streak_entries: streak_day, streak, user, content (the existing rich text format), plain_text_length, source (app or email), email_message_id (unique when present), edited_at.
- streak_milestones: streak, member (null for a team milestone), milestone value, achieved_on. Unique per streak, member and value.
- streak_nudges: streak, from user, to user, period_date. Unique per from user, to user and period_date.
- streak_inbound_emails: received_at, provider message ID, from address, token match result, status (accepted, rejected, duplicate or error), reason, linked entry.
- Notifications: extend the existing notifications system with streak types (reminder, last call, nudge, milestone, team milestone). If its type list is constrained, extend the constraint in a migration.

Database functions (the single source of truth):
- ensure a member's day row exists for a given date (idempotent)
- resolve which open day a new app entry belongs to
- apply a status change and recalculate member and team counts
- fully recalculate a streak
- award milestones

Indexes for the common lookups: member and date, streak and date, and status with closes_at (for the scheduled job).

---

## 5. Phases

Each phase: build it, verify it, report, stop.

### Phase 0 - Discovery and plan (no code changes)
Goal: understand the systems before touching anything.

1. Read CLAUDE.md, the README and `.planning/` (ROADMAP, STATE and recent phase summaries).
2. Map the existing systems listed in the Ground Rules: where each lives and how it is used. In particular: the home dashboard structure, the detail page view/edit pattern, data grids and Quick-View, dialogs, the rich text editor and its storage format, the searchable select, toasts, notifications (table, types, UI), role checks (frontend and RLS helpers), migration numbering, Edge Function conventions, and how timezone is stored on user profiles.
3. Find out whether the app sends email today, with which provider, and whether that provider supports inbound email with a reply-stripped field and webhook signatures. Check which current Supabase scheduling option is available on this project (for example pg_cron with pg_net, or a newer recommended option).
4. Record the current versions of the framework, the Supabase client, the editor, and anything else this feature will touch.
5. If GSD is available, register the Streaks milestone and phases.

Report: a short map of the systems, the email situation with a recommendation, the scheduling approach, any conflicts between this spec and the repo, and questions for Ayaz. If no suitable email provider exists, recommend one provider that handles both outbound and inbound with reply stripping (Postmark is a strong fit; verify its current docs and pricing), and list exactly what Ayaz must set up: account, API keys, sending domain DNS, and an inbound subdomain with its MX record. Do not install anything in this phase.

### Phase 1 - Database foundation
Goal: all tables, constraints, RLS and core functions, so everything after this is UI and jobs.

1. Migrations for the data model in section 4, following the repo's conventions.
2. RLS on every table, matching the permissions in section 3.5 and each streak's visibility setting. Client users get nothing. Entries can only be inserted by the member, only into their own day, and only while that day is open (enforced in the database).
3. The database functions listed in section 4, with timezone-correct day boundaries.
4. Extend the notification types.
5. Regenerate or update the database types the way the repo does it.

Verify with SQL tests or a script covering:
- day boundaries in America/Chicago, including a DST change date
- attribution during grace
- count reset on a miss, and the best count holding
- team threshold at 100% and 50%
- milestone awards at 3 and 7
- RLS for org_admin, org_user (member and non-member), client_user, and cross-tenant access

In the report, tell Ayaz how to inspect the new tables in Supabase.

### Phase 2 - Day lifecycle job (no emails yet)
Goal: days open and close on their own, and counts stay correct.

1. A scheduled job every 5 minutes (using the scheduling approach chosen in Phase 0) that:
   - ensures today's day row exists for every active member of every active streak
   - marks days past closes_at with no entry as missed
   - recalculates member and team counts and awards milestones
   Leave a clear place where reminder sending plugs in (Phase 6).
2. Make it idempotent (running it twice in a row changes nothing) and able to catch up (if runs were skipped, it processes every overdue day, not only the latest).
3. Log runs and failures somewhere Ayaz can inspect.

Verify: simulate one member across 3 days (complete, miss, complete) using the "now" parameter or seeded data, and confirm statuses and counts. Confirm catch-up after a skipped hour.

### Phase 3 - Streak setup
Goal: create and manage streaks.

1. A navigation entry and the Streaks overview page (internal users only).
2. The create flow and the streak detail page (settings and members), using the existing page, form, validation, dropdown and editor systems. Defaults from section 3.3.
3. Enforce the permissions in section 3.5 in the UI (RLS remains the security layer). When an org_user creates a streak, they are the only member and that is locked.
4. Pause and archive for admins. Member reminder preferences per section 3.15, item 5.
5. Creating a streak creates today's day rows immediately (it does not wait for the job).

Verify: create the example streak ("Daily DriveCommand work", daily, yourself, 8 PM) as an org_admin; create one as an org_user; confirm a client_user cannot see the navigation entry or reach the route.

### Phase 4 - Daily check-in and dashboard card
Goal: a check-in that takes about ten seconds.

1. The My Streaks card on the home dashboard per section 3.15, item 1, with derived states and time remaining.
2. The log dialog per sections 3.7 and 3.15, item 2, including which day it is filing under and the today/yesterday switch during grace.
3. Entries: add more entries, edit or delete until close, lock after close, enforce minimum length.
4. Success feedback with the updated count, and milestone celebrations.
5. Use the app's existing data fetching and optimistic update patterns so the card updates instantly.

Verify: log today; log a second time; edit; delete back to open; try to log for a closed day (blocked by the database too); grace-window attribution to yesterday; a milestone at 3 days using seeded data.

### Phase 5 - Review, team streak and social layer
Goal: admins and teammates can see exactly what everyone did each day, and the team feels shared responsibility.

1. The review section on the streak detail page per section 3.15, item 4: the members-by-30-days grid, Quick-View of a day's entries, member summaries, and the entries timeline with filters.
2. Team streak display and team milestones.
3. Nudges per section 3.11 (in-app only for now).
4. Admin restore per section 3.12.
5. Respect visibility: in "admins" mode, members cannot read other members' entry content but still see who has logged.

Verify: with 3 test members and a week of seeded data, check the grid, the filters, visibility in both modes, the nudge limit, and that a restore recalculates counts.

### Phase 6 - Reminder and notification emails
Goal: reminders arrive on time and never spam.
Before starting: Ayaz has finished the email provider setup from Phase 0, with keys stored as secrets.

1. Wire up the provider for outbound email following the repo's conventions (Edge Function, secrets server-side).
2. In the scheduled job: daily reminders at each member's reminder time, and last-call emails at due_at, per section 3.13. Skip completed days. Record sent timestamps so nothing sends twice.
3. Generate a reply token per reminder (store only the hash) and set Reply-To to the inbound address. If inbound is not configured yet, use a setting for the address and document it.
4. Nudge and milestone emails.
5. A way for an admin to send themselves a test reminder.

Verify: a reminder set 5 minutes ahead arrives once; logging before the reminder time cancels it; last call arrives only when the day is not done; two members in different timezones each get theirs at their own local time.

In the report, list the exact steps Ayaz must complete for inbound email before Phase 7.

### Phase 7 - Reply by email
Goal: replying to a reminder logs the note.
Before starting: the inbound address or subdomain and the webhook are configured by Ayaz.

Build everything in section 3.14.

Verify:
- a reply from the member's address creates an entry on the right day and completes it
- a second reply is added to the same day
- a reply after close is rejected with an explanation
- a reply from a different address is rejected
- a duplicated webhook delivery creates only one entry
- quoted text and signatures are stripped, and HTML is sanitized
- the confirmation email arrives

### Phase 8 - Hardening and acceptance
Goal: confidence to roll this out to the team.

1. Run the test suite, type checks, lint and build. Fix anything this feature introduced.
2. Re-run the RLS checks across roles and tenants.
3. Edge cases: a DST change day, a member changing timezone, a member added after their reminder time, a member removed mid-day, a paused streak, an archived streak, a user in two tenants with streaks in both, very long entries, whitespace-only entries.
4. Performance: the dashboard card and the review grid load with one or a few queries, and the indexes from section 4 exist.
5. Put the acceptance walkthrough below in the phase report, with pass or fail for each step.

Acceptance walkthrough (Ayaz runs this):
1. As org_admin, create "Daily DriveCommand work", daily, add yourself and one teammate, reminder 15 minutes from now.
2. See the streak on your dashboard as Due, then At risk after the reminder time.
3. Receive the reminder email once. Reply with a short list. Get a confirmation. The dashboard shows Done, count 1.
4. The teammate logs from the app instead. Team status shows 2 of 2.
5. The next day, the teammate does not log. At midnight they get the last call. After the grace period, their day shows Missed in the grid, and both their count and the team count reset.
6. Open the grid, click any cell, and read the entries in Quick-View.
7. Restore the teammate's missed day with a reason. Counts recalculate.
8. Log in as a client user: no sign of streaks anywhere.

---

## 6. Future (do not build now)
Weekly and custom frequencies, excused days or holidays, a self-serve restore allowance, linking entries to projects or requirements, a streak leaderboard, push notifications, and a weekly digest email to admins.
