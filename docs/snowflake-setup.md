# Snowflake setup for DVT

For the Snowflake administrators. DVT connects with the official `snowflake-sdk` using **key-pair authentication**
(recommended) or a **programmatic access token (PAT)**. Password sign-in is not supported, by design: Snowflake
service users cannot use passwords (SPEC §6.5).

DVT only runs `SELECT` / `WITH` statements, but the setup below also makes it *unable* to change anything.

Run the SQL in a Snowsight worksheet. Replace `MIGRATED_DB` / `MIGRATED_SCHEMA` with the database and schema that DVT
validates. Repeat the grants in step 3 for each schema it needs.

## 1. Create a key pair (on your workstation)

```sh
# Private key, encrypted with a passphrase (you are prompted for it). This file goes into DVT, nowhere else.
openssl genrsa 2048 | openssl pkcs8 -topk8 -v2 aes256 -inform PEM -out dvt_rsa_key.p8
# Public key for Snowflake
openssl rsa -in dvt_rsa_key.p8 -pubout -out dvt_rsa_key.pub
```

Copy the **body** of `dvt_rsa_key.pub` (the lines between `-----BEGIN PUBLIC KEY-----` and `-----END PUBLIC KEY-----`)
for step 4. An unencrypted key (`-nocrypt`) also works; then leave the passphrase empty in DVT. Either way DVT stores
the key encrypted (AES-256-GCM) and never writes it to disk.

## 2. A small warehouse that suspends itself

```sql
USE ROLE SYSADMIN;

CREATE WAREHOUSE IF NOT EXISTS DVT_WH
  WAREHOUSE_SIZE = 'XSMALL'
  AUTO_SUSPEND = 60            -- seconds idle before suspending
  AUTO_RESUME = TRUE
  INITIALLY_SUSPENDED = TRUE
  COMMENT = 'Data Validation Tool (read-only checks)';
```

Optional credit cap:

```sql
USE ROLE ACCOUNTADMIN;
CREATE RESOURCE MONITOR IF NOT EXISTS DVT_MONITOR
  WITH CREDIT_QUOTA = 20 FREQUENCY = MONTHLY START_TIMESTAMP = IMMEDIATELY
  TRIGGERS ON 80 PERCENT DO NOTIFY
           ON 100 PERCENT DO SUSPEND;
ALTER WAREHOUSE DVT_WH SET RESOURCE_MONITOR = DVT_MONITOR;
```

## 3. A read-only role

```sql
USE ROLE SECURITYADMIN;
CREATE ROLE IF NOT EXISTS DVT_READONLY COMMENT = 'DVT: read-only access for data validation';

GRANT USAGE ON WAREHOUSE DVT_WH TO ROLE DVT_READONLY;
GRANT USAGE ON DATABASE MIGRATED_DB TO ROLE DVT_READONLY;
GRANT USAGE ON SCHEMA MIGRATED_DB.MIGRATED_SCHEMA TO ROLE DVT_READONLY;
GRANT SELECT ON ALL TABLES IN SCHEMA MIGRATED_DB.MIGRATED_SCHEMA TO ROLE DVT_READONLY;
GRANT SELECT ON ALL VIEWS  IN SCHEMA MIGRATED_DB.MIGRATED_SCHEMA TO ROLE DVT_READONLY;
-- Tables and views created later (requires MANAGE GRANTS, which SECURITYADMIN has):
GRANT SELECT ON FUTURE TABLES IN SCHEMA MIGRATED_DB.MIGRATED_SCHEMA TO ROLE DVT_READONLY;
GRANT SELECT ON FUTURE VIEWS  IN SCHEMA MIGRATED_DB.MIGRATED_SCHEMA TO ROLE DVT_READONLY;
```

Do **not** grant `INSERT`, `UPDATE`, `DELETE`, `CREATE …` or `OWNERSHIP` to this role.

## 4. A service user

```sql
USE ROLE USERADMIN;
CREATE USER IF NOT EXISTS DVT_SVC
  TYPE = SERVICE                       -- no password, no MFA prompts, cannot use the Snowsight UI
  DEFAULT_ROLE = DVT_READONLY
  DEFAULT_WAREHOUSE = DVT_WH
  RSA_PUBLIC_KEY = 'MIIBIjANBgkqh…paste the public key body here…IDAQAB'
  COMMENT = 'Data Validation Tool';

USE ROLE SECURITYADMIN;
GRANT ROLE DVT_READONLY TO USER DVT_SVC;
```

