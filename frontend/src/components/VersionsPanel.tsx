import { useEffect, useState } from 'react';
import type * as Y from 'yjs';
import { api, type VersionMeta } from '../api';
import { replacedSpan, resolveAnchor } from '../collab/anchors';
import type { AnchoredThread } from './Editor';
import { errMsg, formatTimestamp, relTime } from '../util';
import type { Viewing } from './CommentsPanel';
import { Modal } from './Modal';
import { Button } from './ui/button';
import { ErrorText } from './ui/feedback';
import { cn } from './ui/cn';
import { IconDownload } from './ui/icons';
import { Input } from './ui/input';

interface Props {
  documentId: string;
  /** Download name for the current text, e.g. hello.py; versions get hello-<label>.py (same extension). */
  fileName: string;
  currentText: () => string;
  canEdit: boolean;
  viewing: Viewing | null;
  onViewingChange: (viewing: Viewing | null) => void;
  saveVersion: (label: string) => Promise<VersionMeta>;
  restore: (versionId: string, content: string) => Promise<void>;
}

/** Lists saved versions; picking one shows it read-only (see VersionBanner). Everyone with access sees this. */
export function VersionsPanel({ documentId, fileName, currentText, viewing, onViewingChange }: Props) {
  const [versions, setVersions] = useState<VersionMeta[]>([]);
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState<{ name: string; text: string } | null>(null);

  // Load on open, and again on returning to Current (a restore adds a "Before restore" version).
  const live = viewing === null;
  useEffect(() => {
    api.listVersions(documentId).then(setVersions, (e) => setError(errMsg(e)));
  }, [documentId, live]);

  async function askDownload(v: { versionId: string; label: string }) {
    setError('');
    try {
      if (!v.versionId) return setDownloading({ name: fileName, text: currentText() });
      const slug = v.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'version';
      const dot = fileName.lastIndexOf('.');
      setDownloading({ name: `${fileName.slice(0, dot)}-${slug}${fileName.slice(dot)}`, text: await api.getVersionContent(documentId, v.versionId) });
    } catch (e) {
      setError(errMsg(e));
    }
  }

  function download() {
    const url = URL.createObjectURL(new Blob([downloading!.text], { type: 'text/x-python' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = downloading!.name;
    a.click();
    URL.revokeObjectURL(url);
    setDownloading(null);
  }

  async function view(id: string) {
    setError('');
    const meta = versions.find((v) => v.versionId === id);
    if (!meta) return onViewingChange(null);
    onViewingChange({ meta, content: null });
    try {
      onViewingChange({ meta, content: await api.getVersionContent(documentId, id) });
    } catch (e) {
      setError(errMsg(e));
      onViewingChange(null);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto">
      <ul aria-label="Saved versions" className="m-0 flex list-none flex-col gap-1.5 p-0">
        {[{ versionId: '', label: 'Current', createdByName: 'Live document', createdAt: '' }, ...versions].map((v) => {
          const selected = (viewing?.meta.versionId ?? '') === v.versionId;
          return (
            <li key={v.versionId || 'current'} className="flex items-stretch gap-1.5">
              <button
                type="button"
                aria-current={selected}
                onClick={() => !selected && view(v.versionId)}
                className={cn(
                  'flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 rounded-md border px-2.5 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  selected ? 'border-primary bg-muted' : 'bg-card hover:bg-muted',
                )}
              >
                <span className="font-semibold">{v.label}</span>
                <span className="text-xs text-muted-foreground">
                  {v.createdAt ? `${formatTimestamp(v.createdAt)} · ${v.createdByName}` : v.createdByName}
                </span>
              </button>
              <Button variant="ghost" size="icon-sm" className="self-center" aria-label={`Download ${v.label}`} title={`Download ${v.label}`} onClick={() => askDownload(v)}>
                <IconDownload />
              </Button>
            </li>
          );
        })}
      </ul>
      {error && <ErrorText>{error}</ErrorText>}

      {downloading && (
        <Modal title="Download file" onClose={() => setDownloading(null)}>
          <p>
            Download <strong>{downloading.name}</strong> ({downloading.text.split('\n').length} lines) to your computer?
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDownloading(null)}>Cancel</Button>
            <Button autoFocus onClick={download}><IconDownload /> Download</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** Bar above the code and side panel while a saved version is shown: read-only notice, Back to current, Restore. */
export function VersionBanner({
  documentId,
  canEdit,
  viewing,
  onViewingChange,
  restore,
  currentText,
  doc,
  commentThreads,
  notifyCommentsChanged,
}: Pick<Props, 'documentId' | 'canEdit' | 'onViewingChange' | 'restore' | 'currentText'> & {
  viewing: Viewing;
  /** Live Yjs document and open comment threads: to warn about, then resolve, comments a restore detaches. */
  doc: Y.Doc;
  commentThreads: AnchoredThread[];
  notifyCommentsChanged: () => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<AnchoredThread[] | null>(null);

  /** Open threads whose whole range lies in the span the restore replaces: they would detach. */
  const wouldDetach = () => {
    const span = replacedSpan(currentText(), viewing.content ?? '');
    return commentThreads.filter((t) => {
      const r = resolveAnchor(doc, t.anchor);
      return r !== null && r.from >= span.from && r.to <= span.to;
    });
  };

  async function doRestore() {
    setConfirming(null);
    setError('');
    setBusy(true);
    try {
      await restore(viewing.meta.versionId, viewing.content!);
      // The server's reply can arrive before the restored text itself; wait (briefly) for the copy here.
      for (let waited = 0; currentText() !== viewing.content && waited < 3000; waited += 50) {
        await new Promise((r) => setTimeout(r, 50));
      }
      // Resolve what actually detached (checked after the restore, not predicted).
      const detached = commentThreads.filter((t) => resolveAnchor(doc, t.anchor) === null);
      await Promise.all(detached.map((t) => api.resolveComment(documentId, t.id)));
      if (detached.length) notifyCommentsChanged();
      onViewingChange(null);
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  }

  return (
    <section aria-label="Viewing a saved version" className="flex flex-wrap items-center gap-2.5 rounded-xl border border-primary bg-card px-3 py-2 text-sm">
      <span>
        Viewing <strong>{viewing.meta.label}</strong>, saved {relTime(viewing.meta.createdAt)} by {viewing.meta.createdByName}. This version is read-only.
      </span>
      {error && <ErrorText>{error}</ErrorText>}
      <div className="ml-auto flex gap-2">
        <Button variant="outline" size="sm" onClick={() => onViewingChange(null)}>
          Back to current
        </Button>
        {canEdit && (
          <Button
            size="sm"
            disabled={busy || viewing.content === null}
            onClick={() => {
              const affected = wouldDetach();
              if (affected.length) setConfirming(affected);
              else void doRestore();
            }}
          >
            Restore this version
          </Button>
        )}
      </div>
      {confirming && (
        <Modal title="Restore this version?" onClose={() => setConfirming(null)}>
          <p className="m-0">
            Restoring replaces the code {confirming.length === 1 ? 'this comment is' : 'these comments are'} on, so{' '}
            <strong>
              {confirming.length} comment{confirming.length === 1 ? '' : 's'}
            </strong>{' '}
            will lose {confirming.length === 1 ? 'its' : 'their'} place and be resolved automatically (they can be reopened for 30 days):
          </p>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {confirming.map((t) => (
              <li key={t.id}>
                <code className="line-clamp-2 rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{t.quotedText}</code>
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirming(null)}>
              Cancel
            </Button>
            <Button autoFocus onClick={() => void doRestore()}>
              Restore
            </Button>
          </div>
        </Modal>
      )}
    </section>
  );
}

/** Header button for the Versions panel; adds the saved version to the list by remounting it. */
export function SaveVersionButton({ saveVersion, onSaved }: { saveVersion: Props['saveVersion']; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" className="h-7 bg-card" onClick={() => setOpen(true)}>
        Save version
      </Button>
      {open && (
        <SaveVersionDialog
          onClose={() => setOpen(false)}
          onSave={async (label) => {
            await saveVersion(label);
            setOpen(false);
            onSaved();
          }}
        />
      )}
    </>
  );
}

function SaveVersionDialog({ onClose, onSave }: { onClose: () => void; onSave: (label: string) => Promise<void> }) {
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal title="Save version" onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            await onSave(label);
          } catch (err) {
            setError(errMsg(err));
            setBusy(false);
          }
        }}
      >
        <Input autoFocus aria-label="Version label" placeholder="Version label" value={label} onChange={(e) => setLabel(e.target.value)} />
        {error && <ErrorText>{error}</ErrorText>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy}>{busy ? 'Saving…' : 'Save version'}</Button>
        </div>
      </form>
    </Modal>
  );
}
