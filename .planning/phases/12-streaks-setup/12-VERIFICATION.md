# Phase 12 - VERIFICATION

| Check | Result |
|---|---|
| `npx tsc -b` | clean |
| `npm run build` | passes (only the existing chunk-size warning) |
| eslint on changed files | 0 new errors; 2 errors pre-exist on main (setState-in-effect in Sidebar.tsx and CreateModal.tsx) |
| Playwright mobile-layout, `/streaks` + `/streaks/:id` at 360/390 and clip checks 390-1280 | 12/12 pass |
| Playwright mobile-layout `/settings` (with timezone field) | 6/6 pass |
| Screenshots at 390x844 reviewed (list, detail, settings) | card layout, no sideways scroll |
| Prod: `authenticated` may UPDATE user_profiles.timezone | true (read-only check) |

## Needs Ayaz (live data, not automatable without writing to production)
- Create "Daily DriveCommand work" (daily, yourself, 8 PM) as org_admin.
- Create a streak as an org_user (member field locked to self).
- Sign in as a client_user: no Streaks nav item; `/streaks` redirects to `/portal`.
