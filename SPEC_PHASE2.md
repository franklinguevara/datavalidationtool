# Data Validation Tool (DVT) — Phase 2 Specification: Enterprise Readiness

**Version:** 2.0 · **Builds on:** `SPEC.md` (Phase 1 MVP, delivered Dec 9 2026) · **Target delivery:** a few weeks after Phase 1
**Audience:** Claude Code (implementer) and the DVT team (reviewers)

Phase 2 turns the single-team MVP into a multi-team enterprise tool:

1. **Business Units (BUs)** that isolate projects, people and reports from each other.
2. **Microsoft Entra ID sign-in**, replacing the shared Basic Auth login.
3. **Roles and permissions** in the style of AWS IAM: named roles made of fine-grained permissions.
4. **Richer reports:** run now, annotate defects (comment, accept, sign off), delete reports, and saved report views across runs/projects.
5. **Audit log** of every security-relevant and data-changing action.

Everything in `SPEC.md` still applies unless this document changes it. Section references like "SPEC §8.2" point to the Phase 1 spec; "P2 §4" points to this one.

---

## 0. Decisions

### 0.1 Confirmed with the DVT team (Dec 8 2026)

| # | Topic | Decision |
|---|-------|----------|
| C1 | Timeline | Phase 2 is built **after** the Dec 9 Phase 1 delivery and delivered a few weeks later. It extends the existing codebase; no rebuild. |
| C2 | "Create / edit / delete reports" | **Create** = start a run manually ("Run now"). **Edit** = annotate a report (comment on defects, accept defects, sign off a run). **Delete** = remove a run report from history. **Plus** saved report views that combine/filter results across runs and projects. |
| C3 | Provisioning | **Entra ID decides who can sign in; DVT decides what they can do.** Only users/groups assigned to the DVT app in Entra can sign in. A first-time user has no access until a BU Owner/Admin gives them a role. Admins can also pre-add people by searching the Entra directory. |
| C4 | Visibility | Project Maintainers see **all** projects in their BU. Report Readers see **only the projects assigned to them**. |
| C5 | Multiple BUs | A person can belong to several BUs, with **one role per BU**. A BU switcher in the top bar changes context. |
| C6 | System Admins | **Exactly two**: one built-in emergency ("break-glass") account outside Entra ID, and one Entra user (the CIO). The system blocks a third. |
| C7 | Audit log | **Yes.** System Admins see all events; BU Owners/Admins see their BU's events. CSV export. |
| C8 | Report Reader rights | View reports of assigned projects, **export** CSV/JSON/print, see the **connection summary** (label, engine, host, database — never credentials), and **comment** on defects. Readers cannot accept defects, sign off, run, or delete. |

### 0.2 Decisions made in this spec — please review

| # | Topic | Decision | Why |
|---|-------|----------|-----|
| A1 | Who manages BUs and BU Owners | Only **System Admins** create, edit and delete BUs, and assign or transfer the BU Owner. | Matches the roles table; keeps one person accountable per BU. |
| A2 | BU Admins managing BU Admins | BU Admins **can** add, change and remove other BU Admins (not the Owner). | Your text says Admins work "like Owners" except for the Owner restriction. |
| A3 | Self-changes | Nobody can change or remove **their own** role. | Prevents accidental lock-out and self-escalation. |
| A4 | Assigning Readers to projects | Done by BU Owners/Admins (user management), not by Project Maintainers. | Maintainers "cannot create, edit and/or delete users". |
| A5 | Accepted defects | When every defect of a run is accepted, the run shows **"Passed with exceptions"**. An acceptance can optionally carry forward to future runs as an **acceptance rule** (with optional expiry date). | Daily runs would otherwise re-flag known, agreed differences every day. |
| A6 | Deleting reports | Soft delete: hidden immediately, restorable by a System Admin for 30 days, then purged. | Protects against accidental deletion of validation evidence. |
| A7 | Deleting a BU | Allowed only when the BU has no projects (System Admin moves or deletes them first). | Avoids cascading deletion of validation history. |
| A8 | Sign-in library | **Better Auth** (Microsoft provider + two-factor plugin), not Auth.js. | Auth.js is now maintained by the Better Auth team, which points new projects to Better Auth; it supports Entra single-tenant config and TOTP for the break-glass account. |
| A9 | Directory search & sync | DVT uses **Microsoft Graph with an application permission (`User.Read.All`, admin consent)**. A daily job deactivates DVT users who are disabled or deleted in Entra. | Works even for the break-glass admin (who has no Microsoft token) and keeps leavers out without manual clean-up. |
| A10 | Custom roles | Not supported. The five roles are fixed in code. | Not requested; keeps permissions auditable. |

---

## 1. Roles and permissions

### 1.1 Roles

| Role | Scope | How many | Assigned by |
|------|-------|----------|-------------|
| **System Admin** | Whole system | Exactly 2: one break-glass (local), one Entra user | Break-glass admin assigns/transfers the Entra System Admin; break-glass account is created at deployment |
| **BU Owner** | One BU | Exactly 1 per BU | System Admin |
| **BU Admin** | One BU | Any number | System Admin, BU Owner, BU Admin |
| **Project Maintainer** | One BU (all its projects) | Any number | System Admin, BU Owner, BU Admin |
| **Report Reader** | Assigned projects in one BU | Any number | System Admin, BU Owner, BU Admin |

A user has **at most one role per BU** (C5). System Admin is a global flag, separate from BU roles; System Admins can act in every BU without a membership.