Check it: `DESC USER DVT_SVC;` shows `RSA_PUBLIC_KEY_FP`. Compare it with
`openssl rsa -pubin -in dvt_rsa_key.pub -outform DER | openssl dgst -sha256 -binary | openssl enc -base64`
(prefixed with `SHA256:`).

### Alternative: a programmatic access token (PAT)

```sql
USE ROLE USERADMIN;
ALTER USER DVT_SVC ADD PROGRAMMATIC ACCESS TOKEN DVT_TOKEN
  ROLE_RESTRICTION = 'DVT_READONLY'
  DAYS_TO_EXPIRY = 90;
-- Copy token_secret from the output now: it is shown only once.
```

Snowflake requires a user with a PAT to be covered by a **network policy** by default (step 5). PATs expire, so
plan the renewal: enter the new token in DVT (Project → database card → Token) before the old one expires.

## 5. Network policy (when the account restricts IPs)

DVT reaches Snowflake from the NAT gateway's public IP of the AWS VPC (`docs/deploy-aws.md` §5).

Network rules live in a schema: use the database/schema where your security objects are kept
(`<ADMIN_DB>.<ADMIN_SCHEMA>` below; the role needs `CREATE NETWORK RULE` on it).

```sql
USE ROLE SECURITYADMIN;
CREATE NETWORK RULE IF NOT EXISTS <ADMIN_DB>.<ADMIN_SCHEMA>.DVT_EGRESS_IPS
  MODE = INGRESS TYPE = IPV4 VALUE_LIST = ('<NAT_GATEWAY_PUBLIC_IP>/32');
CREATE NETWORK POLICY IF NOT EXISTS DVT_POLICY
  ALLOWED_NETWORK_RULE_LIST = ('<ADMIN_DB>.<ADMIN_SCHEMA>.DVT_EGRESS_IPS');
ALTER USER DVT_SVC SET NETWORK_POLICY = DVT_POLICY;
```

With AWS PrivateLink, use the privatelink account identifier in DVT and allow the VPC endpoint instead.

## 6. What to enter in DVT

| DVT field | Value |
|-----------|-------|
| Engine | Snowflake |
| Account identifier | `<orgname>-<account_name>` (e.g. `myorg-myaccount`), not the full URL |
| Username | `DVT_SVC` |
| Warehouse | `DVT_WH` |
| Role | `DVT_READONLY` |
| Database / Schema | `MIGRATED_DB` / `MIGRATED_SCHEMA` (the schema is optional if the checks use full names) |
| Authentication | Key pair: upload or paste `dvt_rsa_key.p8` and its passphrase. Or PAT: the token secret. |

Use **Test connection**: it shows the Snowflake version and round-trip time, or a specific error (wrong account,
key not matching the user, IP not allowed, warehouse or role not granted).

## 7. Key rotation (no downtime)

```sql
ALTER USER DVT_SVC SET RSA_PUBLIC_KEY_2 = '<new public key body>';
-- update the private key in DVT (database card → Private key → Save), run a test, then:
ALTER USER DVT_SVC UNSET RSA_PUBLIC_KEY;
```

## 8. Finding DVT's queries and their cost

Every DVT session sets `QUERY_TAG = 'dvt:<projectId>:<runId>'` and `TIMEZONE = 'UTC'`:

```sql
SELECT start_time, query_tag, warehouse_name, total_elapsed_time / 1000 AS seconds, rows_produced, query_text
FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
WHERE query_tag LIKE 'dvt:%'
ORDER BY start_time DESC
LIMIT 100;

-- Warehouse credits used by DVT_WH (account usage views lag by up to ~3 hours)
SELECT DATE_TRUNC('day', start_time) AS day, SUM(credits_used) AS credits
FROM SNOWFLAKE.ACCOUNT_USAGE.WAREHOUSE_METERING_HISTORY
WHERE warehouse_name = 'DVT_WH'
GROUP BY 1 ORDER BY 1 DESC;
```

Cost guidance: an XSMALL warehouse with `AUTO_SUSPEND = 60` bills about one minute per run plus query time.
Prefer daily or twice-daily schedules; the DVT schedule form turns the cost note amber for runs every 1–2 hours.

## 9. Fixture data for DVT's own tests (optional)

`fixtures/snowflake/setup.sql` creates `DVT_FIXTURES.TARGET` with the same rows as the other fixture targets, so
`npm run test:integration` can compare Postgres with Snowflake. Grant `DVT_READONLY` usage and select on it as in
step 3, and set the `SNOWFLAKE_TEST_*` variables from `.env.example`.
