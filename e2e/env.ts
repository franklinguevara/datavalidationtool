import 'dotenv/config';

export const E2E_PORT = 3100;
export const BASE_URL = `http://127.0.0.1:${E2E_PORT}`;

/** The E2E database sits next to the dev one: `<dev>_e2e`. */
export function e2eDatabaseUrl(): string {
  const url = new URL(process.env.DATABASE_URL ?? 'postgresql://dvt:dvt_app_pw@localhost:5433/dvt');
  const name = url.pathname.replace(/^\//, '').replace(/_(test|e2e)$/, '') || 'dvt';
  url.pathname = `/${name}_e2e`;
  return url.toString();
}
