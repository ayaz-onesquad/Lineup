# Phase 9 (Streaks plan Phase 0): Discovery

Date: 2026-12-10. Read-only discovery; no app code changed.

## Versions (installed)
react 19.2.4 · vite 7.3.1 · typescript 5.9.3 · @supabase/supabase-js 2.117.2 · @tanstack/react-query 5.90.20 ·
@tiptap/react 3.31.4 · dompurify 3.4.16 · date-fns 4.1.0 (no date-fns-tz) · react-router-dom 7.18.4 ·
zod 3.25.76 · react-hook-form 7.71.1 · tailwindcss 3.4.19 · supabase CLI 3.5.0.
Edge functions import `https://esm.sh/@supabase/supabase-js@2` and `deno.land/std@0.168.0` `serve`.

## System map

| System | Where | Notes for Streaks |
|---|---|---|
| Dashboard | `src/pages/dashboard/DashboardPage.tsx` | Self-contained widget cards in `src/components/dashboard/` (e.g. `AssignedByMeWidget`). New `MyStreaksWidget` goes here. |
| Detail view/edit | `ViewEditField`, `Breadcrumbs`, `PageShell` | Copy `src/pages/company-documents/CompanyDocumentDetailPage.tsx` (reference implementation per DESIGN-SYSTEM-MIGRATION.md). |
| Grids | `src/components/ui/data-grid.tsx` (`DataGrid`, `DataGridColumn`) | `onRowClick` → Quick-View, `onRowOpen` → navigate. |
| Quick-View | `useUIStore().openDetailPanel(type,id,data)` + `src/components/shared/DetailPanel.tsx` switch | Add `streak` and `streak_day` cases + `src/components/details/Streak*Detail.tsx`. |
| Dialogs / toasts | shadcn `ui/dialog`, `ui/sheet`; Radix toast `@/hooks/use-toast` | No celebration pattern exists; use Dialog + `useCountUp`. |
| Rich text | `RichTextEditor` / `RichTextView` (`src/components/shared/RichTextEditor.tsx`) | Stores HTML string. `src/lib/sanitize.ts`: `sanitizeRichText`, `richTextToPlainText`, `isRichTextEmpty`, `toRichTextHtml`. |
| Selects | `SearchableSelect`, `MultiSearchableSelect` (`ui/searchable-select.tsx`) | Multi version exists (unused) → member picker. |
| Forms | zod + RHF + `<FormLabel required>` | `ContactForm.tsx` example. |
| Data layer | `src/services/api/*.ts` + `src/hooks/useX.ts` with key factories | No `onMutate` optimistic pattern exists yet. |
| Roles (FE) | `useUserRole()`, `useAuthStore().role`; nav `src/components/navigation/navItems.ts` (`requiredRole`); guards in `src/components/guards/` | Need an "internal users" gate (org_admin/org_user/sys_admin). |
| RLS helpers | `is_sys_admin()`, `user_has_role_in_tenant(uuid, text[])`, `get_user_tenant_ids()` | Lookups on `tenant_users`, not JWT claims. |
| Migrations | next is `075_`; reference `067_company_documents.sql` | Per-tenant display_id trigger, per-table updated_at fn, ENABLE+FORCE RLS, partial indexes. |
| Types | `src/types/database.ts` hand-maintained | `src/types/supabase.ts` not generated. |
| Notifications | `060`–`065`: email-only (templates, subscriptions, send log) via `send-notification` (Resend) | **No in-app notification table or bell.** |
| Email | Resend, `noreply@lineup.app`, `RESEND_API_KEY`; triggers call edge fn via `pg_net` | No inbound handling. No shared HTML layout. |
| Scheduling | `054`: pg_cron + pg_net enabled; `cron.schedule('check-lead-automations','0 * * * *',...)` | Two different setting names in use for URL/key (`app.settings.*` vs `app.*`). |
| Job logging | `automation_runs` (054), `log_app_error(...)` (073) | Reuse `log_app_error` for failures; add a run table. |
| Profiles / TZ | `user_profiles`; timezone only in `auth.users.user_metadata.timezone` | **No timezone column; no UI to set it.** |
| Tests | Playwright in `tests/`; no SQL test harness | Phase 10 adds `supabase/tests/streaks/*.sql` (transaction + rollback). |

## Spec ↔ repo conflicts
1. Spec assumes an in-app notifications system; none exists.
2. Spec takes timezone from the user profile; there is no profile timezone.
3. CLAUDE.md says RLS checks `auth.jwt()->>'tenant_id'`; actual policies use `tenant_users` helper functions. Follow the actual helpers.
4. CLAUDE.md requires optimistic updates; no existing hook uses `onMutate`. Streak hooks will introduce the standard TanStack v5 pattern.
5. Personal settings page (`SettingsPage`) nav item is org_admin-only.

## Not verified this session
- Supabase MCP not connected: live extension list and cron jobs not checked.
- Web docs could not be fetched (context-mode plugin native module broken). Email provider facts below are from prior knowledge and must be re-checked before Phase 15.
