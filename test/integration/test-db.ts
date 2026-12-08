/** Integration tests use their own database next to the dev one (same server, name `<dev>_test`). */
export function testDatabaseUrl(devUrl: string): string {
  const url = new URL(devUrl);
  const name = url.pathname.replace(/^\//, '') || 'dvt';
  url.pathname = `/${name.endsWith('_test') ? name : `${name}_test`}`;
  return url.toString();
}