### 1.2 Permissions

Permissions are named `resource:action` strings, like AWS IAM actions. Roles are fixed sets of permissions (A10). Code checks **permissions**, never role names, so the matrix below is the single source of truth.

| Permission | Meaning |
|------------|---------|
| `system:manageAdmins` | Assign/transfer the Entra System Admin |
| `bu:create`, `bu:update`, `bu:delete` | Manage business units |
| `bu:assignOwner` | Assign or transfer a BU Owner |
| `bu:read` | See the BU and switch into it |
| `user:readDirectory` | Search the Entra directory |
| `user:manageGlobal` | Deactivate, reactivate, delete DVT users system-wide |
| `member:read` | See BU members |
| `member:add`, `member:updateRole`, `member:remove` | Manage BU members (subject to the rules in §1.4) |
| `member:assignProjects` | Assign Report Readers to projects |
| `project:read` | See a project (overview, checks, SQL, schedule) |
| `project:create`, `project:update`, `project:delete` | Manage projects, connections, checks files, schedules |
| `project:move` | Move a project to another BU |
| `connection:readSummary` | See connection label, engine, host, database name (never secrets) |
| `connection:test` | Run "Test connection" |
| `report:read` | See run history and reports |
| `report:export` | Download CSV/JSON, print view |
| `report:run` | Start a run ("Run now") — "create report" |
| `report:delete` | Delete a run report (soft delete) |
| `report:restore` | Restore a soft-deleted report |
| `defect:comment` | Comment on defects |
| `defect:accept` | Accept / un-accept defects, create/delete acceptance rules |
| `report:signOff` | Sign off a run |
| `view:read` | See saved report views |
| `view:create`, `view:update`, `view:delete` | Manage saved report views |
| `audit:read` | See the audit log (scope per §6) |
| `audit:export` | Export the audit log |

### 1.3 Role → permission matrix

✅ = granted · — = not granted · "assigned" = only for projects assigned to the user

| Permission | System Admin | BU Owner | BU Admin | Project Maintainer | Report Reader |
|------------|:-:|:-:|:-:|:-:|:-:|
| `system:manageAdmins` | ✅ (break-glass only) | — | — | — | — |
| `bu:create` / `bu:update` / `bu:delete` | ✅ | — | — | — | — |
| `bu:assignOwner` | ✅ | — | — | — | — |
| `bu:read` | ✅ all | ✅ | ✅ | ✅ | ✅ |
| `user:readDirectory` | ✅ | ✅ | ✅ | — | — |
| `user:manageGlobal` | ✅ | — | — | — | — |
| `member:read` | ✅ | ✅ | ✅ | — | — |
| `member:add` / `member:updateRole` / `member:remove` | ✅ | ✅ (§1.4) | ✅ (§1.4) | — | — |
| `member:assignProjects` | ✅ | ✅ | ✅ | — | — |
| `project:read` | ✅ | ✅ | ✅ | ✅ | assigned |
| `project:create` / `update` / `delete` | ✅ | ✅ | ✅ | ✅ | — |
| `project:move` | ✅ | — | — | — | — |
| `connection:readSummary` | ✅ | ✅ | ✅ | ✅ | assigned |
| `connection:test` | ✅ | ✅ | ✅ | ✅ | — |
| `report:read` | ✅ | ✅ | ✅ | ✅ | assigned |
| `report:export` | ✅ | ✅ | ✅ | ✅ | assigned |
| `report:run` | ✅ | ✅ | ✅ | ✅ | — |
| `report:delete` | ✅ | ✅ | ✅ | ✅ | — |
| `report:restore` | ✅ | — | — | — | — |
| `defect:comment` | ✅ | ✅ | ✅ | ✅ | assigned |
| `defect:accept` | ✅ | ✅ | ✅ | ✅ | — |
| `report:signOff` | ✅ | ✅ | ✅ | ✅ | — |
| `view:read` | ✅ | ✅ | ✅ | ✅ | ✅ (results limited to assigned projects) |
| `view:create` / `update` / `delete` | ✅ | ✅ | ✅ | ✅ | — |
| `audit:read` / `audit:export` | ✅ all | ✅ BU | ✅ BU | — | — |

Report Readers see the project overview in read-only form: checks list and connection summary. They **cannot** see check SQL (C8 did not include it), schedules' edit controls, or any edit buttons.

### 1.4 Member management rules

Enforced on the server for every member change:

1. **Who can grant which role**
   - System Admin → any BU role, including Owner (via transfer, rule 3).
   - BU Owner → BU Admin, Project Maintainer, Report Reader.
   - BU Admin → BU Admin, Project Maintainer, Report Reader.
   - Maintainer / Reader → none.
2. **Owner protection:** only a System Admin can change, remove or replace the BU Owner. BU Admins cannot edit or remove the Owner.
3. **Exactly one Owner per BU:** creating a BU requires choosing its Owner. Changing the Owner is a **transfer**: the new Owner is set and the previous Owner becomes a BU Admin (default) or is removed (option in the dialog), in one transaction.
4. **No self-changes:** a user cannot change or remove their own role (A3). They can leave a BU only by asking an Owner/Admin.
5. **One role per BU:** adding someone who is already a member changes their role instead (if allowed).
6. **Reader project assignments:** when a member's role becomes Report Reader, the admin selects one or more projects. Changing away from Reader clears assignments.

### 1.5 System Admins (C6)

