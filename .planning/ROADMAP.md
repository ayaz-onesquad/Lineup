# Roadmap: LineUp

## Milestones

- ✅ **v1.0 MVP** — Phases 1-4 (shipped 2026-02-15)
- ✅ **v2.1 Stability & Features** — Phases 5-7 (shipped 2026-02-16)
- 🚧 **Streaks** — Phases 9-17 (in progress, started 2026-12-10). Spec: `.planning/STREAKS-BUILD-PLAN.md`

## Phases

<details>
<summary>✅ v1.0 MVP (Phases 1-4) — SHIPPED 2026-02-15</summary>

- [x] Phase 1: Foundation Fixes (3/3 plans) — completed 2026-02-05
- [x] Phase 2: Client & Contact System (4/4 plans) — completed 2026-02-06
- [x] Phase 3: Projects & Sets Enhancement (3/3 plans) — completed 2026-02-10
- [x] Phase 4: CORE Workflow & Audit (3/3 plans) — completed 2026-02-14

**Delivered:** IBM Carbon Design, View/Edit toggle, atomic client+contact creation, Eisenhower prioritization

**Archive:** `.planning/milestones/v1.0-ROADMAP.md`

</details>

### ✅ v2.1 Stability & Features (Phases 5-8) — SHIPPED 2026-02-16

#### Phase 5: User Management Fix (CRITICAL) ✅
**Priority:** 🟢 Complete
**Status:** Completed 2026-02-16

| Plan | Description | Status |
|------|-------------|--------|
| 05-01 | Fix RLS Policies for User Creation | ✅ Done |
| 05-02 | Fix Session Management in User Creation | ✅ Done |
| 05-03 | Improve UI Validation and Error Handling | ✅ Done |

**Goal:** OrgAdmin and SysAdmin can create users without errors
**Delivered:** Migration 031, session verification, UI validation

---

#### Phase 6: High Priority Features ✅
**Priority:** 🟢 Complete
**Status:** Completed 2026-02-16

| Plan | Description | Status |
|------|-------------|--------|
| 06-01 | Template Creation Finalization | ✅ Done |
| 06-02 | Discussions/Comments System UI | ✅ Done |
| 06-03 | Status Updates System UI | ✅ Done |

**Goal:** Enable template creation, discussions, and status updates
**Delivered:** SaveAsTemplateDialog, DiscussionsPanel (all entities), StatusUpdatesTimeline (projects + portal)

---

#### Phase 7: Medium Priority Enhancements ✅
**Priority:** 🟢 Complete
**Status:** Completed 2026-02-16

| Plan | Description | Status |
|------|-------------|--------|
| 07-01 | Phase Management UI | ✅ Done |
| 07-02 | Client Portal Enhancement | ✅ Done |

**Goal:** Complete phase management and expand client portal
**Delivered:** PhasesPage + PhaseDetailPage + drag-drop ordering, Client portal RLS + components for sets/requirements/documents

---

#### Phase 8: Quality & Consistency Improvements ✅
**Priority:** 🟢 Complete
**Status:** Completed 2026-02-16

| Plan | Description | Status |
|------|-------------|--------|
| 08-01 | Fix TODOs and TypeScript issues | ✅ Done |

**Goal:** Clean up technical debt and ensure type safety
**Delivered:** deletePhase mutation wiring, duplicate project functionality, removed all `any` types, proper TypeScript interfaces

### 🚧 Streaks (Phases 9-17) — IN PROGRESS

Daily accountability check-ins for internal team members. Spec: `.planning/STREAKS-BUILD-PLAN.md` (plan phase N = GSD phase N+9).

- [x] Phase 9: Discovery and plan (plan phase 0) — completed 2026-12-10
- [x] Phase 10: Database foundation (plan phase 1) — completed 2026-12-10, applied to production
- [x] Phase 11: Day lifecycle job (plan phase 2) — completed 2026-12-10, cron live in production
- [x] Phase 12: Streak setup (plan phase 3) - completed 2026-12-10
- [x] Phase 13: Daily check-in and dashboard card (plan phase 4) - completed 2026-12-10
- [x] Phase 14: Review, team streak and social layer (plan phase 5) - completed 2026-12-10
- [x] Phase 15: Reminder and notification emails (plan phase 6) - completed 2026-12-10
- [x] Phase 16: Reply by email (plan phase 7) - built, deployed and verified live 2026-12-11
- [ ] Phase 17: Hardening and acceptance (plan phase 8) - automated checks pass 2026-12-11; acceptance walkthrough with Ayaz pending

---

## Progress

| Milestone | Phases | Plans | Status | Completed |
|-----------|--------|-------|--------|-----------|
| v1.0 MVP | 1-4 | 13/13 | Complete | 2026-02-15 |
| v2.1 Stability | 5-8 | 9/9 | Complete | 2026-02-16 |
| Streaks | 9-17 | 7/9 phases | In progress | - |

## Deferred Features (v3.0)

- Email Notifications
- Mobile Responsiveness
- Auto Health Calculation
- Bulk Operations
- Gantt Chart / Timeline View

---

*Last updated: 2026-12-10*
