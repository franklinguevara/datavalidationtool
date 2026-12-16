/**
 * Live demo orders for the flow health demo (`npm run dvt:demo-live`, fixtures/flows/README.md). Pure: builds
 * the synthetic fixture rows for new orders; the script writes them with the fixture admin user. Each order
 * gets its whole life up front with later timestamps (dispatch +1 h, delivery +4 h, completion +4.5 h);
 * every flow check filters on the run window, so later stages appear as the demo clock moves on.
 * Live keys start with `L` (key map), `AL` (Ascend-like) and `VL` (Vertrax-like) so they can be removed.
 */

export const LIVE_SCENARIOS = ['clean', 'notInVertrax', 'totalsDiffer', 'placeholderDriver', 'vertraxSlow'] as const;
export type LiveScenario = (typeof LIVE_SCENARIOS)[number];
export const PROBLEM_SCENARIOS: readonly LiveScenario[] = LIVE_SCENARIOS.filter((s) => s !== 'clean');

export const SCENARIO_LABELS: Record<LiveScenario, string> = {
  clean: 'clean (same in both systems)',
  notInVertrax: 'never created in Vertrax → Broken after 45 min',
  totalsDiffer: 'Vertrax delivers 100 gal less → Broken at delivery',
  placeholderDriver: 'Vertrax driver UNKNOWN → Diverged',
  vertraxSlow: 'Vertrax dispatch 90 min late → Delayed',
};

const REGIONS = ['Alaska', 'Darwin', 'Puerto Rico', 'West Coast'] as const;
const H = 3_600_000;

export interface LiveOrder {
  n: number;
  key: string;
  scenario: LiveScenario;
  region: string;
  createdAt: Date;
}

/** Rows per fixture table, as column → value objects in table column order. */
export interface LiveRows {
  source: { table: string; rows: unknown[][] }[];
  target: { table: string; rows: unknown[][] }[];
}

/**
 * Which orders a tick adds: `count` orders created evenly between `from` and `to` (exclusive), the last
 * `problems` of them with problem scenarios taken in turn from `problemOffset`.
 */
export function planLiveOrders(opts: { firstNumber: number; count: number; problems: number; problemOffset: number; from: Date; to: Date; only?: LiveScenario }): LiveOrder[] {
  const { firstNumber, count, from, to } = opts;
  const problems = Math.min(Math.max(opts.problems, 0), count);
  const span = to.getTime() - from.getTime();
  return Array.from({ length: count }, (_, i) => {
    const n = firstNumber + i;
    const scenario: LiveScenario = opts.only ?? (i >= count - problems ? PROBLEM_SCENARIOS[(opts.problemOffset + i - (count - problems)) % PROBLEM_SCENARIOS.length] : 'clean');
    // Whole minutes, strictly inside (from, to).
    const at = from.getTime() + Math.floor(((i + 1) * span) / (count + 1) / 60_000) * 60_000;
    return { n, key: `L${n}`, scenario, region: REGIONS[n % REGIONS.length], createdAt: new Date(at) };
  });
}

/** The fixture rows for these orders (flow_ascend + flow_smartdrops on the source, flow_vertrax on the target). */
export function liveOrderRows(orders: readonly LiveOrder[]): LiveRows {
  const t = (o: LiveOrder, hours: number) => new Date(o.createdAt.getTime() + hours * H);
  const src = { orders: [] as unknown[][], dispatch: [] as unknown[][], deliveries: [] as unknown[][], completions: [] as unknown[][], keyMap: [] as unknown[][] };
  const tgt = { orders: [] as unknown[][], dispatch: [] as unknown[][], deliveries: [] as unknown[][], completions: [] as unknown[][] };
  for (const o of orders) {
    const a = `A${o.key}`;
    const v = `V${o.key}`;
    const ticket = `T${o.key}`;
    const driver = `DRV-${20 + (o.n % 30)}`;
    const gallons = 500 + (o.n % 6) * 100;
    src.orders.push([a, o.createdAt, `C${o.key}`, driver]);
    src.dispatch.push([a, t(o, 1)]);
    src.deliveries.push([a, ticket, t(o, 4), gallons]);
    src.completions.push([a, t(o, 4.5)]);
    const inVertrax = o.scenario !== 'notInVertrax';
    src.keyMap.push([o.key, a, inVertrax ? v : null, inVertrax ? t(o, 5 / 60) : null, o.createdAt, false, o.region]);
    if (!inVertrax) continue;
    tgt.orders.push([v, t(o, 5 / 60), `C${o.key}`, o.scenario === 'placeholderDriver' ? 'UNKNOWN' : driver]);
    tgt.dispatch.push([v, t(o, o.scenario === 'vertraxSlow' ? 2.5 : 1)]);
    tgt.deliveries.push([v, ticket, t(o, 4), o.scenario === 'totalsDiffer' ? gallons - 100 : gallons]);
    tgt.completions.push([v, t(o, 4.5)]);
  }
  return {
    source: [
      { table: 'flow_ascend.orders', rows: src.orders },
      { table: 'flow_ascend.dispatch_assignments', rows: src.dispatch },
      { table: 'flow_ascend.deliveries', rows: src.deliveries },
      { table: 'flow_ascend.completions', rows: src.completions },
      { table: 'flow_smartdrops.orders', rows: src.keyMap },
    ],
    target: [
      { table: 'flow_vertrax.orders', rows: tgt.orders },
      { table: 'flow_vertrax.dispatch_assignments', rows: tgt.dispatch },
      { table: 'flow_vertrax.deliveries', rows: tgt.deliveries },
      { table: 'flow_vertrax.completions', rows: tgt.completions },
    ],
  };
}

/** DELETE statements that remove every live order (the fixture's own K/A/V rows are never matched). */
export const LIVE_CLEANUP = {
  source: [
    "DELETE FROM flow_ascend.orders WHERE ascend_order_no LIKE 'AL%'",
    "DELETE FROM flow_ascend.dispatch_assignments WHERE ascend_order_no LIKE 'AL%'",
    "DELETE FROM flow_ascend.deliveries WHERE ascend_order_no LIKE 'AL%'",
    "DELETE FROM flow_ascend.completions WHERE ascend_order_no LIKE 'AL%'",
    "DELETE FROM flow_smartdrops.orders WHERE smartdrops_order_id LIKE 'L%'",
  ],
  target: [
    "DELETE FROM flow_vertrax.orders WHERE ve_order_id LIKE 'VL%'",
    "DELETE FROM flow_vertrax.dispatch_assignments WHERE ve_order_id LIKE 'VL%'",
    "DELETE FROM flow_vertrax.deliveries WHERE ve_order_id LIKE 'VL%'",
    "DELETE FROM flow_vertrax.completions WHERE ve_order_id LIKE 'VL%'",
  ],
} as const;
