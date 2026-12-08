'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { defectTypeLabel } from '@/components/DefectTable';
import { NativeSelect } from '@/components/NativeSelect';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { DEFECT_TYPES } from '@/lib/compare/types';
import { api } from '@/lib/client-api';
import { VIEW_RUN_STATUSES, WIDGETS, type ViewDefinition, type Widget } from '@/lib/validation/views';

const WIDGET_LABELS: Record<Widget, string> = {
  latestStatus: 'Latest status per project',
  statusOverTime: 'Run status over time',
  defectsOverTime: 'Defects by type over time',
  topFailingChecks: 'Top failing checks',
  runsList: 'Runs list',
};
export { WIDGET_LABELS };

export interface EditableView {
  id: string;
  name: string;
  description: string | null;
  visibility: 'PRIVATE' | 'BU';
  definition: ViewDefinition;
}

const DEFAULT_DEF: ViewDefinition = {
  projectIds: 'ALL',
  timeRange: { kind: 'relative', last: '7d' },
  filters: { triggers: [], statuses: [], checkNames: [], defectTypes: [], includeAccepted: true },
  layout: { latestStatus: true, statusOverTime: true, defectsOverTime: true, topFailingChecks: true, runsList: true },
};

function toggle<T>(list: readonly T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

/** Create/edit a saved view in a side sheet (P2 §5.4). */
export function ViewEditor({
  buId,
  buSlug,
  projects,
  view,
  open,
  onOpenChange,
}: {
  buId: string;
  buSlug: string;
  projects: { id: string; name: string }[];
  view: EditableView | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const router = useRouter();
  const [name, setName] = useState(view?.name ?? '');
  const [description, setDescription] = useState(view?.description ?? '');
  const [visibility, setVisibility] = useState<'PRIVATE' | 'BU'>(view?.visibility ?? 'BU');
  const [def, setDef] = useState<ViewDefinition>(view?.definition ?? DEFAULT_DEF);
  const [checkNames, setCheckNames] = useState((view?.definition.filters.checkNames ?? []).join(', '));
  const [busy, setBusy] = useState(false);
  const f = def.filters;
  const setFilters = (patch: Partial<ViewDefinition['filters']>) => setDef({ ...def, filters: { ...f, ...patch } });
  const selectedProjects = def.projectIds === 'ALL' ? [] : def.projectIds;

  const save = async () => {
    setBusy(true);
    const body = {
      name,
      description: description.trim() || null,
      visibility,
      definition: { ...def, filters: { ...f, checkNames: checkNames.split(',').map((s) => s.trim()).filter(Boolean) } },
    };
    try {
      if (view) {
        await api(`/api/views/${view.id}`, { method: 'PATCH', body });
        toast.success('View saved');
        onOpenChange(false);
        router.refresh();
      } else {
        const r = await api<{ id: string }>(`/api/bus/${buId}/views`, { body });
        toast.success('View created');
        router.push(`/bu/${buSlug}/views/${r.id}`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{view ? 'Edit view' : 'New view'}</SheetTitle>
          <SheetDescription>A view stores filters, not data: it shows live results each time it opens.</SheetDescription>
        </SheetHeader>
        <div className="space-y-4 px-4 text-sm">
          <label className="block space-y-1">
            <span className="font-medium">Name</span>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
          </label>
          <label className="block space-y-1">
            <span className="font-medium">Description</span>
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
          </label>
          <fieldset className="space-y-1">
            <legend className="font-medium">Visibility</legend>
            <label className="flex items-center gap-2">
              <input type="radio" name="visibility" checked={visibility === 'BU'} onChange={() => setVisibility('BU')} />
              Everyone in the business unit
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="visibility" checked={visibility === 'PRIVATE'} onChange={() => setVisibility('PRIVATE')} />
              Only me
            </label>
          </fieldset>
          <fieldset className="space-y-1">
            <legend className="font-medium">Projects</legend>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={def.projectIds === 'ALL'} onChange={(e) => setDef({ ...def, projectIds: e.target.checked ? 'ALL' : [] })} />
              All projects in this business unit
            </label>
            {def.projectIds !== 'ALL' ? (
              <div className="max-h-48 space-y-1 overflow-y-auto rounded border p-2">
                {projects.map((p) => (
                  <label key={p.id} className="flex items-center gap-2">
                    <input type="checkbox" checked={selectedProjects.includes(p.id)} onChange={() => setDef({ ...def, projectIds: toggle(selectedProjects, p.id) })} />
                    {p.name}
                  </label>
                ))}
              </div>
            ) : null}
          </fieldset>
          <fieldset className="space-y-1">
            <legend className="font-medium">Time range</legend>
            <NativeSelect
              aria-label="Time range"
              value={def.timeRange.kind === 'relative' ? def.timeRange.last : 'absolute'}
              onChange={(e) => {
                const v = e.target.value;
                const today = new Date().toISOString().slice(0, 10);
                setDef({ ...def, timeRange: v === 'absolute' ? { kind: 'absolute', from: today, to: today } : { kind: 'relative', last: v as '24h' | '7d' | '30d' } });
              }}
            >
              <option value="24h">Last 24 hours</option>
              <option value="7d">Last 7 days</option>
              <option value="30d">Last 30 days</option>
              <option value="absolute">Dates (UTC)…</option>
            </NativeSelect>
            {def.timeRange.kind === 'absolute' ? (
              <div className="flex gap-2">
                <label className="space-y-1">
                  <span className="text-xs">From</span>
                  <Input type="date" value={def.timeRange.from} onChange={(e) => setDef({ ...def, timeRange: { ...def.timeRange, from: e.target.value } as ViewDefinition['timeRange'] })} />
                </label>
                <label className="space-y-1">
                  <span className="text-xs">To</span>
                  <Input type="date" value={def.timeRange.to} onChange={(e) => setDef({ ...def, timeRange: { ...def.timeRange, to: e.target.value } as ViewDefinition['timeRange'] })} />
                </label>
              </div>
            ) : null}
          </fieldset>
          <fieldset className="space-y-1">
            <legend className="font-medium">Run trigger (none = all)</legend>
            {(['MANUAL', 'SCHEDULED'] as const).map((t) => (
              <label key={t} className="mr-4 inline-flex items-center gap-2">
                <input type="checkbox" checked={f.triggers.includes(t)} onChange={() => setFilters({ triggers: toggle(f.triggers, t) })} />
                {t === 'MANUAL' ? 'Manual' : 'Scheduled'}
              </label>
            ))}
          </fieldset>
          <fieldset className="space-y-1">
            <legend className="font-medium">Run status (none = all)</legend>
            <div className="grid grid-cols-2 gap-1">
              {VIEW_RUN_STATUSES.map((s) => (
                <label key={s} className="flex items-center gap-2">
                  <input type="checkbox" checked={f.statuses.includes(s)} onChange={() => setFilters({ statuses: toggle(f.statuses, s) })} />
                  {s.replaceAll('_', ' ').toLowerCase()}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="block space-y-1">
            <span className="font-medium">Check names (comma-separated, empty = all)</span>
            <Input value={checkNames} onChange={(e) => setCheckNames(e.target.value)} />
          </label>
          <fieldset className="space-y-1">
            <legend className="font-medium">Defect types (none = all)</legend>
            <div className="grid grid-cols-2 gap-1">
              {DEFECT_TYPES.map((t) => (
                <label key={t} className="flex items-center gap-2">
                  <input type="checkbox" checked={f.defectTypes.includes(t)} onChange={() => setFilters({ defectTypes: toggle(f.defectTypes, t) })} />
                  {defectTypeLabel(t)}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={f.includeAccepted} onChange={(e) => setFilters({ includeAccepted: e.target.checked })} />
            Include accepted defects
          </label>
          <fieldset className="space-y-1">
            <legend className="font-medium">Widgets</legend>
            {WIDGETS.map((w) => (
              <label key={w} className="flex items-center gap-2">
                <input type="checkbox" checked={def.layout[w]} onChange={(e) => setDef({ ...def, layout: { ...def.layout, [w]: e.target.checked } })} />
                {WIDGET_LABELS[w]}
              </label>
            ))}
          </fieldset>
        </div>
        <SheetFooter>
          <Button disabled={busy || !name.trim() || (def.projectIds !== 'ALL' && def.projectIds.length === 0)} onClick={save}>
            {view ? 'Save view' : 'Create view'}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

/** A button that opens the editor (keeps the sheet state local to the page). */
export function ViewEditorButton(props: Omit<Parameters<typeof ViewEditor>[0], 'open' | 'onOpenChange'> & { label: string; variant?: 'default' | 'outline' }) {
  const [open, setOpen] = useState(false);
  const { label, variant, ...rest } = props;
  return (
    <>
      <Button variant={variant ?? 'default'} onClick={() => setOpen(true)}>
        {label}
      </Button>
      {open ? <ViewEditor {...rest} open={open} onOpenChange={setOpen} /> : null}
    </>
  );
}
