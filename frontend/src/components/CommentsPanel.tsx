import { useCallback, useEffect, useReducer, useState, type FormEvent } from 'react';
import { api, type CommentThread, type VersionMeta } from '../api';
import { createAnchor, resolveAnchor } from '../collab/anchors';
import type { MockCollabProvider } from '../collab/mockProvider';
import type { ServerCollabProvider } from '../collab/serverProvider';
import type { AnchoredThread } from './Editor';
import { errMsg, presenceColor, relTime } from '../util';
import { Button } from './ui/button';
import { cn } from './ui/cn';
import { Empty, ErrorText } from './ui/feedback';

const MAX_BODY = 1000;
const MAX_QUOTE = 500;

export interface Viewing {
  meta: VersionMeta;
  content: string | null;
}

interface Props {
  documentId: string;
  userId: string;
  provider: MockCollabProvider | ServerCollabProvider;
  /** A selection the editor's pencil asked to comment on; becomes the draft, then `onDraftStarted`. */
  draftRange: { from: number; to: number } | null;
  onDraftStarted: () => void;
  /** The saved version being viewed, or null for the live document. */
  viewing: Viewing | null;
  /** Open threads' anchors, for the editor highlights. */
  onAnchorsChange: (threads: AnchoredThread[]) => void;
  /** A commented line was clicked in the editor: scroll to this thread and point it out. */
  focusThread: { id: string; nonce: number } | null;
  /** The selected thread (pointed out here, blue bar in the editor). */
  activeThreadId: string | null;
  /** A thread was clicked: the page scrolls the editor to its code. */
  onThreadSelect: (thread: CommentThread) => void;
}

const textareaClass =
  'min-h-16 w-full resize-y rounded-md border border-input bg-card px-2.5 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring';

/**
 * Comment threads. On the live document they are writable; while a saved version is viewed
 * they are the threads and replies that existed then, read-only.
 */
