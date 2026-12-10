'use client';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/client-api';

export interface CommentItem {
  id: string;
  defectId: string | null;
  author: string;
  body: string | null;
  deleted: boolean;
  createdAt: string;
  editedAt: string | null;
  canEdit: boolean;
}

/** Loads every comment of a check result (the check thread and the defect threads). */
export function useComments(checkResultId: string) {
  const [comments, setComments] = useState<CommentItem[] | null>(null);
  const reload = useCallback(async () => {
    try {
      setComments((await api<{ comments: CommentItem[] }>(`/api/check-results/${checkResultId}/comments`)).comments);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }, [checkResultId]);
  useEffect(() => {
    let live = true;
    api<{ comments: CommentItem[] }>(`/api/check-results/${checkResultId}/comments`)
      .then((r) => live && setComments(r.comments))
      .catch(() => live && setComments([]));
    return () => {
      live = false;
    };
  }, [checkResultId]);
  return { comments, reload };
}

/**
 * One thread (P2 §5.2): plain text (shown as text, never as HTML), max 4,000 characters; authors
 * can edit or delete their own comments for 15 minutes.
 */
export function CommentThread({
  checkResultId,
  defectId,
  comments,
  canComment,
  onChange,
  title,
}: {
  checkResultId: string;
  defectId: string | null;
  comments: CommentItem[];
  canComment: boolean;
  onChange: () => void;
  title: string;
}) {
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const thread = comments.filter((c) => c.defectId === defectId);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      onChange();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label={title} className="space-y-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {thread.length === 0 ? <p className="text-xs text-muted-foreground">No comments yet.</p> : null}
      <ul className="space-y-2">
        {thread.map((c) => (
          <li key={c.id} className="rounded-md border p-2 text-sm">
            <p className="text-xs text-muted-foreground">
              {c.author} · {new Date(c.createdAt).toLocaleString()}
              {c.editedAt ? ' · edited' : ''}
            </p>
            {c.deleted ? (
              <p className="text-xs italic text-muted-foreground">Comment deleted</p>
            ) : editing?.id === c.id ? (
              <div className="mt-1 space-y-1">
                <Textarea value={editing.text} onChange={(e) => setEditing({ id: c.id, text: e.target.value })} maxLength={4000} />
                <div className="flex gap-2">
                  <Button size="sm" disabled={busy || !editing.text.trim()} onClick={() => run(async () => { await api(`/api/comments/${c.id}`, { method: 'PATCH', body: { body: editing.text } }); setEditing(null); })}>
                    Save
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <p className="mt-1 whitespace-pre-wrap break-words">{c.body}</p>
            )}
            {c.canEdit && editing?.id !== c.id ? (
              <div className="mt-1 flex gap-2">
                <button type="button" className="text-xs underline" onClick={() => setEditing({ id: c.id, text: c.body ?? '' })}>
                  Edit
                </button>
                <button type="button" className="text-xs underline" disabled={busy} onClick={() => run(() => api(`/api/comments/${c.id}`, { method: 'DELETE' }))}>
                  Delete
                </button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {canComment ? (
        <div className="space-y-1 print:hidden">
          <label className="sr-only" htmlFor={`comment-${defectId ?? checkResultId}`}>
            Add a comment
          </label>
          <Textarea id={`comment-${defectId ?? checkResultId}`} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} placeholder="Add a comment" />
          <Button
            size="sm"
            disabled={busy || !text.trim()}
            onClick={() => run(async () => { await api(`/api/check-results/${checkResultId}/comments`, { body: { body: text, defectId } }); setText(''); })}
          >
            Comment
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** The general thread of a check result (used where there is no defect table: PASS and ERROR checks). */
export function CheckComments({ checkResultId, checkName, canComment }: { checkResultId: string; checkName: string; canComment: boolean }) {
  const { comments, reload } = useComments(checkResultId);
  return (
    <div className="rounded-lg border p-3">
      {comments ? (
        <CommentThread checkResultId={checkResultId} defectId={null} comments={comments} canComment={canComment} onChange={reload} title={`Comments on check ${checkName}`} />
      ) : (
        <p className="text-xs text-muted-foreground">Loading comments…</p>
      )}
    </div>
  );
}
