import { pairChecks, parseChecksFile, type PairResult, type ParseResult } from '@/lib/sql-parser';

export interface StoredPairing {
  source: ParseResult;
  /** null when the target reuses the source file. */
  target: ParseResult | null;
  pairing: PairResult;
}

const isBlank = (s: string | null | undefined) => !s || s.trim() === '';

/** Parses both stored files and pairs them (SPEC §5.3). A blank/absent target file reuses the source. */
export function pairStoredFiles(sourceContent: string | null | undefined, targetContent: string | null | undefined): StoredPairing {
  const source = parseChecksFile(sourceContent ?? '');
  const target = isBlank(targetContent) ? null : parseChecksFile(targetContent!);
  return { source, target, pairing: pairChecks(source, target) };
}

/** First blocking problem of the stored files, or null if the project can run. */
export function blockingPairingProblem(p: StoredPairing): string | null {
  const e = p.source.errors[0] ?? p.target?.errors[0] ?? p.pairing.errors[0];
  return e ? `${e.message}${e.line ? ` (line ${e.line})` : ''}` : null;
}
