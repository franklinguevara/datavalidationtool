/**
 * Minimal SQL lexer: just enough to tell code apart from strings, quoted identifiers and comments.
 *
 * Engines disagree on what is a comment or a string (`#` in MySQL, `\'` escapes in MySQL/Snowflake,
 * nested block comments in Postgres/SQL Server, `$$` strings in Postgres/Snowflake, MySQL `/*! … *\/`
 * executable comments). A statement is only accepted if it is safe under EVERY dialect, so text
 * hidden from one dialect but visible to another is still checked (SPEC §5.3, defense in depth).
 */

export type TokenKind = 'word' | 'semicolon' | 'placeholder' | 'other';

export interface Token {
  kind: TokenKind;
  /** Upper-cased for words; for placeholders the lower-cased name inside the braces; raw text otherwise. */
  value: string;
  start: number;
  end: number;
}

export interface Dialect {
  name: string;
  nestedBlockComments: boolean;
  /** `$$…$$` strings; `tagged` also allows `$tag$…$tag$`. */
  dollarQuotes: 'none' | 'plain' | 'tagged';
  /** Backslash escapes inside '…' and "…". */
  backslashEscapes: boolean;
  /** Postgres E'…' strings use backslash escapes. */
  eStrings: boolean;
  hashComments: boolean;
  slashSlashComments: boolean;
  /** MySQL: `--` starts a comment only when followed by whitespace/control char or end of input. */
  dashDashNeedsSpace: boolean;
  /** MySQL: content of `/*! … *\/` (and `/*M! … *\/`) is executed. */
  executableComments: boolean;
  bracketIdentifiers: boolean;
}

export const DIALECTS: readonly Dialect[] = [
  {
    name: 'postgres',
    nestedBlockComments: true,
    dollarQuotes: 'tagged',
    backslashEscapes: false,
    eStrings: true,
    hashComments: false,
    slashSlashComments: false,
    dashDashNeedsSpace: false,
    executableComments: false,
    bracketIdentifiers: false,
  },
  {
    name: 'mysql',
    nestedBlockComments: false,
    dollarQuotes: 'none',
    backslashEscapes: true,
    eStrings: false,
    hashComments: true,
    slashSlashComments: false,
    dashDashNeedsSpace: true,
    executableComments: true,
    bracketIdentifiers: false,
  },
  {
    name: 'mssql',
    nestedBlockComments: true,
    dollarQuotes: 'none',
    backslashEscapes: false,
    eStrings: false,
    hashComments: false,
    slashSlashComments: false,
    dashDashNeedsSpace: false,
    executableComments: false,
    bracketIdentifiers: true,
  },
  {
    name: 'snowflake',
    nestedBlockComments: false,
    dollarQuotes: 'plain',
    backslashEscapes: true,
    eStrings: false,
    hashComments: false,
    slashSlashComments: true,
    dashDashNeedsSpace: false,
    executableComments: false,
    bracketIdentifiers: false,
  },
];

const PLACEHOLDER = /^\{\{([^{}\n]*)\}\}/;

/** Oracle: plain quoting, `--` and non-nested block comments. Not in DIALECTS: its rules are a subset. */
export const ORACLE_DIALECT: Dialect = {
  name: 'oracle',
  nestedBlockComments: false,
  dollarQuotes: 'none',
  backslashEscapes: false,
  eStrings: false,
  hashComments: false,
  slashSlashComments: false,
  dashDashNeedsSpace: false,
  executableComments: false,
  bracketIdentifiers: false,
};

const isWordStart = (c: string) => /[A-Za-z_]/.test(c);
const isWordChar = (c: string) => /[A-Za-z0-9_$]/.test(c);