export function CommentsPanel(props: Props) {
  const { documentId, provider, viewing, onAnchorsChange } = props;
  const [threads, setThreads] = useState<CommentThread[] | null>(null);
  const [error, setError] = useState('');
  const [drafting, setDrafting] = useState<{ anchor: string; quotedText: string } | null>(null);
  const { draftRange, onDraftStarted } = props;
  useEffect(() => {
    if (!draftRange) return;
    const { from, to } = draftRange;
    setDrafting({ anchor: createAnchor(provider.ytext, from, to), quotedText: provider.getText().slice(from, to).slice(0, MAX_QUOTE) });
    onDraftStarted();
  }, [draftRange, onDraftStarted, provider]);
  const [showResolved, setShowResolved] = useState(false);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const versionId = viewing?.meta.versionId;

  const refresh = useCallback(() => {
    api.listComments(documentId, versionId).then(setThreads, (e) => setError(errMsg(e)));
  }, [documentId, versionId]);

  useEffect(() => {
    setThreads(null);
    refresh();
    return provider.onCommentsChanged(refresh);
  }, [provider, refresh]);

  // Detached state and ordering follow the live text.
  useEffect(() => {
    provider.doc.on('update', rerender);
    return () => provider.doc.off('update', rerender);
  }, [provider]);

  const open = (threads ?? []).filter((t) => !t.resolvedAt);
  const resolved = (threads ?? []).filter((t) => t.resolvedAt);
  const live = !viewing;
  const anchorKey = live ? JSON.stringify(open.map((t) => ({ id: t.threadId, anchor: t.anchor, quotedText: t.quotedText }))) : '[]';
  useEffect(() => onAnchorsChange(JSON.parse(anchorKey) as AnchoredThread[]), [anchorKey, onAnchorsChange]);


  const { focusThread, activeThreadId: activeId } = props;
  useEffect(() => {
    if (!focusThread || !threads) return;
    document.querySelector(`[data-thread-id="${CSS.escape(focusThread.id)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [focusThread, threads]);

  /** Runs a write, swaps in the returned thread and tells the other clients. */
  async function write(action: Promise<CommentThread>) {
    setError('');
    try {
      const updated = await action;
      setThreads((prev) => {
        const rest = (prev ?? []).filter((t) => t.threadId !== updated.threadId);
        return [...rest, updated];
      });
      provider.notifyCommentsChanged();
      return true;
    } catch (e) {
      setError(errMsg(e));
      return false;
    }
  }

  const position = (t: CommentThread) => resolveAnchor(provider.doc, t.anchor)?.from ?? Infinity;
  const sorted = live ? [...open].sort((a, b) => position(a) - position(b)) : [...(threads ?? [])];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      {viewing && (
        <p className="m-0 rounded-md bg-muted px-2.5 py-2 text-[13px]">
          Showing comments as of <strong>{viewing.meta.label}</strong> (read-only).
        </p>
      )}
      <div className="-mx-3 flex min-h-0 flex-1 flex-col gap-2.5 overflow-auto px-3">
        {error && <ErrorText>{error}</ErrorText>}
        {drafting && live && (
          <Composer
            label="New comment"
            submit="Comment"
            quote={drafting.quotedText}
            onCancel={() => setDrafting(null)}
            onSubmit={async (body) => {
              if (await write(api.createComment(documentId, { ...drafting, body }))) setDrafting(null);
            }}
          />
        )}

        {threads === null ? (
          <p className="text-muted-foreground">Loading comments…</p>
        ) : sorted.length === 0 && !drafting ? (
          <Empty small>{live ? 'No comments yet. Select code and click the pencil.' : 'No comments at this version.'}</Empty>
        ) : (
          sorted.map((t) => (
            <ThreadCard
              key={t.threadId}
              thread={t}
              {...props}
              live={live}
              detached={live && position(t) === Infinity}
              active={activeId === t.threadId}
              onSelect={() => props.onThreadSelect(t)}
              write={write}
            />
          ))
        )}

        {live && resolved.length > 0 && (
          <>
            <Button variant="ghost" size="sm" className="self-start" onClick={() => setShowResolved((v) => !v)}>
              {showResolved ? 'Hide resolved' : `Show resolved (${resolved.length})`}
            </Button>
            {showResolved &&
              resolved.map((t) => <ThreadCard key={t.threadId} thread={t} {...props} live detached={false} active={false} onSelect={() => {}} write={write} />)}
          </>
        )}
      </div>

    </div>
  );
}

function ThreadCard({
  thread: t,
  documentId,
  userId,
  viewing,
  live,
  detached,
  active,
  onSelect,
  write,
}: Props & {
  thread: CommentThread;
  live: boolean;
  detached: boolean;
  active: boolean;
  onSelect: () => void;
  write: (a: Promise<CommentThread>) => Promise<boolean>;
}) {
  const resolved = Boolean(t.resolvedAt);
  const writable = live && !resolved;
  const editedLabel = (editedAt: string | null) =>
    editedAt && (viewing && editedAt > viewing.meta.createdAt ? '(edited later)' : '(edited)');
  const daysLeft = t.expiresAt ? Math.max(0, Math.ceil((t.expiresAt * 1000 - Date.now()) / 86_400_000)) : null;

  return (
    <article
      data-thread-id={t.threadId}
      aria-current={active || undefined}
      // Clicking the card (not its buttons or text boxes) scrolls the editor to the commented code;
      // detached threads have no code left, so they are not clickable.
      onClick={(e) => {
        if (!detached && !(e.target as HTMLElement).closest('button, textarea, input, a')) onSelect();
      }}
      className={cn(
        'comment-thread flex flex-col gap-2 rounded-lg border p-2.5 transition-shadow',
        !detached && 'cursor-pointer',
        resolved && 'resolved bg-muted/60',
        active && 'border-primary ring-2 ring-primary/30',
      )}
    >
      {detached && (
        // Detached: the code is gone, so the saved quote is the only hint of what this was about.
        <p className="m-0 flex flex-wrap items-center gap-1.5 text-xs font-medium text-warn">
          Original text deleted:
          <code className="comment-quote line-clamp-2 rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">{t.quotedText}</code>
        </p>
      )}

      <Message
        authorId={t.authorId}
        authorName={t.authorName}
        createdAt={t.createdAt}
        body={t.body}
        edited={editedLabel(t.editedAt)}
        canEdit={writable && t.authorId === userId}
        onSave={(body) => write(api.editComment(documentId, t.threadId, body))}
      />
      {t.replies.map((r) => (
        <div key={r.replyId} className="border-l-2 pl-2.5">
          <Message
            authorId={r.authorId}
            authorName={r.authorName}
            createdAt={r.createdAt}
            body={r.body}
            edited={editedLabel(r.editedAt)}
            canEdit={writable && r.authorId === userId}
            onSave={(body) => write(api.editReply(documentId, t.threadId, r.replyId, body))}
          />
        </div>
      ))}

      {resolved && (
        <p className="m-0 text-xs text-muted-foreground">
          Resolved by {t.resolvedByName}
          {daysLeft !== null && ` · Deletes in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`}
        </p>
      )}
      {writable && <ReplyBox onReply={(body) => write(api.replyToComment(documentId, t.threadId, body))} onResolve={() => write(api.resolveComment(documentId, t.threadId))} />}
      {live && resolved && (
        <Button variant="outline" size="sm" className="self-start" onClick={() => write(api.reopenComment(documentId, t.threadId))}>
          Reopen
        </Button>
      )}
    </article>
  );
}

function Message(props: { authorId: string; authorName: string; createdAt: string; body: string; edited: string | null; canEdit: boolean; onSave: (body: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <Composer
        label="Edit comment text"
        submit="Save"
        initial={props.body}
        onCancel={() => setEditing(false)}
        onSubmit={async (body) => {
          if (await props.onSave(body)) setEditing(false);
        }}
      />
    );
  }
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span
          data-avatar
          aria-hidden="true"
          className="grid size-5 flex-none place-items-center rounded-full text-[10px] font-semibold text-white"
          style={{ background: presenceColor(props.authorId) }}
        >
          {props.authorName[0]?.toUpperCase()}
        </span>
        <span className="font-semibold text-foreground">{props.authorName}</span>
        {relTime(props.createdAt)}
        {props.edited && <span>{props.edited}</span>}
        {props.canEdit && (
          <button type="button" className="ml-auto cursor-pointer text-primary hover:underline" aria-label="Edit your comment" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
      </div>
      <p className="m-0 whitespace-pre-wrap break-words text-sm">{props.body}</p>
    </div>
  );
}

function ReplyBox({ onReply, onResolve }: { onReply: (body: string) => Promise<boolean>; onResolve: () => void }) {
  const [body, setBody] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (await onReply(body)) setBody('');
  }
  return (
    <form className="flex flex-col gap-1.5" onSubmit={submit}>
      <textarea aria-label="Reply" placeholder="Reply…" maxLength={MAX_BODY} className={cn(textareaClass, 'min-h-9')} value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="flex gap-2">
        <Button size="sm" disabled={!body.trim()}>
          Reply
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onResolve}>
          Resolve
        </Button>
      </div>
    </form>
  );
}

function Composer(props: { label: string; submit: string; quote?: string; initial?: string; onCancel: () => void; onSubmit: (body: string) => Promise<void> }) {
  const [body, setBody] = useState(props.initial ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        await props.onSubmit(body);
        setBusy(false);
      }}
    >
      {props.quote !== undefined && <code className="line-clamp-2 rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{props.quote}</code>}
      <textarea autoFocus aria-label={props.label} maxLength={MAX_BODY} className={textareaClass} value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={busy || !body.trim()}>
          {props.submit}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={props.onCancel}>
          Cancel
        </Button>
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">
          {body.length}/{MAX_BODY}
        </span>
      </div>
    </form>
  );
}
