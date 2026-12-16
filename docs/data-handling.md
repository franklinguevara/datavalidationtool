# Data handling

SPEC §9, SPEC_PHASE2 §10. What DVT stores, where, for how long, and who can see it.

## What DVT stores

| Data | Where | Contains personal data? | Kept |
|------|-------|-------------------------|------|
| Projects, connections (host, port, database, user name) | App DB | No | Until deleted |
| Connection secrets (passwords, private keys, tokens) | App DB, encrypted with AES-256-GCM (`DVT_ENCRYPTION_KEY`) | No | Until replaced or the project is deleted |
| Checks (SQL text) | App DB | No | Until replaced |
| Runs, check results, **defects (sample values from the validated databases)** | App DB | **Possibly**, depending on the data validated | `DVT_RUN_RETENTION_DAYS` (default 90) |
| Flow instances: order IDs, stage times, statuses, transitions, triage notes | App DB | **Possibly** (order and ticket IDs, triage notes) | `DVT_FLOW_RETENTION_DAYS` after the order closed (default 365); never while its triage item is open |
| Comments, acceptance reasons, sign-off notes | App DB | Author name; free text | With the run / project |
| Saved views (definitions only, never data) | App DB | Creator | Until deleted |
| Users: name, email, job title, department, Entra object ID, last sign-in | App DB | **Yes** | Until deleted by a System Admin |
| Sessions: IP address, user agent | App DB | **Yes** | Until expiry (12 h max; 1 h for break-glass) |
| Audit events: actor name + email, IP, user agent, before/after values | App DB | **Yes** | `DVT_AUDIT_RETENTION_DAYS` (default 365) |
| Deleted reports (soft-deleted) | App DB | As runs | `DVT_DELETED_REPORT_RETENTION_DAYS` (default 30), then purged |
| Logs (JSON to CloudWatch) | CloudWatch Logs `/ecs/dvt` | Request IDs, user IDs, audit summaries | Log group retention (30 days in `docs/deploy-aws.md`) |

Defect values come from the databases being validated. If those contain personal data (customer names, emails…),
so will DVT's reports and exports. Prefer checks that compare **counts, sums and keys** over full-row comparisons of
personal columns, and limit Reader access to the projects people actually need.

## Secrets

- Never returned by the API, shown in the UI, written to logs, run snapshots, exports or audit events. Audit details
  show a changed secret only as `"changed"` (tested: `test/integration/no-secrets.test.ts`).
- Duplicating a project copies its connections' encrypted secrets as stored, without decrypting them, into a
  project in the same BU; the people who can duplicate are the ones who can already edit and use those
  connections (D-143).
- Server secrets come from AWS Secrets Manager: `DATABASE_URL`, `DVT_ENCRYPTION_KEY`, `BETTER_AUTH_SECRET`,
  `ENTRA_CLIENT_SECRET`, `DVT_BREAKGLASS_INITIAL_PASSWORD`.
- DVT does not keep users' Microsoft access or refresh tokens.
- The break-glass password is hashed (scrypt); the TOTP seed is encrypted with `BETTER_AUTH_SECRET`.

## Who can see what

Access is limited by business unit and role (`docs/roles-and-permissions.md`). Report Readers see only assigned
projects, including in saved views and exports. Anything outside a person's reach answers "not found".

## Deletion

- **Report:** soft delete; a System Admin can restore it within the retention window; then it is purged together with
  its defects, comments and sign-off (`report.purged` in the audit log).
- **Project:** deleted with all its runs, defects, comments and rules.
- **User:** a System Admin deletes the user and their memberships; audit events keep the name and email recorded at the
  time (needed for accountability) until the audit retention period ends.
- **Business unit:** only once it has no projects.

## Exports

CSV/JSON/print exports and audit CSVs are generated on demand and not stored by DVT. Each export is audited
(`report.exported`, `audit.exported`) and limited to 10 per minute per user. Once downloaded, the file is under the
downloader's responsibility; handle it under the company's data classification policy.

## Transport

- Browser ↔ ALB: HTTPS only (HSTS); session cookies are `Secure`, `HttpOnly`, `SameSite=Lax`.
- DVT ↔ app database: TLS with certificate verification (`sslmode=verify-full`).
- DVT ↔ validated databases: as configured per connection (TLS recommended; SSH tunnels supported).
- DVT ↔ Microsoft: HTTPS to `login.microsoftonline.com` and `graph.microsoft.com`.
