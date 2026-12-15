import { cn } from 'cn';
import { t } from '@/i18n/en';
import type { CheckEvidence } from '@/lib/runs/evidence';

const e = t.report.evidence;

/** A SHA-256 fingerprint, whole (it is evidence), wrapping inside narrow boxes. */
export function Fingerprint({ value }: { value: string }) {
  return (
    <span className="font-mono text-xs break-all text-muted-foreground">
      {e.sha256} {value}
    </span>
  );
}

/**
 * How a check compared (test report 1650, F9): key, ignored columns, tolerance, trim and case.
 * Always shown, so a reader can tell "matched" from "matched because trimming was on".
 */
export function CheckSettings({ ev, className }: { ev: CheckEvidence; className?: string }) {
  const onOff = (v: boolean) => (v ? e.on : e.off);
  const items: [string, string][] = [
    [e.key, ev.keyColumns.length ? ev.keyColumns.join(', ') : e.keyNone],
    [e.ignored, ev.ignoreColumns.length ? ev.ignoreColumns.join(', ') : e.ignoredNone],
    [e.tolerance, ev.tolerance === '0' ? e.toleranceExact : ev.tolerance],
    [e.trim, onOff(ev.trim)],
    [e.caseInsensitive, onOff(ev.caseInsensitive)],
  ];
  return (
    <dl aria-label={e.settings} className={cn('flex flex-wrap gap-x-5 gap-y-1 text-sm', className)}>
      {items.map(([label, value]) => (
        <div key={label} className="flex gap-1.5">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className={cn(label === e.key || label === e.ignored ? 'font-mono' : '', 'font-medium')}>
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Both queries with their fingerprints. */
export function CheckSql({ ev }: { ev: CheckEvidence }) {
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {(
        [
          [e.sourceSql, ev.sourceSql, ev.sourceSqlSha256],
          [e.targetSql, ev.targetSql, ev.targetSqlSha256],
        ] as const
      ).map(([label, sql, hash]) => (
        <figure key={label} className="min-w-0 space-y-1">
          <figcaption className="text-xs font-semibold text-muted-foreground">{label}</figcaption>
          <pre
            className="overflow-x-auto rounded-md border bg-surface-sunken p-3 font-mono text-xs whitespace-pre-wrap"
            style={{ overflowWrap: 'anywhere' }}
          >
            {sql}
          </pre>
          <Fingerprint value={hash} />
        </figure>
      ))}
    </div>
  );
}

/** On screen: description, settings, and the SQL behind a disclosure (F9, F10). */
export function CheckEvidencePanel({ ev }: { ev: CheckEvidence }) {
  return (
    <div className="space-y-3">
      {ev.description ? <p className="text-sm">{ev.description}</p> : null}
      <CheckSettings ev={ev} />
      <details className="group rounded-md border bg-surface">
        <summary className="cursor-pointer px-3 py-2 text-sm font-medium select-none">{e.sqlToggle}</summary>
        <div className="border-t p-3">
          <CheckSql ev={ev} />
        </div>
      </details>
    </div>
  );
}

/** Print appendix: every check as run, with its SQL and fingerprints (F9). */
export function EvidenceAppendix({ checks }: { checks: CheckEvidence[] }) {
  return (
    <section aria-labelledby="appendix-heading" className="space-y-4 break-before-page">
      <div>
        <h2 id="appendix-heading" className="text-base font-semibold">
          {e.appendix}
        </h2>
        <p className="text-xs text-muted-foreground">{e.appendixIntro}</p>
      </div>
      {checks.map((ev) => (
        <article key={ev.name} className="space-y-2 border-t pt-3">
          <h3 className="font-mono text-sm font-semibold">{ev.name}</h3>
          {ev.description ? <p className="text-sm">{ev.description}</p> : null}
          <CheckSettings ev={ev} className="text-xs" />
          <CheckSql ev={ev} />
        </article>
      ))}
    </section>
  );
}