- **Break-glass admin (local):** created on first boot from `DVT_BREAKGLASS_USERNAME` and `DVT_BREAKGLASS_INITIAL_PASSWORD` (Secrets Manager). On first sign-in it must change the password and enroll an authenticator app (TOTP). Signs in at `/login/admin`, not through Entra.
- **Entra System Admin (the CIO):** an Entra user. Bootstrapped from `DVT_BOOTSTRAP_SYSTEM_ADMIN_OID` (Entra object ID) if set, otherwise assigned by the break-glass admin in **Admin → System admins**. Replacing the CIO is a **transfer** (old one loses the flag) done by the break-glass admin.
- **Hard limit:** database constraint allows at most one System Admin per auth type (one `LOCAL`, one `ENTRA`) — see §7. The UI has no "add System Admin" button, only "Transfer".
- Every break-glass sign-in is recorded in the audit log with severity `HIGH` and shown as a banner to the Entra System Admin on their next visit.
- `DVT_BREAKGLASS_ENABLED=false` disables the break-glass sign-in page entirely (the account stays for recovery by re-enabling).

---

## 2. Business Units

| Field | Notes |
|-------|-------|
| `name` | Unique, e.g., "Finance IT". |
| `slug` | URL-safe, unique, generated from name, editable once at creation. Used in URLs `/bu/{slug}/…`. |
| `description` | Optional. |
| `owner` | Exactly one (§1.4 rule 3). |
| `archivedAt` | Optional archive instead of delete; archived BUs are read-only and hidden from the switcher (System Admins can still open them). |

Behavior:
- Every project belongs to exactly one BU. All BU-scoped data (projects, runs, reports, views, audit events) is visible only to that BU's members with the right permission, plus System Admins.
- **Delete BU:** System Admin only; blocked while the BU has projects (A7). The dialog lists the projects and offers to move them (`project:move`) or archive the BU instead.
- **Move project** (System Admin): moves the project and its history to another BU. Report Reader assignments on the project are removed (they belonged to the old BU). Audit event records both BUs.
- **Migration from Phase 1:** the migration creates a BU named **"Default"** (slug `default`) and moves all existing projects into it. The Default BU has no Owner until a System Admin assigns one; until then only System Admins can open it. (This is the only time a BU may exist without an Owner; the UI shows a red "No owner" badge.)

---

## 3. Authentication

### 3.1 Microsoft Entra ID (primary)

- **Library:** Better Auth with its Microsoft provider (A8), configured **single-tenant** (`tenantId` = your Entra tenant). Check the installed version's docs for exact option names.
- **Entra app registration** (documented step by step in `docs/entra-setup.md`):
  - Platform: Web. Redirect URI: `https://<DVT host>/api/auth/callback/microsoft` (plus `http://localhost:3000/...` for dev).
  - Supported account types: **this organizational directory only**.
  - Delegated scopes for sign-in: `openid profile email offline_access User.Read`.
  - Application permission: **`User.Read.All`** with **admin consent** (A9) — used server-side only for directory search and the daily sync.
  - Credential: client secret (or certificate) stored in AWS Secrets Manager.
  - Enterprise application → Properties → **Assignment required = Yes**, then assign the users/groups who may sign in (C3). Users not assigned are stopped by Entra before reaching DVT.
- **User identity:** match users by the **`oid`** (object ID) and **`tid`** (tenant ID) claims — never by email, which can change or be reused. Reject tokens whose `tid` ≠ `ENTRA_TENANT_ID`.
- **First sign-in:**
  - If a DVT user with that `oid` exists (pre-added by an admin, status `INVITED`), mark it `ACTIVE` and update name/email.
  - Otherwise create the user with status `ACTIVE` and **no memberships**. They land on `/no-access`: "You're signed in, but you don't have access to any business unit yet. Ask your BU Owner or Admin to add you." (shows their name and email so they can share it).
- **Profile refresh:** name, email, job title, department updated from Entra on every sign-in and by the daily sync.

### 3.2 Break-glass sign-in (local)

- Page `/login/admin` (small "Emergency admin sign-in" link under the Microsoft button on `/login`).
- Username + password + TOTP code (Better Auth two-factor plugin). Passwords hashed with the library's default (scrypt/argon2), minimum 16 characters.
- Rate limit: 5 failed attempts per 15 minutes per username and per IP → locked for 15 minutes; each failure audited.
- Only one local account ever exists; there is no local sign-up.

### 3.3 Sessions

- Database-backed sessions (revocable). Cookie: `HttpOnly`, `Secure`, `SameSite=Lax`.
- Absolute lifetime `DVT_SESSION_MAX_HOURS` (default 12), idle timeout `DVT_SESSION_IDLE_MINUTES` (default 60). Break-glass sessions: 1 hour absolute.
- On every request the session's user is loaded with status and memberships (cached per request). If the user is `DISABLED`, the session is rejected and deleted.
- Deactivating a user, removing their last membership, or changing their role takes effect on their **next request** (no stale permissions in tokens).
- Sign-out ends the DVT session (Entra session is left alone; optional "Sign out of Microsoft too" link to the Entra logout URL).

### 3.4 Directory search and sync (Microsoft Graph)

