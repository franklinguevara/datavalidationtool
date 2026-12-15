/** Flow durations (SPEC_FLOW_HEALTH §2.2): `45m`, `2h`, `3d`. Pure. */
const DURATION = /^([1-9]\d*)(m|h|d)$/;
const UNIT_MINUTES = { m: 1, h: 60, d: 24 * 60 } as const;

/** `45m`, `2h`, `3d` → minutes; null when not a positive whole duration. */
export function parseDuration(text: string): number | null {
  const m = DURATION.exec(text.trim());
  return m ? Number(m[1]) * UNIT_MINUTES[m[2] as keyof typeof UNIT_MINUTES] : null;
}

/** A path into the YAML document, e.g. ['stages', 1, 'within']. */
export type Path = readonly (string | number)[];
