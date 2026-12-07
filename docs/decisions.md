# Implementation decisions

Choices made where SPEC.md is silent or ambiguous (CLAUDE.md: pick the simplest option that meets SPEC §16).

| # | Date | Decision | Why |
|---|------|----------|-----|
| D-001 | 2026-12-07 | Library versions: Next 16.5.1, Prisma **7.10.1** (npm `latest` tag points at 8.0.0-rc; we use the last stable), pg-boss 12.41, snowflake-sdk 3.4.1, pg 8.23, mysql2 3.26, mssql 12.8, ssh2 1.17, cron-parser 5.10, decimal.js 10.6, zod 4, Vitest 5. | Latest stable at build time. |
| D-002 | 2026-12-07 | Prisma 7 uses `prisma.config.ts`, the `prisma-client` generator (output `src/generated/prisma`, git-ignored, generated on `postinstall`/`build`) and the `@prisma/adapter-pg` driver adapter. | Required by Prisma 7. |
| D-003 | 2026-12-07 | `cacheComponents` disabled in `next.config.ts`. | All DVT pages show live DB state; Partial Prerendering adds complexity with no benefit here. |
| D-004 | 2026-12-07 | Basic Auth (SPEC §9.1 "middleware") is implemented in `src/proxy.ts`. | Next 16 renamed `middleware` to `proxy` (Node runtime by default). |
| D-005 | 2026-12-07 | Added nullable `Connection.lastTestedAt`, `lastTestOk`, `lastTestMessage` (sanitized) to the SPEC §10 schema. | SPEC §11.3 shows "last test result" on each DB card but §10 has no field for it. Added before Phase 3 so the model stays stable. |
| D-006 | 2026-12-07 | shadcn `form` component replaced by shadcn `field` (+ react-hook-form directly). | The current shadcn registry style (`base-nova`) no longer ships `form`. |
| D-007 | 2026-12-07 | No `next/font/google`; system font stack. | Avoid network fetches during `next build` (corporate TLS proxy, offline Docker builds). |
| D-008 | 2026-12-07 | Fixture host ports offset (5433–5435, 3307, 14330, 2222). The `dvt` compose service is behind profile `app` so `docker compose up -d` starts only the DB fixtures. | Avoid clashes with locally installed databases; the image only exists after Phase 6. |
| D-009 | 2026-12-07 | Fixtures include per-engine target checks files (`target_checks.sql`, `.mysql.sql`, `.mssql.sql`, `.snowflake.sql`). | SQL dialects differ (`TO_CHAR` vs `DATE_FORMAT` vs `FORMAT`); D3 allows one file per DB. |