- Server-side Graph client using the **client-credentials** flow (`@azure/msal-node` or plain fetch). Token cached until expiry.
- **People picker** (`GET /api/directory/users?q=`), permission `user:readDirectory`:
  - Calls `GET https://graph.microsoft.com/v1.0/users?$search="displayName:{q}" OR "mail:{q}" OR "userPrincipalName:{q}"&$select=id,displayName,mail,userPrincipalName,jobTitle,department,accountEnabled&$top=20` with header `ConsistencyLevel: eventual`.
  - Minimum 2 characters, debounced 300 ms, results show name, email, job title, department; disabled accounts are shown greyed out and cannot be added.
  - Adding a person creates (or reuses) a DVT user with `entraOid`, status `INVITED` until first sign-in.
  - The UI reminds admins: "The person must also be assigned to the DVT app in Entra to sign in."
- **Daily sync job** (pg-boss cron `DVT_ENTRA_SYNC_CRON`, default `15 2 * * *` UTC): for all DVT users with an `entraOid`, fetch `accountEnabled`, `displayName`, `mail` in Graph `$batch` requests (20 per batch). If the user is disabled or not found (404): set status `DISABLED`, delete sessions, audit event `user.disabledByEntraSync`. Re-enabled in Entra → back to `ACTIVE` on the next sync or sign-in. Memberships are kept so access returns if the account is re-enabled.
- If Graph is unreachable, the people picker shows an error and the sync job retries next day; sign-in is unaffected.

### 3.5 Replaces Phase 1 Basic Auth

Remove `DVT_AUTH_USER`, `DVT_AUTH_PASSWORD`, `DVT_AUTH_DISABLED` and the Basic Auth middleware. All pages and API routes require a session except `/login`, `/login/admin`, `/api/auth/*` and `/api/health`.

---

## 4. Authorization (enforcement)

This is the most security-critical part of Phase 2. Rules:

1. **One central module** `src/lib/authz/`:
   - `permissions.ts` — the matrix from §1.3 as data.
   - `getActor(request)` → `{ user, isSystemAdmin, memberships: Map<buId, role>, readerProjectIds: Map<buId, Set<projectId>> }`.
   - `can(actor, permission, scope)` where `scope` is `{ buId }` or `{ buId, projectId }`. Pure function, fully unit-tested.
   - `requirePermission(actor, permission, scope)` → throws `ForbiddenError` (HTTP 403) or `NotFoundError` (404).