/** Tokenizes `src` (code tokens only; comments, strings and quoted identifiers are skipped). */
export function tokenize(src: string, d: Dialect): Token[] {
  const tokens: Token[] = [];
  const n = src.length;
  let i = 0;

  const skipQuoted = (quote: string, backslash: boolean): void => {
    // i points at the opening quote
    i++;
    while (i < n) {
      const c = src[i];
      if (backslash && c === '\\') {
        i += 2;
        continue;
      }
      if (c === quote) {
        if (src[i + 1] === quote) {
          i += 2;
          continue;
        }
        i++;
        return;
      }
      i++;
    }
  };

  const skipBlockComment = (): void => {
    // i points at "/*"
    let depth = 0;
    while (i < n) {
      if (src[i] === '/' && src[i + 1] === '*') {
        if (depth > 0 && !d.nestedBlockComments) {
          i += 2;
          continue;
        }
        depth++;
        i += 2;
        continue;
      }
      if (src[i] === '*' && src[i + 1] === '/') {
        depth--;
        i += 2;
        if (depth === 0) return;
        continue;
      }
      i++;
    }
  };

  const skipLine = (): void => {
    while (i < n && src[i] !== '\n') i++;
  };

  while (i < n) {
    const c = src[i];
    const next = src[i + 1];

    if (/\s/.test(c)) {
      i++;
      continue;
    }

    // Line comments
    if (c === '-' && next === '-') {
      const after = src[i + 2];
      if (!d.dashDashNeedsSpace || after === undefined || /[\s\x00-\x1f]/.test(after)) {
        skipLine();
        continue;
      }
    }
    if (d.hashComments && c === '#') {
      skipLine();
      continue;
    }
    if (d.slashSlashComments && c === '/' && next === '/') {
      skipLine();
      continue;
    }

    // Block comments (MySQL executable comments are code: drop the markers, lex the content)
    if (c === '/' && next === '*') {
      if (d.executableComments) {
        const m = /^\/\*M?!\d*/.exec(src.slice(i, i + 12));
        if (m) {
          i += m[0].length;
          continue;
        }
      }
      skipBlockComment();
      continue;
    }
    if (d.executableComments && c === '*' && next === '/') {
      i += 2;
      continue;
    }

    // Strings and quoted identifiers
    if (c === "'") {
      skipQuoted("'", d.backslashEscapes);
      continue;
    }
    if (c === '"') {
      skipQuoted('"', d.backslashEscapes);
      continue;
    }
    if (c === '`') {
      skipQuoted('`', false);
      continue;
    }
    if (d.bracketIdentifiers && c === '[') {
      skipQuoted(']', false);
      continue;
    }
    if (d.eStrings && (c === 'E' || c === 'e') && next === "'" && !(i > 0 && isWordChar(src[i - 1]))) {
      i++;
      skipQuoted("'", true);
      continue;
    }
    if (c === '$' && d.dollarQuotes !== 'none' && !(i > 0 && isWordChar(src[i - 1]))) {
      const m =
        d.dollarQuotes === 'tagged'
          ? /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(src.slice(i))
          : /^\$\$/.exec(src.slice(i, i + 2));
      if (m) {
        const tag = m[0];
        const close = src.indexOf(tag, i + tag.length);
        i = close === -1 ? n : close + tag.length;
        continue;
      }
    }

    // `{{ name }}` placeholders (SPEC_MONITORS_AND_RULES §2.4); one line, no braces inside.
    if (c === '{' && next === '{') {
      const m = PLACEHOLDER.exec(src.slice(i, i + 256));
      if (m) {
        tokens.push({ kind: 'placeholder', value: m[1]!.trim().toLowerCase(), start: i, end: i + m[0].length });
        i += m[0].length;
        continue;
      }
    }

    if (isWordStart(c)) {
      const start = i;
      while (i < n && isWordChar(src[i])) i++;
      tokens.push({ kind: 'word', value: src.slice(start, i).toUpperCase(), start, end: i });
      continue;
    }

    if (c === ';') {
      tokens.push({ kind: 'semicolon', value: ';', start: i, end: i + 1 });
      i++;
      continue;
    }

    tokens.push({ kind: 'other', value: c, start: i, end: i + 1 });
    i++;
  }
  return tokens;
}
