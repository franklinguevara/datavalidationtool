# Oracle setup

DVT connects to Oracle with `node-oracledb` in **thin mode**: no Oracle Client libraries in the
image, and it works with Oracle Database 12.1 and later (tested on 23ai Free, see
`fixtures/target-oracle`). Oracle is always available (the `DVT_ENABLE_ORACLE` flag was removed, D-118).

## 1. A read-only database user

DVT runs every query inside `SET TRANSACTION READ ONLY` and rolls it back, and only accepts
`SELECT`/`WITH` checks. Give it an account that can only read anyway. An **autonomous
transaction** inside a PL/SQL function called from a `SELECT` is not covered by the caller's
read-only transaction, so an account with `EXECUTE` on writing functions could still write that way.

```sql
-- As a DBA, in the pluggable database that holds the data.
CREATE USER dvt_reader IDENTIFIED BY "<strong password>";
GRANT CREATE SESSION TO dvt_reader;
-- Only the tables and views the checks read:
GRANT SELECT ON app_owner.customers TO dvt_reader;
-- or, for a whole schema on 23ai:
-- GRANT READ ANY TABLE ON SCHEMA app_owner TO dvt_reader;
```

## 2. Connection settings in DVT

| Field | Value |
|---|---|
| Engine | Oracle |
| Host, Port | The listener, usually port 1521 (TCPS often 2484) |
| Service name | The **service name** (for example `ORCLPDB1`), not the SID |
| Username, Password | The read-only user |
| SSL mode | Disable: `tcp`. Require: `tcps` without checking the certificate's name. Verify full: `tcps` and the name must match. |
| CA certificate | Optional PEM, when the listener's certificate isn't from a public CA |
| Engine options | `{"schema": "APP_OWNER"}` sets `CURRENT_SCHEMA` so checks can say `FROM customers`. `{"connectString": "(DESCRIPTION=…)"}` replaces host/port/service with a full descriptor (RAC, failover). |

SSH tunnels work as for the other engines.

## 3. How Oracle values compare

- **NUMBER** is read as exact text (`0.5`, never a float). `BINARY_DOUBLE` is read as its text.
- **DATE always has a time.** It is read as `2024-01-15T00:00:00.000Z`, so it doesn't equal a
  PostgreSQL/MySQL `DATE` (`2024-01-15`). Compare dates as text on both sides, e.g.
  `TO_CHAR(birth_date, 'YYYY-MM-DD')` in Oracle and `birth_date` in PostgreSQL.
- **TIMESTAMP** is a wall clock (like MySQL `DATETIME`); **TIMESTAMP WITH (LOCAL) TIME ZONE** is
  an instant, shown in UTC. The session time zone is UTC.
- **Oracle stores `''` as NULL.** A source `''` migrated to Oracle shows as "NULL vs value"; that is
  the real data.
- **Column names** come back in upper case for unquoted identifiers; DVT matches names without
  regard to case.
- `BOOLEAN` (23ai) reads as true/false; `NUMBER(1)` flags read as `1`/`0`. Booleans are never
  converted between forms (SPEC §8.3): cast in SQL.
- `CLOB` reads as text, `RAW`/`BLOB` as hex, JSON as canonical JSON.
- Don't end a check with `/`; the trailing `;` is removed by DVT.