2. **Resolve scope from the database, never from the client.** For any `runId`, `checkResultId`, `defectId`, `projectId` or `viewId` in a URL or body, load the record, read its `buId`/`projectId`, then check. Never trust a `buId` sent by the browser.
3. **404 for resources outside the actor's reach** (don't reveal that another BU's project exists); 403 only when the actor can see the resource but not perform the action.
4. **Scoped queries:** list endpoints use repository helpers (`listProjectsForActor`, `listRunsForActor`, …) that always add the BU filter and, for Readers, the assigned-projects filter. Route handlers must not call Prisma directly for BU-scoped models — add an ESLint rule (`no-restricted-imports` of the Prisma client outside `src/lib/repos/**` and `src/lib/jobs/**`).
5. **Server actions and route handlers both enforce.** Hidden buttons in the UI are a convenience only.
6. **Scheduled runs** execute as the system actor (no user), recorded as actor `system` in the audit log.
7. **Exports and saved views** apply the same filters (a Reader's CSV only contains assigned projects).

---

## 5. Reports: run, annotate, delete, saved views (C2)

### 5.1 Run now ("create report")
Same as Phase 1 (`POST /api/projects/:id/runs`), now requiring `report:run`. The run records `triggeredByUserId`.

### 5.2 Annotations ("edit report")

**Defect comments** (`defect:comment`):
- Threaded comments on any stored defect, and a general comments thread per check result.
- Plain text (markdown rendered safely, no HTML), max 4,000 chars. Authors can edit/delete their own comments for 15 minutes; afterwards immutable. All changes audited.

**Defect acceptance** (`defect:accept`):
- A defect is `OPEN` (default) or `ACCEPTED`. Accepting requires a **reason** (min 10 chars) and records who/when.
- Bulk accept: select defects in the defect table (or "all defects of this type in this check") → accept with one reason.
- **"Also accept in future runs"** checkbox creates an **acceptance rule** (A5): `{ projectId, checkName, defectType, key (optional), column (optional), reason, expiresAt (optional), createdBy }`. New runs auto-mark matching defects `ACCEPTED` with `acceptedByRuleId`. Rules are listed on the project page (tab "Accepted differences") where they can be disabled or deleted (`defect:accept`).
- Un-accept is allowed (back to `OPEN`), audited.

**Effective status** (recomputed whenever acceptance changes):
- Check: `PASS` (no defects) · `FAIL` · `ERROR` · **`ACCEPTED`** — has defects, all stored defects accepted **and** `defectCount == defectsStored` (if defects were capped, it cannot be fully accepted and stays `FAIL`).
- Run: `PASSED` · `FAILED` · `ERROR` · **`PASSED_WITH_EXCEPTIONS`** — every check is `PASS` or `ACCEPTED`, at least one `ACCEPTED`.
- The original computed status from the run is kept (`rawStatus`) and shown in the report header ("Originally: Failed").

**Run sign-off** (`report:signOff`):
- Button "Sign off this run" with a required note → records user, timestamp, note; shown as a green banner in the report and in exports. Allowed for any final status; a `FAILED` run requires ticking "I confirm the open defects are understood".
- One sign-off per run; can be revoked by the signer or an Owner/Admin/System Admin (audited).

### 5.3 Delete reports (`report:delete`)
- Soft delete (A6): sets `deletedAt`, `deletedByUserId`; the run disappears from lists, views and exports. Confirmation dialog requires typing `delete`.
- Bulk delete from the runs history (select rows).
- System Admins see "Deleted reports" in **Admin** and can restore within `DVT_DELETED_REPORT_RETENTION_DAYS` (default 30). The retention job purges older soft-deleted runs (and their defects, comments, sign-offs).
- Phase 1's automatic retention (`DVT_RUN_RETENTION_DAYS`) still applies and is audited as actor `system`.

### 5.4 Saved report views
A saved view is a named, reusable report across runs and/or projects in **one BU**.

| Field | Notes |
|-------|-------|
| `name`, `description` | |
| `projectIds` | One or more projects in the BU; or "all projects in BU". |
| `timeRange` | Relative (`last 24h`, `last 7 days`, `last 30 days`) or absolute dates. |
| `filters` | Run trigger (manual/scheduled), run status, check names, defect types, include accepted defects (yes/no). |
| `visibility` | `PRIVATE` (creator only) or `BU` (everyone in the BU with `view:read`). |
| `layout` | Which widgets to show (all on by default). |

Widgets (rendered from live data each time the view opens — views store **definitions**, not copies of data):
1. **Latest status per project** — table: project, last run time, status, defects open/accepted, signed off yes/no.
2. **Run status over time** — chart of run results per day per project.
3. **Defects by type over time** — stacked counts.
4. **Top failing checks** — checks with most failing runs in the range.
5. **Runs list** — all matching runs with links to their reports.

Export: CSV of widget 1 and widget 5; print view. For Report Readers, the view's results silently include only their assigned projects, with a note "Showing N of M projects you have access to".

Pages: `/bu/{slug}/views` (list) and `/bu/{slug}/views/{id}`. Create/edit in a side sheet.

---

## 6. Audit log (C7)

**Recorded events** (minimum set; `action` naming `resource.verb`):
- Auth: `auth.signIn`, `auth.signInFailed`, `auth.signOut`, `auth.breakGlassSignIn` (HIGH), `auth.passwordChanged`, `auth.totpEnrolled`.
- System/BU: `system.adminTransferred`, `bu.created`, `bu.updated`, `bu.archived`, `bu.deleted`, `bu.ownerTransferred`.
- Users/members: `user.invited`, `user.activated`, `user.disabled`, `user.disabledByEntraSync`, `user.reactivated`, `user.deleted`, `member.added`, `member.roleChanged`, `member.removed`, `member.projectsAssigned`.
- Projects: `project.created`, `project.updated` (field-level diff), `project.deleted`, `project.moved`, `connection.updated` (secrets shown only as "changed"), `connection.tested`, `checks.fileUploaded`, `schedule.updated`, `check.toggled`.
- Reports: `run.started` (manual: user; scheduled: system), `run.completed`, `report.exported`, `report.deleted`, `report.restored`, `report.purged`, `defect.commented`, `defect.accepted`, `defect.unaccepted`, `acceptanceRule.created/updated/deleted`, `run.signedOff`, `run.signOffRevoked`.
- Views: `view.created/updated/deleted`.
- Audit: `audit.exported`.

**Event fields:** `id`, `occurredAt`, `actorType` (`USER` | `SYSTEM`), `actorUserId`, `actorLabel` (name + email at the time), `buId` (nullable for system-level events), `action`, `severity` (`INFO` | `HIGH`), `targetType`, `targetId`, `targetLabel`, `details` JSON (before/after for changes; **never secrets**), `ip`, `userAgent`, `requestId`.

**Rules:**
- Append-only: no update or delete API. The retention job deletes events older than `DVT_AUDIT_RETENTION_DAYS` (default 365) and logs one `audit.purged` summary event.
- Writes happen in the **same transaction** as the change they describe where possible, so a change without an audit record cannot happen.
- Audit events are also written to stdout as structured logs (CloudWatch), so they survive even if the DB is restored.
- UI: `/admin/audit` (all, System Admin) and `/bu/{slug}/audit` (BU Owner/Admin). Filters: date range, actor, action, target type, severity. Paginated (50/page). CSV export (audited).

---

## 7. Data model changes (Prisma)

Better Auth generates its own tables (user, session, account, verification, two-factor). **Extend its `user` table** with the DVT fields below via the library's additional-fields mechanism rather than creating a second users table. Check the installed Better Auth version's docs for the Prisma adapter and schema generation command.

```prisma
enum AuthType       { ENTRA LOCAL }
enum UserStatus     { INVITED ACTIVE DISABLED }
enum BuRole         { OWNER ADMIN MAINTAINER READER }
enum DefectStatus   { OPEN ACCEPTED }
enum ViewVisibility { PRIVATE BU }
enum ActorType      { USER SYSTEM }
enum AuditSeverity  { INFO HIGH }

// Fields added to Better Auth's User model
model User {
  // ...Better Auth fields (id, name, email, emailVerified, image, createdAt, updatedAt)
  authType        AuthType   @default(ENTRA)
  entraOid        String?    @unique
  entraTenantId   String?
  status          UserStatus @default(INVITED)
  isSystemAdmin   Boolean    @default(false)
  jobTitle        String?
  department      String?
  lastSignInAt    DateTime?
  memberships     BuMembership[]
  projectAccess   ProjectAccess[]
}

model BusinessUnit {
  id          String   @id @default(cuid())
  name        String   @unique
  slug        String   @unique
  description String?
  archivedAt  DateTime?
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  memberships BuMembership[]
  projects    Project[]
  views       SavedView[]
}

model BuMembership {
  id        String   @id @default(cuid())
  buId      String
  bu        BusinessUnit @relation(fields: [buId], references: [id], onDelete: Cascade)
  userId    String
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  role      BuRole
  addedById String?
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  @@unique([buId, userId])           // one role per BU (C5)
}

model ProjectAccess {                  // Report Reader assignments (C4)
  id        String   @id @default(cuid())
  projectId String
  project   Project  @relation(fields: [projectId], references: [id], onDelete: Cascade)
  userId    String
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  createdAt DateTime @default(now())
  @@unique([projectId, userId])
}

// Project (existing) gains:
//   buId String  + relation to BusinessUnit, @@index([buId])
//   acceptanceRules AcceptanceRule[]

// Run (existing) gains:
//   rawStatus          RunStatus        // original computed status
//   status             RunStatus        // effective status; add PASSED_WITH_EXCEPTIONS to the enum
//   triggeredByUserId  String?
//   deletedAt          DateTime?
//   deletedByUserId    String?
//   signOff            RunSignOff?

// CheckResult (existing) gains:
//   rawStatus CheckStatus, status CheckStatus (add ACCEPTED to the enum)
//   defectsAccepted Int @default(0)

// Defect (existing) gains:
//   status            DefectStatus @default(OPEN)
//   acceptedById      String?
//   acceptedAt        DateTime?
//   acceptanceReason  String?
//   acceptedByRuleId  String?
//   comments          DefectComment[]

model DefectComment {
  id            String   @id @default(cuid())
  defectId      String?             // null = comment on the check result thread
  checkResultId String
  authorId      String
  body          String
  createdAt     DateTime @default(now())
  editedAt      DateTime?
  deletedAt     DateTime?
  @@index([checkResultId])
  @@index([defectId])
}

model AcceptanceRule {
  id          String   @id @default(cuid())
  projectId   String
  project     Project  @relation(fields: [projectId], references: [id], onDelete: Cascade)
  checkName   String
  defectType  String
  key         Json?
  column      String?
  reason      String
  expiresAt   DateTime?
  enabled     Boolean  @default(true)
  createdById String
  createdAt   DateTime @default(now())
  @@index([projectId, checkName])
}

model RunSignOff {
  id          String   @id @default(cuid())
  runId       String   @unique
  signedById  String
  note        String
  signedAt    DateTime @default(now())
  revokedAt   DateTime?
  revokedById String?
}

model SavedView {
  id          String   @id @default(cuid())
  buId        String
  bu          BusinessUnit @relation(fields: [buId], references: [id], onDelete: Cascade)
  name        String
  description String?
  definition  Json        // projectIds | "ALL", timeRange, filters, layout — validated by zod
  visibility  ViewVisibility @default(BU)
  createdById String
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  @@unique([buId, name])
}

model AuditEvent {
  id          String   @id @default(cuid())
  occurredAt  DateTime @default(now())
  actorType   ActorType
  actorUserId String?
  actorLabel  String
  buId        String?
  action      String
  severity    AuditSeverity @default(INFO)
  targetType  String?
  targetId    String?
  targetLabel String?
  details     Json?
  ip          String?
  userAgent   String?
  requestId   String?
  @@index([buId, occurredAt])
  @@index([actorUserId, occurredAt])
  @@index([action, occurredAt])
}
```

**Database constraints added with raw SQL in the migration** (Prisma can't express partial unique indexes):

```sql
-- At most one System Admin per auth type → exactly one LOCAL + one ENTRA (C6)
CREATE UNIQUE INDEX one_sysadmin_per_authtype ON "user" ("authType") WHERE "isSystemAdmin" = true;
-- Exactly one Owner per BU (at most one enforced here; "at least one" enforced in app logic, except the migrated Default BU)
CREATE UNIQUE INDEX one_owner_per_bu ON "BuMembership" ("buId") WHERE role = 'OWNER';
```

(Adjust table/column names to whatever Prisma/Better Auth generates.)

**Phase 1 migration steps:** create `BusinessUnit` "Default", set every `Project.buId` to it, backfill `Run.rawStatus = status`, `CheckResult.rawStatus = status`, `Defect.status = OPEN`.

---

## 8. User interface changes

### 8.1 Global
- `/login`: product name, "Sign in with Microsoft" button, small "Emergency admin sign-in" link.
- `/login/admin`: username, password, TOTP; forced password change + TOTP enrollment on first use.
- `/no-access`: explained in §3.1.
- **Top bar:** BU switcher (lists the user's BUs with their role; System Admins see all BUs + "Admin"), user menu (name, email, role in current BU, sign out).
- After sign-in: go to the last-used BU, or the only BU, or a BU picker.
- URLs become BU-scoped: `/bu/{slug}/projects`, `/bu/{slug}/projects/{id}`, `/bu/{slug}/projects/{id}/runs/{runId}`, `/bu/{slug}/views`, `/bu/{slug}/members`, `/bu/{slug}/audit`. Phase 1 URLs redirect to the Default BU equivalent.
- Controls the actor lacks permission for are **hidden** (not just disabled), except where a disabled control with a tooltip helps ("Only the BU Owner can be changed by a System Admin").

### 8.2 BU pages
- **Projects** (existing list): scoped to BU; Readers see only assigned projects; "New project" visible with `project:create`.
- **Project overview** (existing): Readers get the read-only version (§1.3 note). New tab **Accepted differences** (acceptance rules). For Owners/Admins, a **Readers** panel listing Report Readers assigned to this project (shortcut to member management).
- **Run report** (existing) gains: effective vs original status; sign-off banner/button; defect checkboxes + bulk accept; accept/un-accept per defect with reason; comment threads (side panel per defect, thread per check); delete report button.
- **Runs history** gains: multi-select + bulk delete; filter "include signed-off only".
- **Members** (`/bu/{slug}/members`, `member:read`):
  - Table: name, email, job title, role, status (Invited/Active/Disabled), assigned projects (Readers), last sign-in, added by.
  - "Add people": Entra people picker (multi-select) → role → (Reader) projects → Add.
  - Row actions: change role, edit project assignments, remove. Owner row shows a lock icon for non-System-Admins.
- **Views** (§5.4) and **Audit** (§6).

### 8.3 Admin area (`/admin`, System Admin only)
- **Business units:** list (name, owner, members count, projects count, archived), create (name, description, owner via people picker), edit, transfer owner, archive, delete (A7), move projects.
- **Users:** all DVT users across BUs, with status, auth type, BUs and roles; actions: deactivate, reactivate, delete (removes memberships; audit events keep the label), view memberships.
- **System admins:** shows the two slots (Break-glass, Entra). Break-glass admin can transfer the Entra slot; break-glass can rotate its own password and re-enroll TOTP.
- **Deleted reports:** restore within retention.
- **Audit log:** all events.
- **Settings / status:** Entra configuration check (can get a Graph token, tenant ID), last directory sync time and result, worker status.

---

## 9. API changes

All existing endpoints now require a session and check permissions (§4). Changed/added endpoints:

| Method & path | Permission |
|---------------|------------|
| `GET /api/me` | session — user, isSystemAdmin, memberships, current BU permissions (drives UI visibility) |
| `GET /api/bus` | `bu:read` (own BUs; all for System Admin) |
| `POST /api/bus` · `PATCH /api/bus/:id` · `DELETE /api/bus/:id` | `bu:create` / `bu:update` / `bu:delete` |
| `POST /api/bus/:id/owner` | `bu:assignOwner` — body `{ userId or entraOid, previousOwner: 'ADMIN' \| 'REMOVE' }` |
| `GET /api/directory/users?q=` | `user:readDirectory` |
| `GET /api/bus/:id/members` | `member:read` |
| `POST /api/bus/:id/members` | `member:add` — `{ entraOid, role, projectIds? }` (§1.4 rules) |
| `PATCH /api/bus/:id/members/:memberId` | `member:updateRole` / `member:assignProjects` |
| `DELETE /api/bus/:id/members/:memberId` | `member:remove` |
| `GET /api/admin/users` · `PATCH /api/admin/users/:id` · `DELETE /api/admin/users/:id` | `user:manageGlobal` |
| `POST /api/admin/system-admins/transfer` | `system:manageAdmins` |
| `POST /api/projects/:id/move` | `project:move` |
| `GET /api/projects` | now `?bu=slug`, scoped per §4 |
| `POST /api/projects` | `project:create` in body `buId` (verified against actor) |
| `POST /api/runs/:id/defects/accept` · `/unaccept` | `defect:accept` — `{ defectIds \| { checkResultId, type }, reason, createRule?, ruleExpiresAt? }` |
| `GET/POST/PATCH/DELETE /api/projects/:id/acceptance-rules[/:ruleId]` | `report:read` (GET) / `defect:accept` |
| `GET/POST /api/check-results/:id/comments` · `PATCH/DELETE /api/comments/:id` | `report:read` / `defect:comment` (own comments) |
| `POST /api/runs/:id/sign-off` · `DELETE /api/runs/:id/sign-off` | `report:signOff` |
| `DELETE /api/runs/:id` · `POST /api/runs/bulk-delete` | `report:delete` |
| `POST /api/admin/runs/:id/restore` | `report:restore` |
| `GET/POST /api/bus/:id/views` · `GET/PATCH/DELETE /api/views/:id` · `GET /api/views/:id/data` · `GET /api/views/:id/export.csv` | `view:*` |
| `GET /api/audit?bu=&…` · `GET /api/audit/export.csv` | `audit:read` / `audit:export` |

---

## 10. Security requirements (additions to SPEC §9)

- **Authorization tests are mandatory** (§12). No endpoint ships without being in the authorization matrix test.
- **CSRF:** rely on the auth library's protection plus `SameSite=Lax`; all state-changing endpoints are non-GET.
- **Security headers:** HSTS, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `frame-ancestors 'none'`, a CSP that allows only self + Microsoft login redirects.
- **Rate limits:** sign-in (§3.2), directory search (30/min/user), exports (10/min/user).
- **Test-only auth bypass** (for automated tests) is allowed only when `NODE_ENV=test` **and** `DVT_TEST_AUTH=true`; the app refuses to boot in production if `DVT_TEST_AUTH` is set.
- **Secrets:** Entra client secret, `BETTER_AUTH_SECRET`, break-glass initial password come from Secrets Manager; never logged.
- **PII:** audit and user tables contain names/emails — note this in `docs/data-handling.md`; no other new PII.

---

## 11. Infrastructure & configuration

**New env vars**

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `BETTER_AUTH_SECRET` | yes | — | Session/signing secret (≥ 32 random bytes). |
| `BETTER_AUTH_URL` | yes | — | Public base URL, e.g., `https://dvt.company.com`. |
| `ENTRA_TENANT_ID` | yes | — | Directory (tenant) ID. |
| `ENTRA_CLIENT_ID` | yes | — | Application (client) ID. |
| `ENTRA_CLIENT_SECRET` | yes | — | Client secret (or use certificate variables). |
| `DVT_BREAKGLASS_USERNAME` | yes | — | Local emergency admin username. |
| `DVT_BREAKGLASS_INITIAL_PASSWORD` | yes (first boot) | — | Must be changed at first sign-in. |
| `DVT_BREAKGLASS_ENABLED` | no | `true` | Hide/disable `/login/admin`. |
| `DVT_BOOTSTRAP_SYSTEM_ADMIN_OID` | no | — | Entra object ID of the CIO for first boot. |
| `DVT_SESSION_MAX_HOURS` | no | `12` | |
| `DVT_SESSION_IDLE_MINUTES` | no | `60` | |
| `DVT_ENTRA_SYNC_CRON` | no | `15 2 * * *` | Daily directory sync (UTC). |
| `DVT_AUDIT_RETENTION_DAYS` | no | `365` | |
| `DVT_DELETED_REPORT_RETENTION_DAYS` | no | `30` | |

**Removed:** `DVT_AUTH_USER`, `DVT_AUTH_PASSWORD`, `DVT_AUTH_DISABLED`.

**AWS changes** (update `docs/deploy-aws.md`):
- New Secrets Manager entries for the variables above.
- ALB must serve HTTPS (secure cookies + Entra redirect URI); keep HTTP → HTTPS redirect.
- ECS task needs outbound HTTPS to `login.microsoftonline.com` and `graph.microsoft.com`.
- If ALB OIDC was enabled in Phase 1 as a stopgap, remove it (DVT now handles sign-in itself).

**New docs:** `docs/entra-setup.md` (app registration, permissions, admin consent, assignment required, redirect URIs), `docs/roles-and-permissions.md` (the matrix from §1.3 in plain language for BU Owners), `docs/break-glass.md` (when and how to use the emergency account, rotation).

---

## 12. Testing

**Unit**
- `authz/can`: every permission × every role × scope (own BU, other BU, assigned project, unassigned project) — generated from the matrix, so a matrix change forces a test update.
- Member rules (§1.4): who can grant what, Owner protection, no self-changes, one role per BU, Owner transfer, Reader assignments cleared on role change.
- System Admin limit: third admin rejected (DB constraint + app check).
- Effective status computation incl. capped defects (§5.2), acceptance-rule matching and expiry.
- Saved view definition validation and Reader filtering.

**Integration (API, against the test DB, using the test-only auth bypass)**
- **Authorization matrix test:** for every endpoint in §9 (and every Phase 1 endpoint), for each role (System Admin, Owner, Admin, Maintainer, Reader-assigned, Reader-unassigned, member of another BU, no-membership user, disabled user, anonymous) → expected status code (200/201/204, 403, 404, 401). Table-driven; fails if a new route is added without a row (route list discovered from the filesystem).
- IDOR: IDs from BU A requested by a BU B member → 404 for runs, check results, defects, comments, views, acceptance rules, exports.
- Audit: each action in §6 produces exactly one event with the right actor/BU, and no secret values appear in any event (scan for seeded secrets).
- Entra sync with a mocked Graph: disabled user → sessions deleted, status `DISABLED`, event recorded.
- Migration from a Phase 1 database snapshot: projects land in Default BU, history intact.

**End-to-end (Playwright, test auth bypass)**
- Owner adds a Maintainer and a Reader (with one project) → Reader sees only that project, can comment and export, cannot accept or run.
- Maintainer accepts all defects of a run with a rule → run shows "Passed with exceptions"; next run auto-accepts.
- Admin cannot edit the Owner; System Admin transfers ownership.
- Delete report → gone from lists; System Admin restores it.

**Manual (against a real Entra tenant, before release)**
- Unassigned Entra user cannot sign in; assigned user without membership lands on `/no-access`; after being added, sees the BU.
- Disable a user in Entra → after sync, DVT access is gone.
- Break-glass sign-in with TOTP; audit event + banner for the CIO.

---

## 13. Acceptance criteria (Phase 2 "done")

1. Users sign in with Microsoft Entra ID (single tenant); unassigned users are blocked by Entra; Basic Auth is gone.
2. Exactly two System Admins can exist (break-glass + one Entra user), enforced by the database.
3. System Admins can create, edit, archive and delete (empty) BUs, assign/transfer BU Owners and move projects between BUs.
4. BU Owners and BU Admins can add people from the Entra directory and assign roles per the matrix; BU Admins cannot change or remove the Owner; nobody can change their own role.
5. Every user sees only the BUs they belong to; Maintainers see all projects in their BU; Readers see only assigned projects; cross-BU access returns 404.
6. Maintainers and above can run, annotate (comment, accept with reason, acceptance rules, sign off), and delete reports; Readers can view, export, see connection summaries and comment.
7. Saved report views work across projects and runs within a BU and respect Reader restrictions.
8. Every action listed in §6 is in the audit log, visible to the right people, exportable, and free of secrets.
9. Users disabled in Entra cannot start a new DVT session (Entra blocks the sign-in), and any existing session ends at the next daily sync at the latest.
10. Existing Phase 1 data is migrated into the Default BU without loss.
11. All unit, integration (including the full authorization matrix) and E2E tests pass; Phase 1 tests still pass.
