# BUILD_PLAN_PHASE2.md — Enterprise readiness

Drafted on the `phase-2` branch from `SPEC_PHASE2.md` §12–13 because no Phase 2 build plan was provided (gap analysis C-9). Replace it if the team has its own. Each stage ends with its checkpoint and a commit.

**Every stage:** no stage is done until the authorization matrix test (`test/integration/authz-matrix.test.ts`) has rows for every route the stage adds or changes. Phase 1 tests keep passing.

## P2.0 — Plan
- [x] Branch `phase-2`
- [x] CLAUDE.md updated for Phase 2
- [x] `docs/phase2-gap-analysis.md` (every route, page, job; conflicts)

## P2.1 — Data model and migration
- [x] Better Auth installed; its tables (user, session, account, verification, twoFactor) in the Prisma schema with DVT user fields (P2 §7)
- [x] `BusinessUnit`, `BuMembership`, `ProjectAccess`, `AcceptanceRule`, `DefectComment`, `RunSignOff`, `SavedView`, `AuditEvent`; new columns on Project/Run/CheckResult/Defect; enum values `PASSED_WITH_EXCEPTIONS`, `ACCEPTED`
- [x] Migration: Default BU, `Project.buId` backfill, `rawStatus` backfill, partial unique indexes (one System Admin per auth type, one Owner per BU), project name unique per BU
- [x] Phase 1 code writes `rawStatus` with `status`
- **Checkpoint:** migration test on a Phase 1 snapshot (projects in Default BU, history intact); DB rejects a second System Admin of one auth type and a second Owner; all Phase 1 tests pass.

## P2.2 — Authorization core
- [x] `src/lib/authz/permissions.ts` (matrix as data), `can`, `requirePermission`, `ForbiddenError`/`NotFoundError`
- [x] `src/lib/authz/member-rules.ts` (P2 §1.4) as pure functions
- [x] Effective status + acceptance-rule matching as pure functions (`src/lib/runs/effective-status.ts`)
- **Checkpoint:** unit tests generated from the matrix (every permission × role × scope) and member-rule tests pass.

## P2.3 — Authentication
- [x] Better Auth: Microsoft provider (single tenant, `tid` check, `oid` identity), break-glass username/password + TOTP, forced password change, rate limits, DB sessions (idle + absolute, break-glass 1 h)
- [x] `getActor` (per-request cache; DISABLED → session deleted)
- [x] Test-only auth bypass (`NODE_ENV=test` + `DVT_TEST_AUTH=true`; boot refuses it otherwise)
- [x] Remove Basic Auth; proxy requires a session except `/login`, `/login/admin`, `/api/auth/*`, `/api/health`
- [x] `/login`, `/login/admin`, `/no-access`; security headers (HSTS, CSP, nosniff, Referrer-Policy, frame-ancestors)
- [x] Boot: break-glass account + bootstrap Entra System Admin
- **Checkpoint:** unauthenticated → 401/redirect everywhere but the public paths; break-glass sign-in with TOTP works locally; startup guard tests.

## P2.4 — Enforce on Phase 1 routes and pages
- [x] `src/lib/repos/**` (actor-scoped helpers); ESLint `no-restricted-imports` for Prisma
- [x] Every Phase 1 route through `src/lib/authz`; scope from the DB; 404 outside reach
- [x] BU-scoped pages `/bu/[slug]/…`, Phase 1 URL redirects, top bar (BU switcher, user menu), Reader read-only project view
- [x] `GET /api/me`, `GET /api/bus`
- [x] Authorization matrix test (route discovery from the filesystem) + IDOR tests
- **Checkpoint:** matrix test covers every route; Phase 1 tests pass as System Admin.

## P2.5 — Audit log
- [x] `audit()` writer inside the same transaction + stdout; events for every Phase 1 action
- [x] `GET /api/audit`, `GET /api/audit/export.csv`; `/admin/audit`, `/bu/[slug]/audit`
- [x] Retention + `audit.purged`
- **Checkpoint:** each action produces exactly one event with the right actor/BU; no seeded secret appears in any event.

## P2.6 — BUs, members, directory, admin
- [x] BU CRUD, owner transfer, archive, delete (A7), project move
- [x] Members API + UI (people picker, roles, Reader projects), P2 §1.4 enforced on the server
- [x] Graph client (client credentials), `GET /api/directory/users`, daily Entra sync job
- [x] Admin area: BUs, users, system admins (transfer), status page
- [ ] Break-glass password rotation / TOTP re-enrollment from Admin → System admins (moved to P2.9, D-069)
- **Checkpoint:** member-rule integration tests; Entra sync with mocked Graph; matrix rows.

## P2.7 — Reports: annotate and delete
- [x] Accept/unaccept (bulk, reason), acceptance rules (+ applied to new runs), effective status
- [x] Comments (threads, 15-min edit window), sign-off (+ revoke)
- [x] Soft delete, bulk delete, restore (System Admin), purge job
- [x] Report UI and exports updated
- **Checkpoint:** integration tests for each; matrix rows; audit events.

## P2.8 — Saved views
- [x] `SavedView` API (definition validated by zod), data endpoint, CSV export, Reader filtering
- [x] `/bu/[slug]/views`, `/bu/[slug]/views/[id]` with the 5 widgets, print view
- **Checkpoint:** view tests incl. Reader "N of M"; matrix rows.

## P2.9 — E2E, docs, release
- [ ] Playwright E2E (P2 §12 four journeys) with the test auth bypass
- [ ] Docs: `entra-setup.md`, `roles-and-permissions.md`, `break-glass.md`, `data-handling.md`, `deploy-aws.md` (HTTPS, secrets, egress), README, `.env.example`, ECS task definition
- [ ] Rate limits (directory search, exports) verified
- [ ] Break-glass password rotation and TOTP re-enrollment (from P2.6)
- **Checkpoint:** all unit, integration (full matrix) and E2E tests pass; Phase 1 tests pass; Docker image builds and starts with the new env.
