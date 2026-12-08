import 'dotenv/config';
import { testDatabaseUrl } from './test-db';

// Integration tests never touch the dev database (global-setup.ts migrates the test one).
process.env.DATABASE_URL = testDatabaseUrl(process.env.DATABASE_URL!);
// P2 §10 test-only auth bypass: requests act as the user named in the x-dvt-test-user header.
process.env.DVT_TEST_AUTH = 'true';
// The break-glass account is created by the tests themselves.
delete process.env.DVT_BREAKGLASS_INITIAL_PASSWORD;
