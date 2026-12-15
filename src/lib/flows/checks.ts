/** Which query set checks a flow monitor runs, and where (SPEC_FLOW_HEALTH §2.3, §3). Pure. */
import type { FlowDefinition } from './types';

/** FH §3: the optional translation table check on the bridge connection, for the `map` transform. */
export const TRANSLATION_CHECK = 'id_translation';

/** Every check the flow needs (key map, enabled stages, cancel endings, corrections), without repeats, in flow order. */
export function flowCheckNames(flow: FlowDefinition): string[] {
  const names = [
    flow.keyMap.check,
    ...flow.stages.filter((s) => s.enabled && s.check).map((s) => s.check!),
    ...flow.endings.filter((e) => e.kind === 'cancel').map((e) => e.check!),
    ...(flow.corrections ? [flow.corrections.check] : []),
  ];
  return [...new Set(names)];
}
