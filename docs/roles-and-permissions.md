# Roles and permissions

For BU Owners and Admins. SPEC_PHASE2 §1. The single source of truth in the code is
`src/lib/authz/permissions.ts`; this page explains it in plain language.

## The idea

- DVT is split into **business units (BUs)**. Every project, run, report, saved view and audit event belongs to one BU.
- People get a **role in a BU** (one role per BU). Someone can be an Admin in one BU and a Reader in another.
- If you are not a member of a BU, DVT behaves as if it does not exist: its pages and links answer "not found".
- **System Admins** (two people at most) manage the whole installation.

## Roles

| Role | In short |
|------|----------|
| **System Admin** | Creates and archives BUs, appoints each BU's Owner, manages users, sees every BU and the global audit log, restores deleted reports, moves projects between BUs. |
| **BU Owner** | Runs the BU: everything a BU Admin can do. Exactly one per BU; only a System Admin can change the Owner. |
| **BU Admin** | Manages members (adds people, changes roles, assigns projects to Readers) and the BU's audit log, plus everything a Maintainer can do. Cannot change or remove the Owner. |
| **Project Maintainer** | Works on every project in the BU: create, edit, delete projects (workspaces); connections; query sets; rule sets; monitors and their schedules; run now; set tiers and accept defects; review rule suggestions; sign off; delete reports; saved views. |
| **Report Reader** | Sees only the projects assigned to them: monitors, reports (with tiers and rule names), exports (CSV, JSON, print), connection summaries, and can comment. Cannot see query sets (SQL) or rule set YAML, run, set tiers, accept, sign off or delete. |

## What each role can do

| Action | System Admin | Owner | Admin | Maintainer | Reader |
|--------|:-:|:-:|:-:|:-:|:-:|
| See the BU and its project list | ✅ | ✅ | ✅ | ✅ | assigned projects only |
| See a project (monitors board, connection summaries, runs) | ✅ | ✅ | ✅ | ✅ | assigned, read-only |
| Create / edit / delete projects and connections | ✅ | ✅ | ✅ | ✅ | — |
| Query sets: see the SQL, upload / replace / delete, compare versions | ✅ | ✅ | ✅ | ✅ | — |
| Test a connection | ✅ | ✅ | ✅ | ✅ | — |
| Run now | ✅ | ✅ | ✅ | ✅ | — |
| See monitors (schedule, window, last run) | ✅ | ✅ | ✅ | ✅ | assigned, no SQL |
| Create / edit / delete / run monitors | ✅ | ✅ | ✅ | ✅ | — |
| Rule sets: read the YAML, create / edit / delete, dry run | ✅ | ✅ | ✅ | ✅ | — (sees tiers and rule names only) |
| Apply current rules to a run (re-classify) | ✅ | ✅ | ✅ | ✅ | — |
| Read reports and match statistics, export CSV/JSON, matched keys, print | ✅ | ✅ | ✅ | ✅ | assigned |
| Comment on checks and defects | ✅ | ✅ | ✅ | ✅ | assigned |
| Set a difference's tier (single, bulk, same pattern) | ✅ | ✅ | ✅ | ✅ | — |
| Rule suggestions: see, accept into a rule set, dismiss, snooze | ✅ | ✅ | ✅ | ✅ | — |
| Accept / un-accept defects, acceptance rules | ✅ | ✅ | ✅ | ✅ | — |
| Sign off a run | ✅ | ✅ | ✅ | ✅ | — |
| Revoke a sign-off | ✅ | ✅ | ✅ | own sign-off | — |
| Delete a report | ✅ | ✅ | ✅ | ✅ | — |
| Restore a deleted report | ✅ | — | — | — | — |
| Saved views: open | ✅ | ✅ | ✅ | ✅ | ✅ (assigned projects only) |
| Saved views: create / edit / delete | ✅ | ✅ | ✅ | ✅ | — |
| Members: see, add, change roles, remove, assign Reader projects | ✅ | ✅ | ✅ | — | — |
| Search the company directory (people picker) | ✅ | ✅ | ✅ | — | — |
| BU audit log (view, export) | ✅ | ✅ | ✅ | — | — |
| Create / archive / delete BUs, appoint the Owner | ✅ | — | — | — | — |
| Move a project to another BU | ✅ | — | — | — | — |
| Manage users across BUs, global audit log | ✅ | — | — | — | — |

An **archived** BU is read-only: members can still read reports and export, nobody can change anything until a
System Admin un-archives it.

## Member management rules

1. **Who can grant which role.** Owners and Admins can make people BU Admins, Maintainers or Readers. Only a
   System Admin can appoint an Owner.
