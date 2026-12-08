'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { NativeSelect } from '@/components/NativeSelect';
import { PeoplePicker, type DirectoryPerson } from '@/components/PeoplePicker';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/client-api';
import { ROLE_LABELS } from '@/lib/format';

type Role = 'ADMIN' | 'MAINTAINER' | 'READER';
interface Member {
  id: string;
  role: 'OWNER' | Role;
  userId: string;
  name: string;
  email: string;
  jobTitle: string | null;
  status: 'INVITED' | 'ACTIVE' | 'DISABLED';
  lastSignInAt: string | null;
  projectIds: string[];
  addedBy: string | null;
}
interface Project {
  id: string;
  name: string;
}

const STATUS_LABEL = { INVITED: 'Invited', ACTIVE: 'Active', DISABLED: 'Disabled' } as const;

export function MembersManager({
  buId,
  members,
  projects,
  canManage,
  grantable,
  selfId,
  systemAdmin,
}: {
  buId: string;
  members: Member[];
  projects: Project[];
  canManage: boolean;
  grantable: Role[];
  selfId: string | null;
  systemAdmin: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Member | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);
  const projectName = new Map(projects.map((p) => [p.id, p.name]));

  return (
    <>
      {canManage ? (
        <div className="flex justify-end">
          <Button onClick={() => setAdding(true)}>Add people</Button>
        </div>
      ) : null}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Role</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Assigned projects</TableHead>
            <TableHead>Last sign-in</TableHead>
            <TableHead>Added by</TableHead>
            {canManage ? <TableHead className="text-right">Actions</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {members.map((m) => {
            const locked = m.role === 'OWNER' || m.userId === selfId;
            return (
              <TableRow key={m.id}>
                <TableCell>
                  <span className="font-medium">{m.name}</span>
                  <p className="text-xs text-muted-foreground">
                    {m.email}
                    {m.jobTitle ? ` · ${m.jobTitle}` : ''}
                  </p>
                </TableCell>
                <TableCell className="text-sm">
                  {ROLE_LABELS[m.role]}
                  {m.role === 'OWNER' ? (
                    <span className="ml-1" role="img" aria-label="Locked: only a System Admin can change the Owner" title="Only a System Admin can change the BU Owner">
                      🔒
                    </span>
                  ) : null}
                </TableCell>
                <TableCell>
                  <Badge variant={m.status === 'DISABLED' ? 'destructive' : m.status === 'INVITED' ? 'outline' : 'secondary'}>{STATUS_LABEL[m.status]}</Badge>
                </TableCell>
                <TableCell className="max-w-56 text-sm">{m.role === 'READER' ? m.projectIds.map((p) => projectName.get(p) ?? p).join(', ') || '—' : '—'}</TableCell>
                <TableCell className="text-sm">{m.lastSignInAt ? new Date(m.lastSignInAt).toLocaleString() : 'Never'}</TableCell>
                <TableCell className="text-sm">{m.addedBy ?? '—'}</TableCell>
                {canManage ? (
                  <TableCell className="space-x-2 text-right">
                    {locked ? (
                      <span className="text-xs text-muted-foreground">
                        {m.userId === selfId ? 'You' : systemAdmin ? 'Use Admin → Transfer ownership' : 'Owner'}
                      </span>
                    ) : (
                      <>
                        <Button size="sm" variant="outline" onClick={() => setEditing(m)}>
                          Edit
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setRemoving(m)}>
                          Remove
                        </Button>
                      </>
                    )}
                  </TableCell>
                ) : null}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {canManage ? <AddDialog open={adding} onOpenChange={setAdding} buId={buId} grantable={grantable} projects={projects} /> : null}
      {editing ? <EditDialog member={editing} onClose={() => setEditing(null)} buId={buId} grantable={grantable} projects={projects} /> : null}
      {removing ? <RemoveDialog member={removing} onClose={() => setRemoving(null)} buId={buId} /> : null}
    </>
  );
}

function ProjectChecklist({ projects, value, onChange }: { projects: Project[]; value: string[]; onChange: (v: string[]) => void }) {
  if (!projects.length) return <p className="text-sm text-muted-foreground">This business unit has no projects yet.</p>;
  return (
    <fieldset className="max-h-48 space-y-1 overflow-auto rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">Projects this Report Reader can see</legend>
      {projects.map((p) => (
        <label key={p.id} className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={value.includes(p.id)} onChange={(e) => onChange(e.target.checked ? [...value, p.id] : value.filter((x) => x !== p.id))} />
          {p.name}
        </label>
      ))}
    </fieldset>
  );
}

function RoleSelect({ value, onChange, grantable, id }: { value: Role; onChange: (r: Role) => void; grantable: Role[]; id: string }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium">
        Role
      </label>
      <NativeSelect id={id} value={value} onChange={(e) => onChange(e.target.value as Role)}>
        {grantable.map((r) => (
          <option key={r} value={r}>
            {ROLE_LABELS[r]}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

function AddDialog({ open, onOpenChange, buId, grantable, projects }: { open: boolean; onOpenChange: (o: boolean) => void; buId: string; grantable: Role[]; projects: Project[] }) {
  const router = useRouter();
  const [people, setPeople] = useState<DirectoryPerson[]>([]);
  const [role, setRole] = useState<Role>(grantable.includes('MAINTAINER') ? 'MAINTAINER' : grantable[0]);
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const valid = people.length > 0 && (role !== 'READER' || projectIds.length > 0);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add people</DialogTitle>
          <DialogDescription>Adding someone who is already a member changes their role.</DialogDescription>
        </DialogHeader>
        <PeoplePicker selected={people} onChange={setPeople} />
        <RoleSelect id="add-role" value={role} onChange={setRole} grantable={grantable} />
        {role === 'READER' ? <ProjectChecklist projects={projects} value={projectIds} onChange={setProjectIds} /> : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!valid || saving}
            onClick={async () => {
              setSaving(true);
              let added = 0;
              for (const p of people) {
                try {
                  await api(`/api/bus/${buId}/members`, { body: { entraOid: p.oid, role, projectIds: role === 'READER' ? projectIds : undefined } });
                  added++;
                } catch (e) {
                  toast.error(`${p.name}: ${e instanceof Error ? e.message : String(e)}`);
                }
              }
              setSaving(false);
              if (added) {
                toast.success(`Added ${added} ${added === 1 ? 'person' : 'people'}`);
                setPeople([]);
                setProjectIds([]);
                onOpenChange(false);
                router.refresh();
              }
            }}
          >
            {saving ? 'Adding…' : 'Add'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditDialog({ member, onClose, buId, grantable, projects }: { member: Member; onClose: () => void; buId: string; grantable: Role[]; projects: Project[] }) {
  const router = useRouter();
  const [role, setRole] = useState<Role>(member.role as Role);
  const [projectIds, setProjectIds] = useState<string[]>(member.projectIds);
  const [saving, setSaving] = useState(false);
  const valid = role !== 'READER' || projectIds.length > 0;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit {member.name}</DialogTitle>
          <DialogDescription>Changing away from Report Reader removes their project assignments.</DialogDescription>
        </DialogHeader>
        <RoleSelect id="edit-role" value={role} onChange={setRole} grantable={grantable.includes(member.role as Role) ? grantable : [member.role as Role, ...grantable]} />
        {role === 'READER' ? <ProjectChecklist projects={projects} value={projectIds} onChange={setProjectIds} /> : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!valid || saving}
            onClick={async () => {
              setSaving(true);
              try {
                const body = role !== member.role ? { role, projectIds: role === 'READER' ? projectIds : undefined } : { projectIds };
                await api(`/api/bus/${buId}/members/${member.id}`, { method: 'PATCH', body });
                toast.success('Saved');
                onClose();
                router.refresh();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : String(e));
              } finally {
                setSaving(false);
              }
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RemoveDialog({ member, onClose, buId }: { member: Member; onClose: () => void; buId: string }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove {member.name}?</DialogTitle>
          <DialogDescription>They lose access to this business unit. Their comments and history stay.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              try {
                await api(`/api/bus/${buId}/members/${member.id}`, { method: 'DELETE' });
                toast.success(`Removed ${member.name}`);
                onClose();
                router.refresh();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : String(e));
                setSaving(false);
              }
            }}
          >
            Remove
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
