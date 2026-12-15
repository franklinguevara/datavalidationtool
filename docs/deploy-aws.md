# Deploying DVT on AWS (ECS Fargate)

SPEC §13.3. One container image runs the web UI, the API and the job worker. A single Fargate task is
enough for the MVP. Placeholders: `<ACCOUNT_ID>`, `<REGION>`, `<VPC_ID>`, `<GIT_SHA>`, `<DVT_HOSTNAME>`.

```
users ──HTTPS──▶ ALB (ACM cert) ──:3000──▶ ECS Fargate task "dvt" (private subnets)
                                              │  ├─▶ RDS PostgreSQL (DVT app DB, private)
                                              │  ├─▶ source / target databases (or SSH bastions)
                                              │  └─▶ Snowflake over HTTPS 443 (via NAT gateway or PrivateLink)
                                              └─ logs ─▶ CloudWatch /ecs/dvt
```

## 1. Build and push the image (ECR)

```sh
aws ecr create-repository --repository-name dvt --image-scanning-configuration scanOnPush=true   # once

GIT_SHA=$(git rev-parse --short HEAD)
docker build --platform linux/amd64 -t dvt:$GIT_SHA .
aws ecr get-login-password --region <REGION> | docker login --username AWS --password-stdin <ACCOUNT_ID>.dkr.ecr.<REGION>.amazonaws.com
docker tag dvt:$GIT_SHA <ACCOUNT_ID>.dkr.ecr.<REGION>.amazonaws.com/dvt:$GIT_SHA
docker push <ACCOUNT_ID>.dkr.ecr.<REGION>.amazonaws.com/dvt:$GIT_SHA
```

- **`--platform linux/amd64`** matters on Apple Silicon: Fargate runs x86_64 (the task definition pins `X86_64`).
- **Corporate TLS proxy (Zscaler etc.):** copy its root CA into `docker/certs/` before building (see
  `docker/certs/README.md`). It is trusted only while building and never reaches the runtime image.
  CI and AWS CodeBuild need nothing.
- The image trusts the public **Amazon RDS CA bundle** (downloaded at build time) so the app DB connection is fully
  verified (§3). Override the source with `--build-arg RDS_CA_BUNDLE_URL=…` (for example a regional bundle).
- The image is tagged with the git SHA; never deploy `latest`.

## 2. RDS PostgreSQL (the DVT app database)

- Engine PostgreSQL 16, `db.t4g.small`, 20 GB gp3, private subnets, **not** publicly accessible, encryption at rest on,
  automated backups (7 days or more).
- Create a database `dvt` and a login `dvt_app` that owns it (DVT creates its own tables with `prisma migrate deploy`
  at startup, and pg-boss creates the `pgboss` schema).
- Run history is kept for `DVT_RUN_RETENTION_DAYS` (default 90) and pruned daily at 03:15 UTC. Closed flow
  instances (orders) are kept for `DVT_FLOW_RETENTION_DAYS` (default 365: set it to the parallel run plus 90 days).

## 3. Secrets Manager

Create five plaintext secrets; the task definition injects them as env vars.

| Secret | Value |
|--------|-------|
| `dvt/database-url` | `postgresql://dvt_app:<PASSWORD>@<RDS_ENDPOINT>:5432/dvt?sslmode=verify-full&sslaccept=strict` |
| `dvt/encryption-key` | output of `openssl rand -base64 32` (exactly 32 bytes) |
| `dvt/better-auth-secret` | output of `openssl rand -base64 32` (sessions, TOTP seed encryption) |
| `dvt/entra-client-secret` | the Entra app's client secret **value** (`docs/entra-setup.md` §2) |
| `dvt/breakglass-initial-password` | `openssl rand -base64 24` (≥ 16 characters; used once, `docs/break-glass.md`) |

