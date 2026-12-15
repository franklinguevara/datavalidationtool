import Decimal from 'decimal.js';
import { DIALECTS, tokenize, type Token } from './lexer';
import type { DirectiveName, ParseIssue, ParseResult, ParsedCheck } from './types';

/** Write/DDL keywords blocked as standalone tokens outside strings/comments (SPEC §5.3). */
export const BLOCKED_KEYWORDS = [
  'INSERT',
  'UPDATE',
  'DELETE',
  'MERGE',
  'DROP',
  'ALTER',
  'CREATE',
  'TRUNCATE',
  'GRANT',
  'REVOKE',
  'EXEC',
  'EXECUTE',
  'CALL',
  'COPY',
  'INTO',
] as const;
const BLOCKED = new Set<string>(BLOCKED_KEYWORDS);

/** The only `{{…}}` placeholders a check may use (SPEC_MONITORS_AND_RULES §2.4, A6). */
export const WINDOW_PLACEHOLDERS = ['window_start', 'window_end'] as const;

const CHECK_NAME = /^[a-z0-9_]+$/;
const HEADER = /^\s*--\s*@check\b\s*:?\s*(.*?)\s*$/;
const DIRECTIVE = /^\s*--\s*@([A-Za-z_]+)\b\s*(?::\s*(.*?))?\s*$/;
const NON_NEGATIVE_NUMBER = /^\d+(\.\d+)?([eE][-+]?\d+)?$/;
const FLAGS = new Set<DirectiveName>(['case_insensitive', 'trim', 'disabled']);
const KNOWN = new Set<DirectiveName>([
  'description',
  'key',
  'ignore',
  'tolerance',
  'case_insensitive',
  'trim',
  'disabled',
  'window_tz',
]);

/** A valid IANA time zone name (pure: Intl only). */
function isTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const splitList = (v: string) =>
  v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

/** Line (1-based, relative to the text) of a character offset. */
function lineOf(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text[i] === '\n') line++;
  return line;
}

interface StatementAnalysis {
  tokens: Token[];
  errors: { offset: number; message: string }[];
  lastCodeEnd: number;
}

function analyzeStatement(body: string): StatementAnalysis[] {
  return DIALECTS.map((d) => {
    const tokens = tokenize(body, d);
    const errors: StatementAnalysis['errors'] = [];
    const code = tokens.filter((t) => t.kind !== 'semicolon');
    if (code.length === 0) return { tokens, errors, lastCodeEnd: 0 };

    const first = tokens[0];
    if (first.kind !== 'word' || (first.value !== 'SELECT' && first.value !== 'WITH')) {
      errors.push({ offset: first.start, message: 'Statement must start with SELECT or WITH' });
    }

    // Count statements: groups of code tokens separated by `;`.
    let statements = 0;
    let inStatement = false;
    for (const t of tokens) {
      if (t.kind === 'semicolon') {
        inStatement = false;
      } else if (!inStatement) {
        inStatement = true;
        statements++;
        if (statements === 2) {
          errors.push({
            offset: t.start,
            message: 'More than one statement in a check (only one SELECT/WITH is allowed)',
          });
        }
      }
    }

    for (const t of code) {
      if (t.kind === 'placeholder' && !(WINDOW_PLACEHOLDERS as readonly string[]).includes(t.value)) {
        errors.push({
          offset: t.start,
          message: `Unknown placeholder ${body.slice(t.start, t.end)}: only {{window_start}} and {{window_end}} are supported`,
        });
      }
    }

    const seen = new Set<string>();
    for (const t of code) {
      if (t.kind === 'word' && BLOCKED.has(t.value) && !seen.has(t.value)) {
        seen.add(t.value);
        errors.push({
          offset: t.start,
          message:
            t.value === 'INTO'
              ? 'Blocked keyword INTO (SELECT … INTO writes data); only read-only queries are allowed'
              : `Blocked keyword ${t.value}; only read-only SELECT/WITH queries are allowed`,
        });
      }
    }
    return { tokens, errors, lastCodeEnd: code[code.length - 1].end };
  });
}