2. **Owner protection.** Admins cannot change or remove the Owner.
3. **Exactly one Owner.** Changing the Owner is a transfer done by a System Admin: the previous Owner becomes an
   Admin (or is removed, if chosen).
4. **No self-changes.** Nobody can change or remove their own role; ask another Owner/Admin.
5. **One role per BU.** Adding an existing member changes their role instead.
6. **Readers need projects.** Making someone a Reader requires choosing their projects; changing them to another
   role clears the list.

## Adding someone

**Members → Add member**, search by name or email (the company directory), choose the role (and projects for a
Reader). People who have never signed in appear as *Invited* until their first sign-in. They must also be assigned to
the DVT application in Entra (`docs/entra-setup.md` §4), or Microsoft will not let them in.

## Statuses and accepting differences

Every difference has a tier: **Expected** (explained by a rule or accepted), **Review** (not explained: the default
when no rule applies) or **Extreme** (blocks cutover). A run is **Failed** when any difference is Extreme, **Needs
review** when any is Review, **Passed with exceptions** when all are Expected, and **Passed** when there are none.
**Couldn't run** means a query or connection failed; **Data not ready** means the monitor's freshness check never
passed.

A Maintainer can **accept** defects that are expected (for example a column renamed on purpose), with a reason of at
least 10 characters. Accepted defects count as Expected, so a check whose defects are all accepted shows **Expected
only**, and a run whose differences are all Expected shows **Passed with exceptions** (the report also shows the
original status). Ticking **Also accept in future
runs** creates an *acceptance rule* (project page → Accepted differences); rules apply to runs that start later and can
be disabled, given an expiry date, or deleted. Every acceptance is in the audit log.

## Setting tiers and rule suggestions

A Maintainer can **set the tier** of a difference (Expected, Review or Extreme) with a reason of at least 10
characters: one difference, a selection, or every difference in the same check and column with the same detected
pattern. The tier the rules gave is kept, so **Apply current rules** never overwrites a person's decision, and the
report shows who set it. When several decisions agree (by default 5 decisions from at least 2 runs, a bulk action
counting once per run), the **Rule suggestions** tab proposes a rule, with examples and how many current Review
differences it would change. Suggestions never apply on their own: accepting one needs `ruleSet:update` and writes a
new version of the chosen rule set; it then applies to runs that start later. Dismissed suggestions come back only when
their evidence doubles. See `docs/rules.md`.

## Permission names

What the code checks (`src/lib/authz/permissions.ts`), for reading the audit log and API errors. "Maintainer+" means
Maintainer, Admin and Owner (System Admins hold everything).

| Permission | Who |
|------------|-----|
| `bu:read`, `view:read` | every member |
| `project:read`, `connection:readSummary`, `monitor:read`, `report:read`, `report:export`, `defect:comment` | Maintainer+; Readers on assigned projects |
| `project:create`, `project:update`, `project:delete`, `connection:create`, `connection:update`, `connection:delete`, `connection:test` | Maintainer+ |
| `querySet:read`, `querySet:create`, `querySet:update`, `querySet:delete` | Maintainer+ |
| `ruleSet:read`, `ruleSet:create`, `ruleSet:update`, `ruleSet:delete` | Maintainer+ |
| `monitor:create`, `monitor:update`, `monitor:delete`, `monitor:run`, `report:run` | Maintainer+ |
| `defect:setTier`, `defect:accept`, `suggestion:review`, `report:signOff`, `report:delete` | Maintainer+ |
| `view:create`, `view:update`, `view:delete` | Maintainer+ |
| `flow:read`, `readiness:export` (parallel environment projects) | Maintainer+; Readers on assigned projects |
| `flow:edit`, `triage:update` (flow definitions, readiness settings, business calendar, triage) | Maintainer+ |
| `member:read`, `member:add`, `member:updateRole`, `member:remove`, `member:assignProjects`, `user:readDirectory`, `audit:read`, `audit:export` | Admin, Owner |
| `bu:create`, `bu:update`, `bu:delete`, `bu:assignOwner`, `project:move`, `project:changeType`, `report:restore`, `user:manageGlobal` | System Admin |
| `system:manageAdmins` | the break-glass account only |

Duplicating a project (`POST /api/projects/:id/duplicate`, D-143) needs `project:read` on the original (404
otherwise) and `project:create` in its BU (403 otherwise), so Maintainer+. The copy stays in the same BU.

## Audit

Every change above is recorded in the audit log with who, when, from which IP, and before/after values (secrets
are shown only as "changed"). BU Owners and Admins see their BU's log; System Admins see everything.