- **Keep both TLS parameters in `DATABASE_URL`.** `sslmode=verify-full` makes the app (node-postgres, pg-boss) verify
  the RDS certificate and host name; `sslaccept=strict` makes the migration engine (Prisma) verify it too. Without
  `sslaccept=strict` Prisma encrypts but does **not** verify (tested; docs/decisions.md D-041). With a bad or untrusted
  certificate the container exits at startup instead of connecting unverified.
- URL-encode special characters in the password (`@` → `%40`, `/` → `%2F`, `?` → `%3F`, `#` → `%23`).
- **Back up `DVT_ENCRYPTION_KEY` separately.** Every saved database password, key and token is encrypted with it;
  if it is lost, all connections must be re-entered. Changing it makes stored secrets unreadable (rotation is a
  future feature: values are stored as `v1:…`).

## 4. IAM

- **Execution role** (`dvt-ecs-execution-role`): the AWS managed policy `AmazonECSTaskExecutionRolePolicy`, plus
  `secretsmanager:GetSecretValue` on the five secrets above (and `kms:Decrypt` if they use a customer-managed key).
- **Task role** (`dvt-ecs-task-role`): no permissions needed; DVT calls no AWS APIs. Keep it empty.

## 5. Networking and security groups

| Security group | Inbound | Outbound |
|----------------|---------|----------|
| `dvt-alb` | 443 from the corporate network / VPN CIDRs | 3000 to `dvt-task` |
| `dvt-task` | 3000 from `dvt-alb` only | 5432 to `dvt-rds`; each source/target DB port (5432, 3306, 1433, 1521, …) or SSH bastion port (22); 443 to 0.0.0.0/0 (via NAT) for Microsoft Entra / Graph and Snowflake |
| `dvt-rds` | 5432 from `dvt-task` | — |

- Run the task in **private subnets** with a NAT gateway (needed for Snowflake and any database outside the VPC,
  and to pull from ECR unless you add VPC endpoints for ECR, S3, CloudWatch Logs and Secrets Manager).
- **Validated databases** must allow inbound from `dvt-task` (inside AWS) or from the **NAT gateway's public IP**
  (outside AWS, e.g. on-premises firewalls). For databases reachable only through a bastion, use DVT's SSH tunnel
  option and allow port 22 from `dvt-task` to the bastion.
- **Snowflake:** outbound HTTPS 443 to `<account>.snowflakecomputing.com` and Snowflake's stage/OCSP hosts. If the
  account has a **network policy**, add the NAT gateway's public IP to it (`docs/snowflake-setup.md` §5), or use
  AWS PrivateLink if your Snowflake edition has it (then use the privatelink account identifier in DVT).
- **Microsoft (Phase 2, required):** outbound HTTPS 443 to `login.microsoftonline.com` (sign-in, Graph tokens) and
  `graph.microsoft.com` (people picker, daily directory sync). With an egress proxy or firewall allowlist, allow both
  host names. Without them nobody can sign in with Microsoft (the break-glass account still works).
- DVT only ever runs `SELECT`/`WITH` inside read-only transactions, but give it **read-only database users** anyway.

## 6. Load balancer

- Application Load Balancer in public (or internal) subnets, HTTPS listener on 443 with an ACM certificate for
  `<DVT_HOSTNAME>`; redirect 80 → 443.
- Target group: type `ip`, protocol HTTP, port 3000, health check path **`/api/health`**, success code 200,
  healthy threshold 2, interval 30 s.
- **Idle timeout 300 s**: the CSV and JSON exports of very large runs stream for a while.
- **HTTPS is required** (Phase 2): session cookies are `Secure` and the Entra redirect URI is
  `https://<DVT_HOSTNAME>/api/auth/callback/microsoft`. Keep the HTTP → HTTPS redirect. DVT sends HSTS.
