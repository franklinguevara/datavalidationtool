import { describe, expect, it } from 'vitest';
import { safeNextPath } from './next-path';

describe('safeNextPath', () => {
  it('keeps same-site paths and rejects everything else', () => {
    expect(safeNextPath('/bu/default/projects?x=1')).toBe('/bu/default/projects?x=1');
    for (const bad of ['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '', null, 42, '/login', '/api/auth/sign-out']) {
      expect(safeNextPath(bad)).toBe('/');
    }
  });
});
