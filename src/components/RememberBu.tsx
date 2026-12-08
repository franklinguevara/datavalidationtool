'use client';
import { useEffect } from 'react';

export const LAST_BU_COOKIE = 'dvt_bu';

/** Remembers the last business unit visited, so sign-in can return to it (P2 §8.1). */
export function RememberBu({ slug }: { slug: string }) {
  useEffect(() => {
    document.cookie = `${LAST_BU_COOKIE}=${encodeURIComponent(slug)}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
  }, [slug]);
  return null;
}
