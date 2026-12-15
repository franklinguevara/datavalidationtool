'use client';

import { ArrowRight, Ban, CheckCheck, KeyRound, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { cn } from 'cn';
import { t } from '@/i18n/en';
import type { FlowDefinition } from '@/lib/flows/types';
import { humanMinutes } from './flowMeta';

const P = t.flows.preview;

/**
 * Auto-drawn stage preview (FH §7): one box per stage, left to right in YAML order, with its system(s),
 * check, predecessor and time limit; endings and corrections as branches underneath. Keeps showing the
 * last flow that parsed while the YAML has errors. An ordered list, so it reads the same without the boxes.
 */
export function FlowPreview({ flow }: { flow: FlowDefinition | null }) {
  const [last, setLast] = useState<FlowDefinition | null>(flow);
  if (flow && flow !== last) setLast(flow);
  const f = flow ?? last;
  const sys = f?.systems ?? { source: 'source', target: 'target' };
  const label = (id: string | null) => f?.stages.find((s) => s.id === id)?.label ?? id ?? '';
  return (
    <section aria-labelledby="flow-preview-heading" className={cn('space-y-3', !flow && f ? 'opacity-60' : '')}>
      <div>
        <h2 id="flow-preview-heading" className="text-lg font-semibold">
          {P.title}
        </h2>
        <p className="text-sm text-muted-foreground">{f ? P.intro : P.none}</p>
      </div>
      {f ? (
        <>
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <KeyRound className="size-4" aria-hidden />
              {P.keyMap(f.keyMap.check, f.keyMap.connection)}
            </span>
            <span>{P.trackFor(humanMinutes(f.trackForMinutes))}</span>
          </p>
          {/* Scrolls sideways with many stages: focusable so the keyboard can scroll it. */}
          <ol tabIndex={0} aria-label={P.title} className="flex gap-2 overflow-x-auto pb-2 focus-visible:outline-2 focus-visible:outline-brand">
            {f.stages.map((s, n) => (
              <li key={s.id} className="flex shrink-0 items-center gap-2">
                {n > 0 ? <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden /> : null}
                <div className={cn('w-52 space-y-1 rounded-md border bg-surface p-3 text-xs', s.enabled ? '' : 'border-dashed text-muted-foreground')}>
                  <p className="text-sm font-semibold">
                    {s.label}
                    {s.enabled ? null : <span className="ml-1 font-normal">({P.disabled})</span>}
                  </p>
                  <p className="font-mono text-muted-foreground">{s.id}</p>
                  <p>{s.side === 'both' ? t.flows.side.both : s.side === 'source_only' ? t.flows.side.source_only(sys.source) : t.flows.side.target_only(sys.target)}</p>
                  <p className="font-mono">{s.check ?? P.fromKeyMap}</p>
                  {s.after ? <p>{[P.after(label(s.after)), s.withinMinutes ? P.within(humanMinutes(s.withinMinutes)) : null].filter(Boolean).join(', ')}</p> : null}
                  {s.appliesTo ? <p>{P.appliesTo(Object.entries(s.appliesTo).map(([k, v]) => `${k} = ${String(v)}`).join(', '))}</p> : null}
                  <p className="flex flex-wrap gap-1">
                    {s.cardinality === 'many' ? <Chip>{P.many}</Chip> : null}
                    {s.repeatable ? <Chip>{P.repeatable}</Chip> : null}
                    {s.compare ? <Chip>{P.compare}</Chip> : null}
                  </p>
                </div>
              </li>
            ))}
          </ol>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">{P.endings}</h3>
            <ul className="space-y-1 text-sm">
              {f.endings.map((e) => (
                <li key={e.name} className="flex items-center gap-2">
                  {e.kind === 'complete' ? <CheckCheck className="size-4 text-status-pass" aria-hidden /> : <Ban className="size-4 text-muted-foreground" aria-hidden />}
                  <span className="font-mono text-xs">{e.name}</span>
                  <span>{e.kind === 'complete' ? P.complete(label(e.whenStageDone)) : P.cancel(e.check ?? '')}</span>
                </li>
              ))}
              {f.corrections ? (
                <li className="flex items-center gap-2">
                  <RotateCcw className="size-4 text-muted-foreground" aria-hidden />
                  <span>{P.corrections(f.corrections.check, humanMinutes(f.corrections.reopensForMinutes))}</span>
                </li>
              ) : null}
            </ul>
          </div>
        </>
      ) : null}
    </section>
  );
}

function Chip({ children }: { children: React.ReactNode }) {
  return <span className="rounded-sm bg-surface-sunken px-1.5 py-0.5">{children}</span>;
}
