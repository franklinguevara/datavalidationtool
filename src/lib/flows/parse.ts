/**
 * Flow definition YAML → FlowDefinition (SPEC_FLOW_HEALTH §2). Structure with zod (schema.ts), meaning
 * with validate.ts; every issue carries its YAML line when known. Pure: no I/O.
 */
import { isMap, isPair, isScalar, LineCounter, parseDocument, type Document, type Node } from 'yaml';
import type { z } from 'zod';
import { flowDocumentSchema } from './schema';
import type { Path } from './duration';
import type { FlowContext, FlowIssue, FlowParseResult } from './types';
import { validateFlow } from './validate';

export { parseDuration } from './duration';

/** `stages[1].repeatable` */
export function pathText(path: Path): string {
  return path.reduce<string>((out, p) => (typeof p === 'number' ? `${out}[${p}]` : out ? `${out}.${p}` : p), '');
}

/** Line of the node at `path` (or of its key `key` when given); falls back to the nearest parent. */
function lineFinder(doc: Document, lc: LineCounter) {
  return (path: Path, key?: string): number | undefined => {
    for (let n = path.length; n >= 0; n--) {
      const node = doc.getIn(path.slice(0, n), true) as Node | undefined;
      if (!node) continue;
      if (key !== undefined && n === path.length && isMap(node)) {
        const pair = node.items.find((p) => isPair(p) && isScalar(p.key) && String(p.key.value) === key);
        const r = (pair?.key as Node | undefined)?.range;
        if (r) return lc.linePos(r[0]).line;
      }
      if (node.range) return lc.linePos(node.range[0]).line;
    }
    return undefined;
  };
}

function issueMessage(i: z.core.$ZodIssue): string[] {
  const where = pathText(i.path as Path);
  switch (i.code) {
    case 'unrecognized_keys':
      return i.keys.map((k) => (where ? `${where}: unknown key ${JSON.stringify(k)}` : `Unknown key ${JSON.stringify(k)}`));
    case 'invalid_type':
      if (i.input === undefined) return [`${where} is required`];
      if (i.expected === 'boolean') return [`${where} must be true or false`];
      return [`${where} must be ${i.expected === 'array' ? 'a list' : i.expected === 'object' || i.expected === 'record' ? 'a mapping' : `a ${i.expected}`}`];
    case 'invalid_value':
      return [i.values.length === 1 ? `${where} must be ${String(i.values[0])}` : `${where} must be one of ${i.values.join(', ')}`];
    case 'invalid_union':
      return [`${where} has an invalid value`];
    default:
      return [`${where}: ${i.message}`];
  }
}

export function parseFlow(yaml: string, ctx: FlowContext = {}): FlowParseResult {
  const lc = new LineCounter();
  const doc = parseDocument(yaml, { lineCounter: lc, prettyErrors: false });
  if (doc.errors.length) {
    return { ok: false, errors: doc.errors.map((e) => ({ severity: 'error', message: `Invalid YAML: ${e.message.split('\n')[0]}`, line: e.linePos?.[0]?.line })), warnings: [] };
  }
  if (!isMap(doc.contents)) return { ok: false, errors: [{ severity: 'error', message: 'A flow definition must be a YAML mapping', line: 1 }], warnings: [] };
  const lineAt = lineFinder(doc, lc);
  const parsed = flowDocumentSchema.safeParse(doc.toJS(), { reportInput: true });
  if (!parsed.success) {
    const errors: FlowIssue[] = parsed.error.issues.flatMap((i) => {
      const keys = i.code === 'unrecognized_keys' ? i.keys : [undefined];
      return issueMessage(i).map((message, n) => ({ severity: 'error' as const, message, line: lineAt(i.path as Path, keys[n]) }));
    });
    return { ok: false, errors, warnings: [] };
  }
  return validateFlow(parsed.data, ctx, lineAt);
}
