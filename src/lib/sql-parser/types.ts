export type DirectiveName =
  'description' | 'key' | 'ignore' | 'tolerance' | 'case_insensitive' | 'trim' | 'disabled';

export interface ParsedCheck {
  name: string;
  description: string | null;
  /** Statement text without the trailing `;` (comments inside the statement are kept). */
  sql: string;
  keyColumns: string[];
  ignoreColumns: string[];
  /** Non-negative decimal as a canonical string (no float). */
  tolerance: string;
  caseInsensitive: boolean;
  trim: boolean;
  disabled: boolean;
  /** 1-based line of the `-- @check:` header. */
  lineStart: number;
  /** Directives explicitly written in the file (used to detect source/target conflicts). */
  setDirectives: DirectiveName[];
}

export interface ParseIssue {
  /** 1-based line number. */
  line: number;
  check?: string;
  message: string;
}

export interface ParseResult {
  checks: ParsedCheck[];
  errors: ParseIssue[];
  warnings: ParseIssue[];
  /** True when the file has no content besides whitespace. */
  empty: boolean;
}

export interface PairIssue extends ParseIssue {
  side?: 'SOURCE' | 'TARGET';
}

export interface PairedCheck {
  name: string;
  description: string | null;
  sourceSql: string;
  targetSql: string;
  keyColumns: string[];
  ignoreColumns: string[];
  tolerance: string;
  caseInsensitive: boolean;
  trim: boolean;
  disabled: boolean;
  sortOrder: number;
}

export interface PairResult {
  checks: PairedCheck[];
  errors: PairIssue[];
  warnings: PairIssue[];
  /** The target file was empty/absent so the source SQL is used on both sides. */
  reusedSourceForTarget: boolean;
}
