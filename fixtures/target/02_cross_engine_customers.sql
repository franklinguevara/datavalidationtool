-- DVT fixture: cross-engine customers test, TARGET side (PostgreSQL `customers`).
-- docs/Test_reports/DVT-test-feedback_1650.md: Appendix A in dvt_xe_baseline (Run 1, identical data),
-- Appendix A + Appendix B in dvt_xe_defects (Run 2, 13 injected defects).
-- The SQL files are mounted from fixtures/cross-engine-customers (docker-compose.yml).
CREATE DATABASE dvt_xe_baseline;
CREATE DATABASE dvt_xe_defects;

\connect dvt_xe_baseline
\i /fixtures/cross-engine-customers/sql/appendix-a-postgres.sql
GRANT USAGE ON SCHEMA public TO dvt_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO dvt_reader;

\connect dvt_xe_defects
\i /fixtures/cross-engine-customers/sql/appendix-a-postgres.sql
\i /fixtures/cross-engine-customers/sql/appendix-b-postgres-defects.sql
GRANT USAGE ON SCHEMA public TO dvt_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO dvt_reader;
