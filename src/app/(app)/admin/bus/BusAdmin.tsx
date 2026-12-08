'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { NativeSelect } from '@/components/NativeSelect';
import { PeoplePicker, type DirectoryPerson } from '@/components/PeoplePicker';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/client-api';

interface Bu {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  archived: boolean;
  members: number;
  projectCount: number;
  projects: { id: string; name: string }[];
  owner: { id: string; name: string; email: string } | null;
}

type DialogState = { kind: 'create' } | { kind: 'edit'; bu: Bu } | { kind: 'owner'; bu: Bu } | { kind: 'delete'; bu: Bu } | null;

function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok: string, after?: () => void) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      after?.();
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

export function BusAdmin({ bus }: { bus: Bu[] }) {
  const [dialog, setDialog] = useState<DialogState>(null);
  const { busy, run } = useAction();
  const close = () => setDialog(null);
  return (
    <>
      <div className="flex justify-end">
        <Button onClick={() => setDialog({ kind: 'create' })}>New business unit</Button>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Owner</TableHead>
            <TableHead>Members</TableHead>
            <TableHead>Projects</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {bus.map((b) => (
            <TableRow key={b.id}>
              <TableCell>
                <Link href={`/bu/${b.slug}/projects`} className="font-medium underline-offset-4 hover:underline">
                  {b.name}
                </Link>
                <p className="text-xs text-muted-foreground">/{b.slug}</p>
              </TableCell>
              <TableCell className="text-sm">
                {b.owner ? (
                  <>
                    {b.owner.name}
                    <p className="text-xs text-muted-foreground">{b.owner.email}</p>
                  </>
                ) : (
                  <Badge variant="destructive">No owner</Badge>
                )}
              </TableCell>
              <TableCell className="text-sm">{b.members}</TableCell>
              <TableCell className="text-sm">{b.projectCount}</TableCell>
              <TableCell>{b.archived ? <Badge variant="outline">Archived</Badge> : <Badge variant="secondary">Active</Badge>}</TableCell>
              <TableCell className="space-x-1 text-right whitespace-nowrap">
                <Button size="sm" variant="outline" onClick={() => setDialog({ kind: 'edit', bu: b })}>
                  Edit
                </Button>
                {!b.archived ? (
                  <Button size="sm" variant="outline" onClick={() => setDialog({ kind: 'owner', bu: b })}>
                    {b.owner ? 'Transfer owner' : 'Assign owner'}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => run(() => api(`/api/bus/${b.id}`, { method: 'PATCH', body: { archived: !b.archived } }), b.archived ? `Restored ${b.name}` : `Archived ${b.name}`)}
                >
                  {b.archived ? 'Unarchive' : 'Archive'}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'delete', bu: b })}>
                  Delete
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {dialog?.kind === 'create' ? <CreateDialog onClose={close} /> : null}
      {dialog?.kind === 'edit' ? <EditDialog bu={dialog.bu} onClose={close} /> : null}
      {dialog?.kind === 'owner' ? <OwnerDialog bu={dialog.bu} onClose={close} /> : null}
      {dialog?.kind === 'delete' ? <DeleteDialog bu={dialog.bu} bus={bus} onClose={close} /> : null}
    </>
  );
}

function CreateDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [owner, setOwner] = useState<DirectoryPerson[]>([]);
  const { busy, run } = useAction();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>New business unit</DialogTitle>
          <DialogDescription>Every business unit has exactly one Owner.</DialogDescription>
        </DialogHeader>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Name</span>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Description</span>
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} />
        </label>
        <p className="text-sm font-medium">Owner</p>
        <PeoplePicker id="bu-owner" selected={owner} onChange={setOwner} multiple={false} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={busy || name.trim().length < 2 || owner.length !== 1}
            onClick={() => run(() => api('/api/bus', { body: { name, description: description || null, owner: { entraOid: owner[0].oid } } }), `Created ${name}`, onClose)}
          >
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditDialog({ bu, onClose }: { bu: Bu; onClose: () => void }) {
  const [name, setName] = useState(bu.name);
  const [description, setDescription] = useState(bu.description ?? '');
  const { busy, run } = useAction();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit {bu.name}</DialogTitle>
          <DialogDescription>The URL slug (/{bu.slug}) does not change.</DialogDescription>
        </DialogHeader>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Name</span>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Description</span>
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} />
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy || name.trim().length < 2} onClick={() => run(() => api(`/api/bus/${bu.id}`, { method: 'PATCH', body: { name, description: description || null } }), 'Saved', onClose)}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function OwnerDialog({ bu, onClose }: { bu: Bu; onClose: () => void }) {
  const [owner, setOwner] = useState<DirectoryPerson[]>([]);
  const [previous, setPrevious] = useState<'ADMIN' | 'REMOVE'>('ADMIN');
  const { busy, run } = useAction();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{bu.owner ? 'Transfer ownership' : 'Assign owner'} — {bu.name}</DialogTitle>
          {bu.owner ? <DialogDescription>Current Owner: {bu.owner.name}</DialogDescription> : null}
        </DialogHeader>
        <PeoplePicker id="new-owner" selected={owner} onChange={setOwner} multiple={false} />
        {bu.owner ? (
          <label className="space-y-1 text-sm">
            <span className="font-medium">The current Owner</span>
            <NativeSelect value={previous} onChange={(e) => setPrevious(e.target.value as 'ADMIN' | 'REMOVE')}>
              <option value="ADMIN">becomes a BU Admin</option>
              <option value="REMOVE">is removed from the business unit</option>
            </NativeSelect>
          </label>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={busy || owner.length !== 1}
            onClick={() => run(() => api(`/api/bus/${bu.id}/owner`, { body: { entraOid: owner[0].oid, previousOwner: previous } }), 'Owner changed', onClose)}
          >
            Confirm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Delete (A7): blocked while the BU has projects; each can be moved to another BU from here. */
function DeleteDialog({ bu, bus, onClose }: { bu: Bu; bus: Bu[]; onClose: () => void }) {
  const [typed, setTyped] = useState('');
  const [moveTo, setMoveTo] = useState<Record<string, string>>({});
  const { busy, run } = useAction();
  const targets = bus.filter((b) => b.id !== bu.id && !b.archived);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Delete {bu.name}</DialogTitle>
          <DialogDescription>
            {bu.projects.length
              ? 'A business unit with projects cannot be deleted. Move its projects to another business unit, delete them, or archive this business unit instead.'
              : 'This removes the business unit and its memberships. Audit events are kept.'}
          </DialogDescription>
        </DialogHeader>
        {bu.projects.length ? (
          <ul className="space-y-2">
            {bu.projects.map((p) => (
              <li key={p.id} className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                <NativeSelect className="w-48" aria-label={`Move ${p.name} to`} value={moveTo[p.id] ?? ''} onChange={(e) => setMoveTo({ ...moveTo, [p.id]: e.target.value })}>
                  <option value="">Move to…</option>
                  {targets.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </NativeSelect>
                <Button
                  size="sm"
                  disabled={busy || !moveTo[p.id]}
                  onClick={() => run(() => api(`/api/projects/${p.id}/move`, { body: { buId: moveTo[p.id] } }), `Moved ${p.name}`, onClose)}
                >
                  Move
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <label className="space-y-1 text-sm">
            <span>
              Type <strong>{bu.name}</strong> to confirm
            </span>
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          {bu.projects.length ? null : (
            <Button variant="destructive" disabled={busy || typed !== bu.name} onClick={() => run(() => api(`/api/bus/${bu.id}`, { method: 'DELETE' }), `Deleted ${bu.name}`, onClose)}>
              Delete
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
