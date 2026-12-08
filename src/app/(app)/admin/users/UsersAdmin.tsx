'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/client-api';
import { ROLE_LABELS } from '@/lib/format';

interface User {
  id: string;
  name: string;
  email: string;
  authType: 'ENTRA' | 'LOCAL';
  status: 'INVITED' | 'ACTIVE' | 'DISABLED';
  isSystemAdmin: boolean;
  lastSignInAt: string | null;
  memberships: { role: keyof typeof ROLE_LABELS; buName: string; buSlug: string }[];
}

const STATUS = { INVITED: 'Invited', ACTIVE: 'Active', DISABLED: 'Disabled' } as const;

export function UsersAdmin({ users, selfId }: { users: User[]; selfId: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<User | null>(null);
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      setDeleting(null);
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Sign-in</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Business units</TableHead>
            <TableHead>Last sign-in</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {users.map((u) => {
            const protectedRow = u.isSystemAdmin || u.id === selfId;
            return (
              <TableRow key={u.id}>
                <TableCell>
                  <span className="font-medium">{u.name}</span>
                  {u.isSystemAdmin ? <Badge className="ml-2">System Admin</Badge> : null}
                  <p className="text-xs text-muted-foreground">{u.email}</p>
                </TableCell>
                <TableCell className="text-sm">{u.authType === 'LOCAL' ? 'Break-glass' : 'Microsoft Entra'}</TableCell>
                <TableCell>
                  <Badge variant={u.status === 'DISABLED' ? 'destructive' : u.status === 'INVITED' ? 'outline' : 'secondary'}>{STATUS[u.status]}</Badge>
                </TableCell>
                <TableCell className="max-w-72 text-sm">{u.memberships.map((m) => `${m.buName} (${ROLE_LABELS[m.role]})`).join(', ') || '—'}</TableCell>
                <TableCell className="text-sm">{u.lastSignInAt ? new Date(u.lastSignInAt).toLocaleString() : 'Never'}</TableCell>
                <TableCell className="space-x-1 text-right whitespace-nowrap">
                  {protectedRow ? (
                    <span className="text-xs text-muted-foreground">{u.isSystemAdmin ? 'See System admins' : 'You'}</span>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          act(
                            () => api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { status: u.status === 'DISABLED' ? 'ACTIVE' : 'DISABLED' } }),
                            u.status === 'DISABLED' ? `Reactivated ${u.name}` : `Deactivated ${u.name}`,
                          )
                        }
                      >
                        {u.status === 'DISABLED' ? 'Reactivate' : 'Deactivate'}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setDeleting(u)}>
                        Delete
                      </Button>
                    </>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {deleting ? (
        <Dialog open onOpenChange={(o) => !o && setDeleting(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete {deleting.name}?</DialogTitle>
              <DialogDescription>Removes the user and all their memberships. Audit events keep their name. They can be added again later.</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDeleting(null)}>
                Cancel
              </Button>
              <Button variant="destructive" disabled={busy} onClick={() => act(() => api(`/api/admin/users/${deleting.id}`, { method: 'DELETE' }), `Deleted ${deleting.name}`)}>
                Delete
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