/** Parses one checks file (SPEC §5). Pure: no I/O. */
export function parseChecksFile(content: string): ParseResult {
  const text = content.replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const errors: ParseIssue[] = [];
  const warnings: ParseIssue[] = [];
  const checks: ParsedCheck[] = [];
  const empty = text.trim() === '';

  const headerIdx: number[] = [];
  lines.forEach((l, i) => {
    if (HEADER.test(l)) headerIdx.push(i);
  });

  if (headerIdx.length === 0) {
    errors.push({ line: 1, message: 'No @check header found (each check starts with "-- @check: <name>")' });
    return { checks, errors, warnings, empty };
  }

  // Preamble: only comments/whitespace allowed before the first @check.
  const preamble = lines.slice(0, headerIdx[0]).join('\n');
  for (const d of DIALECTS) {
    const t = tokenize(preamble, d)[0];
    if (t) {
      errors.push({ line: lineOf(preamble, t.start), message: 'SQL found before the first @check header' });
      break;
    }
  }

  const names = new Set<string>();

  headerIdx.forEach((h, idx) => {
    const end = idx + 1 < headerIdx.length ? headerIdx[idx + 1] : lines.length;
    const lineStart = h + 1;
    const name = HEADER.exec(lines[h])![1];
    const blockErrors: ParseIssue[] = [];
    const err = (line: number, message: string) =>
      blockErrors.push({ line, check: name || undefined, message });
    const warn = (line: number, message: string) =>
      warnings.push({ line, check: name || undefined, message });

    if (!name) err(lineStart, 'Check name is missing after @check:');
    else if (name.length > 100) err(lineStart, 'Check name must be at most 100 characters');
    else if (!CHECK_NAME.test(name))
      err(lineStart, `Invalid check name "${name}": use lowercase letters, digits and _`);
    else if (names.has(name)) err(lineStart, `Duplicate check name "${name}"`);
    if (name) names.add(name);

    const check: ParsedCheck = {
      name,
      description: null,
      sql: '',
      keyColumns: [],
      ignoreColumns: [],
      tolerance: '0',
      caseInsensitive: false,
      trim: false,
      disabled: false,
      windowTz: null,
      lineStart,
      setDirectives: [],
    };

    // Directive area: comment/blank lines right after the header.
    let i = h + 1;
    for (; i < end; i++) {
      const line = lines[i];
      if (line.trim() === '') continue;
      if (!/^\s*--/.test(line)) break;
      const m = DIRECTIVE.exec(line);
      if (!m) continue;
      const directive = m[1].toLowerCase() as DirectiveName;
      const value = m[2] ?? '';
      const ln = i + 1;
      if (!KNOWN.has(directive)) {
        warn(ln, `Unknown directive @${m[1]} (ignored)`);
        continue;
      }
      if (check.setDirectives.includes(directive)) {
        warn(ln, `@${directive} is set more than once; the last value is used`);
      } else {
        check.setDirectives.push(directive);
      }
      if (FLAGS.has(directive)) {
        if (value) warn(ln, `@${directive} takes no value; "${value}" is ignored`);
        if (directive === 'case_insensitive') check.caseInsensitive = true;
        if (directive === 'trim') check.trim = true;
        if (directive === 'disabled') check.disabled = true;
        continue;
      }
      switch (directive) {
        case 'description':
          check.description = value || null;
          break;
        case 'key':
        case 'ignore': {
          const cols = splitList(value);
          if (cols.length === 0) err(ln, `@${directive} needs at least one column name`);
          if (directive === 'key') check.keyColumns = cols;
          else check.ignoreColumns = cols;
          break;
        }
        case 'tolerance':
          if (!NON_NEGATIVE_NUMBER.test(value)) {
            err(ln, `@tolerance must be a non-negative number (got "${value}")`);
          } else {
            check.tolerance = new Decimal(value).toFixed();
          }
          break;
        case 'window_tz':
          if (!isTimeZone(value)) err(ln, `@window_tz must be an IANA time zone such as UTC or America/Chicago (got "${value}")`);
          else check.windowTz = value;
          break;
      }
    }

    // Statement body.
    const bodyStartLine = i + 1;
    const body = lines.slice(i, end).join('\n');
    lines.slice(i, end).forEach((l, k) => {
      if (DIRECTIVE.test(l))
        warn(bodyStartLine + k, 'Directive ignored: directives must come before the SQL statement');
    });

    const analyses = analyzeStatement(body);
    if (analyses.every((a) => a.tokens.every((t) => t.kind === 'semicolon'))) {
      err(lineStart, 'Check has no SQL statement');
    } else {
      const seen = new Set<string>();
      for (const a of analyses) {
        for (const e of a.errors) {
          if (seen.has(e.message)) continue;
          seen.add(e.message);
          err(bodyStartLine + lineOf(body, e.offset) - 1, e.message);
        }
      }
      const sqlEnd = Math.max(...analyses.map((a) => a.lastCodeEnd));
      check.sql = body.slice(0, sqlEnd).trim();
      const windowed = analyses.some((a) => a.tokens.some((t) => t.kind === 'placeholder' && (WINDOW_PLACEHOLDERS as readonly string[]).includes(t.value)));
      if (check.windowTz && !windowed) warn(lineStart, '@window_tz has no effect: the check uses neither {{window_start}} nor {{window_end}}');
    }

    if (check.setDirectives.includes('tolerance') && check.keyColumns.length === 0) {
      warn(lineStart, '@tolerance on a check without @key only applies when both sides return a single row');
    }
    const keyLower = new Set(check.keyColumns.map((c) => c.toLowerCase()));
    for (const c of check.ignoreColumns) {
      if (keyLower.has(c.toLowerCase()))
        warn(lineStart, `Column "${c}" is both a @key and an @ignore column`);
    }

    errors.push(...blockErrors);
    if (blockErrors.length === 0) checks.push(check);
  });

  return { checks, errors, warnings, empty };
}
