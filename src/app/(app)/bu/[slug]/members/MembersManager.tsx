'use client';
import { Ban, CheckCircle2, Lock, MailQuestion, Pencil, UserMinus, UserPlus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { cn } from 'cn';
import { t } from '@/i18n/en';
import { useState } from 'react';
import { toast } from 'sonner';
import { NativeSelect } from '@/components/NativeSelect';
import { PeoplePicker, type DirectoryPerson } from '@/components/PeoplePicker';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { api } from '@/lib/client-api';
import { formatDateTime, formatRelative, ROLE_LABELS } from '@/lib/format';

const M = t.members;
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('');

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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{M.count(members.length)}</p>
        {canManage ? (
          <Button onClick={() => setAdding(true)}>
            <UserPlus aria-hidden />
            {M.add}
          </Button>
        ) : null}
      </div>
      <div className="relative overflow-x-auto rounded-md border bg-surface">
        <table className="w-full min-w-[56rem] text-sm">
          <thead className="bg-surface-sunken text-left text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-2.5 font-semibold">{M.col.name}</th>
              <th scope="col" className="px-4 py-2.5 font-semibold">{M.col.role}</th>
              <th scope="col" className="px-4 py-2.5 font-semibold">{M.col.status}</th>
              <th scope="col" className="px-4 py-2.5 font-semibold">{M.col.projects}</th>
              <th scope="col" className="px-4 py-2.5 font-semibold">{M.col.lastSignIn}</th>
              <th scope="col" className="px-4 py-2.5 font-semibold">{M.col.addedBy}</th>
              {canManage ? <th scope="col" className="px-4 py-2.5 text-right font-semibold">{M.col.actions}</th> : null}
            </tr>
          </thead>
          <tbody>
            {members.map((m) => {
              const locked = m.role === 'OWNER' || m.userId === selfId;
              const StatusIcon = m.status === 'ACTIVE' ? CheckCircle2 : m.status === 'INVITED' ? MailQuestion : Ban;
              return (
                <tr key={m.id} className="border-t align-top hover:bg-surface-sunken/50">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-tint text-xs font-semibold text-brand">
                        {initials(m.name)}
                      </span>
                      <div className="min-w-0">
                        <p className="font-medium">
                          {m.name}
                          {m.userId === selfId ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">({M.you})</span> : null}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {m.email}
                          {m.jobTitle ? ` · ${m.jobTitle}` : ''}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-1.5">
                      {ROLE_LABELS[m.role]}
                      {m.role === 'OWNER' ? (
                        <span role="img" aria-label={M.ownerLocked} title={M.ownerLocked} className="inline-flex text-muted-foreground">
                          <Lock className="size-3.5" aria-hidden />
                        </span>
                      ) : null}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span className={cn('inline-flex items-center gap-1.5', m.status === 'DISABLED' ? 'text-status-fail' : m.status === 'INVITED' ? 'text-muted-foreground' : 'text-status-pass')}>
                      <StatusIcon className="size-4" aria-hidden />
                      {STATUS_LABEL[m.status]}
                    </span>
                  </td>
                  <td className="max-w-56 px-4 py-3">{m.role === 'READER' ? m.projectIds.map((p) => projectName.get(p) ?? p).join(', ') || t.common.none : <span className="text-muted-foreground">{M.allProjects}</span>}</td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    {m.lastSignInAt ? <span title={formatDateTime(m.lastSignInAt, 'UTC')}>{formatRelative(m.lastSignInAt)}</span> : <span className="text-muted-foreground">{M.never}</span>}
                  </td>
                  <td className="px-4 py-3">{m.addedBy ?? t.common.none}</td>
                  {canManage ? (
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {locked ? (
                        <span className="text-xs text-muted-foreground">{m.userId === selfId ? M.cantEditSelf : systemAdmin ? M.useTransfer : M.ownerShort}</span>
                      ) : (
                        <span className="inline-flex gap-1">
                          <Button size="sm" variant="outline" onClick={() => setEditing(m)} aria-label={M.editOne(m.name)}>
                            <Pencil aria-hidden />
                            {M.edit}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setRemoving(m)} aria-label={M.removeOne(m.name)}>
                            <UserMinus aria-hidden />
                            {M.remove}
                          </Button>
                        </span>
                      )}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {canManage ? <AddDialog open={adding} onOpenChange={setAdding} buId={buId} grantable={grantable} projects={projects} /> : null}
      {editing ? <EditDialog member={editing} onClose={() => setEditing(null)} buId={buId} grantable={grantable} projects={projects} /> : null}
      {removing ? <RemoveDialog member={removing} onClose={() => setRemoving(null)} buId={buId} /> : null}
    </>
  );
}

function ProjectChecklist({ projects, value, onChange }: { projects: Project[]; value: string[]; onChange: (v: string[]) => void }) {
  if (!projects.length) return <p className="text-sm text-muted-foreground">This business unit has no projects yet.</p>;
  return (
    <fieldset className="relative max-h-48 space-y-1 overflow-auto rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">Projects this Report Reader can see</legend>
      {projects.map((p) => (
        <label key={p.id} className="flex items-center gap-2 text-sm">
          <Checkbox checked={value.includes(p.id)} onCheckedChange={(c) => onChange(c ? [...value, p.id] : value.filter((x) => x !== p.id))} />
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
