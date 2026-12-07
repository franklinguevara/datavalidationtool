/** Response shapes shared by route handlers and client components (types only). */

export interface Issue {
  line: number;
  check?: string;
  message: string;
  side?: 'SOURCE' | 'TARGET';
}

export interface FileSummary {
  checks: number;
  errors: Issue[];
  warnings: Issue[];
}

/** `parseSummary()` in the project service; also returned by `POST …/connections/:role/sql`. */
export interface ParseSummary {
  source: FileSummary;
  target: FileSummary | null;
  pairing: { errors: Issue[]; warnings: Issue[]; reusedSourceForTarget: boolean };
}

export interface CheckPreview {
  name: string;
  description: string | null;
  line: number;
  keyColumns: string[];
  ignoreColumns: string[];
  tolerance: string;
  caseInsensitive: boolean;
  trim: boolean;
  disabled: boolean;
}

/** `POST /api/sql/parse`: `checks` are those of the first (or only) file. */
export interface SqlParseResponse extends ParseSummary {
  checks: CheckPreview[];
}

export interface SchedulePreviewResponse {
  summary: string;
  cronExpressions: string[];
  nextRuns: string[];
  highFrequency: boolean;
}

export type SqlFileValue = { fileName: string; content: string };
