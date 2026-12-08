import { cn } from 'cn';
import type { ReactNode } from 'react';

const KEYWORDS = new Set(
  (
    'select from where and or not in is null as join left right inner outer full cross on group by order having limit offset ' +
    'with union all distinct case when then else end cast coalesce count sum avg min max over partition asc desc between like ' +
    'exists top fetch first rows only true false interval date timestamp'
  ).split(' '),
);

// comment | string | quoted identifier | number | word | anything else
const TOKEN = /(--[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^']|'')*'?)|("(?:[^"]|"")*"?|`[^`]*`?|\[[^\]\n]*\]?)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_$]*)|([\s\S])/g;

/** Read-only SQL with light syntax highlighting (no dependencies, no HTML injection). */
export function SqlViewer({ sql, className }: { sql: string; className?: string }) {
  const out: ReactNode[] = [];
  let i = 0;
  let plain = '';
  const flush = () => {
    if (plain) out.push(plain);
    plain = '';
  };
  for (const m of sql.matchAll(TOKEN)) {
    const [text, comment, str, ident, num, word] = m;
    const cls = comment
      ? 'text-code-comment italic'
      : str
        ? 'text-code-string'
        : ident
          ? 'text-code-identifier'
          : num
            ? 'text-code-number'
            : word && KEYWORDS.has(word.toLowerCase())
              ? 'font-semibold text-code-keyword'
              : null;
    if (cls) {
      flush();
      out.push(
        <span key={i++} className={cls}>
          {text}
        </span>,
      );
    } else plain += text;
  }
  flush();
  return (
    <pre className={cn('overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre', className)}>
      <code>{out}</code>
    </pre>
  );
}
