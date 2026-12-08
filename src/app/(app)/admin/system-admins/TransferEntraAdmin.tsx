'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { PeoplePicker, type DirectoryPerson } from '@/components/PeoplePicker';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { api } from '@/lib/client-api';

export function TransferEntraAdmin() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [person, setPerson] = useState<DirectoryPerson[]>([]);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Transfer
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Transfer the Entra System Admin slot</DialogTitle>
            <DialogDescription>The current holder loses System Admin rights immediately. This is recorded as a high-severity audit event.</DialogDescription>
          </DialogHeader>
          <PeoplePicker id="new-sysadmin" selected={person} onChange={setPerson} multiple={false} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy || person.length !== 1}
              onClick={async () => {
                setBusy(true);
                try {
                  await api('/api/admin/system-admins/transfer', { body: { entraOid: person[0].oid } });
                  toast.success(`${person[0].name} is now the Entra System Admin`);
                  setOpen(false);
                  router.refresh();
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Transfer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
