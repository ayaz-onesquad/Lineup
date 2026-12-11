# Phase 17 verification

| Check | Result |
|-------|--------|
| SQL suites, phases 1-8 (local PG17, migrations 075-082 applied twice) | PASS - 405 checks |
| Email unit tests | PASS - 19/19 |
| `npm run build` (tsc -b + vite) | PASS |
| ESLint on files this feature touched | PASS - remaining errors in those files already exist on main; one known form.watch warning |
| Phone layout tests for /streaks and streak detail (390 to 1280 px) | PASS - 12/12 |
| Design-system scan (no ui/table import, no bare grid-cols-2, no native select, every column has a width) | PASS |
| RLS across roles and tenants (client_user, other-tenant admin, two-tenant member) | PASS (phase8 suite) |
| Edge cases from plan phase 8 | PASS (phase8 suite; DST, timezone change, late joiner, removal mid-day, paused (phase 1), archived, two tenants, long, whitespace) |
| Indexes from plan section 4 in production | PASS |
| Migration 082 in production (LATERAL join live, old index gone, claim callable only by service_role) | PASS |
| Lifecycle job and outbox healthy after 082 | PASS (03:35 UTC run succeeded; no stuck rows) |
| Acceptance walkthrough (Ayaz) | PENDING |
