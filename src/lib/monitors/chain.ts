/**
 * Monitor chaining ("run after", MR §2.3). Pure: no I/O, no framework imports.
 */
export type ChainCondition = 'ON_SUCCESS' | 'ON_COMPLETION';

/** Upstream final statuses that start downstream monitors. */
const SUCCESS = new Set(['PASSED', 'PASSED_WITH_EXCEPTIONS']);
const NOT_COMPLETED = new Set(['ERROR', 'NOT_READY', 'SKIPPED', 'RUNNING']);

export function chainFires(condition: ChainCondition, upstreamStatus: string): boolean {
  return condition === 'ON_SUCCESS' ? SUCCESS.has(upstreamStatus) : !NOT_COMPLETED.has(upstreamStatus);
}

export interface ChainEdge {
  upstreamId: string;
  downstreamId: string;
}

/**
 * Problems with giving `monitorId` the upstream list `upstreamIds`, given the other edges of the project
 * (any edges into `monitorId` are replaced). Rejects self-links, cycles and chains deeper than `maxDepth`
 * links (A → B → C is 2 links).
 */
export function chainProblems(edges: readonly ChainEdge[], monitorId: string, upstreamIds: readonly string[], maxDepth: number): string[] {
  if (upstreamIds.includes(monitorId)) return ['A monitor cannot run after itself'];
  const all = [...edges.filter((e) => e.downstreamId !== monitorId), ...upstreamIds.map((u) => ({ upstreamId: u, downstreamId: monitorId }))];
  const ups = new Map<string, string[]>();
  for (const e of all) ups.set(e.downstreamId, [...(ups.get(e.downstreamId) ?? []), e.upstreamId]);
  const downs = new Map<string, string[]>();
  for (const e of all) downs.set(e.upstreamId, [...(downs.get(e.upstreamId) ?? []), e.downstreamId]);

  // A cycle through monitorId exists iff monitorId is reachable from itself via downstream edges.
  const seen = new Set<string>();
  const stack = [...(downs.get(monitorId) ?? [])];
  while (stack.length) {
    const n = stack.pop()!;
    if (n === monitorId) return ['These upstream monitors would create a loop (a monitor would end up running after itself)'];
    if (seen.has(n)) continue;
    seen.add(n);
    stack.push(...(downs.get(n) ?? []));
  }
  // Longest path (in edges) ending at monitorId plus longest path starting at it.
  const depthUp = (n: string, guard = new Set<string>()): number => {
    if (guard.has(n)) return 0;
    guard.add(n);
    return Math.max(0, ...(ups.get(n) ?? []).map((u) => 1 + depthUp(u, new Set(guard))));
  };
  const depthDown = (n: string, guard = new Set<string>()): number => {
    if (guard.has(n)) return 0;
    guard.add(n);
    return Math.max(0, ...(downs.get(n) ?? []).map((d) => 1 + depthDown(d, new Set(guard))));
  };
  const depth = depthUp(monitorId) + depthDown(monitorId);
  return depth > maxDepth ? [`The chain would be ${depth} links long (A → B is one link); the maximum is ${maxDepth}`] : [];
}