- The ALB must pass `X-Forwarded-For` (default): DVT uses it for sign-in rate limits and the audit log's IP.
- **Remove any ALB `authenticate-oidc` / Cognito action** added in Phase 1 as a stopgap: DVT now signs people in itself
  (Microsoft Entra ID), and a second sign-in in front of it would break the OAuth callback.

## 7. ECS cluster, task definition and service

```sh
aws logs create-log-group --log-group-name /ecs/dvt
aws logs put-retention-policy --log-group-name /ecs/dvt --retention-in-days 30
aws ecs create-cluster --cluster-name dvt
# edit the placeholders in infra/ecs-task-definition.json, then:
aws ecs register-task-definition --cli-input-json file://infra/ecs-task-definition.json
aws ecs create-service --cluster dvt --service-name dvt --task-definition dvt \
  --desired-count 1 --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[<PRIVATE_SUBNET_A>,<PRIVATE_SUBNET_B>],securityGroups=[<DVT_TASK_SG>],assignPublicIp=DISABLED}" \
  --load-balancers "targetGroupArn=<TARGET_GROUP_ARN>,containerName=dvt,containerPort=3000" \
  --health-check-grace-period-seconds 120
```

`infra/ecs-task-definition.json`:

- **Size.** 0.5 vCPU / 1 GB. Use 1 vCPU / 2 GB for checks that return hundreds of thousands of rows: the comparison
  holds both sides in memory, up to `DVT_MAX_ROWS_PER_CHECK` rows per side.
- **Read-only root filesystem.** Only `/tmp` is writable, through an ephemeral task volume. Verified with
  `docker run --read-only --tmpfs /tmp`.
- **`stopTimeout: 120`.** On deploy or scale-in the worker gets SIGTERM and stops gracefully. A run cut off anyway
  is marked `ERROR` by the stale-run recovery (`DVT_RUN_STALE_MINUTES`, default 120).
- **Migrations.** The entrypoint runs `prisma migrate deploy` before starting. It takes a lock, so several tasks
  starting together are safe. Set `DVT_SKIP_MIGRATIONS=true` if you prefer to run migrations as a separate one-off
  task with the same image.
- **Startup guard.** In production the container exits with code 1 and logs `DVT cannot start: …` when any of these is
  missing or invalid: `DATABASE_URL`, `DVT_ENCRYPTION_KEY`, `BETTER_AUTH_SECRET` (≥ 32 characters), `BETTER_AUTH_URL`
  (must be `https://`), `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`, `DVT_BREAKGLASS_USERNAME`. It also
  refuses to start if `DVT_TEST_AUTH` is set (a test-only switch). The Phase 1 variables `DVT_AUTH_USER`,
  `DVT_AUTH_PASSWORD` and `DVT_AUTH_DISABLED` are no longer read: remove them.

**Deploying a new version:** build and push a new SHA tag, update `image` in the task definition, register it,
then `aws ecs update-service --cluster dvt --service dvt --task-definition dvt`. The default rolling deployment
briefly runs old and new tasks side by side. That is safe: a project never runs twice at the same time
(advisory lock), and each scheduled tick runs once (pg-boss).

## 8. Scaling note

One task handles the UI, the API, the scheduler and up to 2 concurrent runs. Each run opens exactly one connection
per database. If you ever scale out:

- Run the **web** service with `DVT_WORKER_ENABLED=false` and N tasks behind the ALB.
- Run a separate **worker** service with 1 task, the same image, `DVT_WORKER_ENABLED=true`, and no load balancer.

More workers would not corrupt anything (runs are locked per project) but would multiply the connections opened
against the validated databases.

## 9. After the first deploy

1. Wait until `https://<DVT_HOSTNAME>/api/health` returns `{"status":"ok","db":"ok","worker":"running"}`
   (`worker` is `starting` for a few seconds).
2. Two people set up the break-glass account at `/login/admin` (new password + authenticator app,
   `docs/break-glass.md`).
3. The CIO signs in with Microsoft at `/login` (their object ID is `DVT_BOOTSTRAP_SYSTEM_ADMIN_OID`). **Admin → Settings
   and status** shows Entra as configured and the directory as reachable.
4. The CIO creates the business units and their Owners (Admin → Business units). Projects migrated from Phase 1 are in
   the **Default** BU; move them with *Move to BU* if needed.
5. An Owner creates a project, tests both connections, runs it and downloads the CSV.
6. In CloudWatch Logs (`/ecs/dvt`) you should see `job worker started`, then `run started` / `run finished`.

## 10. Environment variables

See SPEC §13.4, SPEC_PHASE2 §11 and `.env.example`. Set in the task definition: `BETTER_AUTH_URL`,
`ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `DVT_BREAKGLASS_USERNAME`, `DVT_BOOTSTRAP_SYSTEM_ADMIN_OID`, `DVT_DEFAULT_TIMEZONE`,
`DVT_PUBLIC_URL`, `LOG_LEVEL`, and optionally `DVT_BREAKGLASS_ENABLED`, `DVT_SESSION_MAX_HOURS`,
`DVT_SESSION_IDLE_MINUTES`, `DVT_ENTRA_SYNC_CRON`, `DVT_AUDIT_RETENTION_DAYS`, `DVT_DELETED_REPORT_RETENTION_DAYS` and
the limits (`DVT_MAX_ROWS_PER_CHECK`, `DVT_MAX_DEFECTS_STORED_PER_CHECK`, `DVT_QUERY_TIMEOUT_SEC`,
`DVT_RUN_STALE_MINUTES`, `DVT_RUN_RETENTION_DAYS`, `DVT_FLOW_RETENTION_DAYS`, `DVT_MAX_CONNECTION_CONCURRENCY`, `DVT_SLOT_WAIT_MINUTES`, `DVT_MAX_CHAIN_DEPTH`, `DVT_SUGGESTION_MIN_EVIDENCE`, `DVT_SUGGESTION_MIN_RUNS`). Inject from Secrets Manager: `DATABASE_URL`, `DVT_ENCRYPTION_KEY`,
`BETTER_AUTH_SECRET`, `ENTRA_CLIENT_SECRET`, `DVT_BREAKGLASS_INITIAL_PASSWORD`.

**Never set `DVT_TEST_AUTH`** outside automated tests: the container refuses to start with it.

## Troubleshooting

| Symptom | Cause / fix |
|---------|-------------|
| Task stops at once, log `DVT cannot start: …` | The message names the missing or invalid variable (§7 *Startup guard*): typically `BETTER_AUTH_SECRET`, an `http://` `BETTER_AUTH_URL`, an `ENTRA_*` value, or a leftover `DVT_TEST_AUTH`. |
| Microsoft sign-in fails with `AADSTS…` | See `docs/entra-setup.md` *Troubleshooting* (redirect URI, assignment, client secret). |
| People picker: "Directory unavailable" | No outbound HTTPS to `graph.microsoft.com` (§5), or the app lacks `User.Read.All` admin consent. |
| Log `Error: P1011: Error opening a TLS connection … certificate verify failed` | The RDS certificate is not trusted. Use the RDS endpoint host name (not an IP or CNAME) in `DATABASE_URL`; for a non-RDS PostgreSQL, rebuild with its CA in `RDS_CA_BUNDLE_URL` or drop to `sslmode=require` knowingly. |
| `/api/health` → 503 `db: error` | RDS unreachable: check `dvt-rds` inbound from `dvt-task`, and the secret's host and port. |
| `worker: starting` for a long time | The worker retries every 30 s while the app DB is unreachable; see `job worker failed to start` in the logs. |
| Connection test: timeout to a source/target DB | Security group or firewall: allow `dvt-task` (or the NAT IP) inbound on the DB port. |
| Snowflake: `Incoming request with IP … is not allowed` | Add the NAT gateway IP to the Snowflake network policy. |
