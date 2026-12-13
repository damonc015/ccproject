import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type DocumentSummary, type Language, type Role } from '../api';
import { cn } from '../components/ui/cn';
import { LANGUAGES } from '../languages';
import { Modal } from '../components/Modal';
import { LocalNotice } from '../components/LocalNotice';
import { AccountMenu } from '../components/HeaderMenus';
import { Button } from '../components/ui/button';
import { Empty, ErrorText } from '../components/ui/feedback';
import { IconTrash } from '../components/ui/icons';
import { Input, Label } from '../components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs';
import { Select } from '../components/ui/select';
import { errMsg, formatTimestamp, relTime, useTheme } from '../util';

type Filter = 'all' | 'mine' | 'shared';

const ROLE_TEXT: Record<Role, string> = { owner: 'text-primary', editor: 'text-ok', commenter: 'text-muted-foreground', viewer: 'text-muted-foreground' };
type Sort = 'updated' | 'title';

export function Gallery() {
  const navigate = useNavigate();
  const [dark, setDark] = useTheme();
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<Sort>('updated');
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [language, setLanguage] = useState<Language>('python');
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<DocumentSummary | null>(null);

  const refresh = () =>
    api
      .listDocuments()
      .then(setDocs)
      .catch((e) => setError(errMsg(e)));

  useEffect(() => {
    void refresh();
  }, []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (docs ?? [])
      .filter((d) => (filter === 'all' ? true : filter === 'mine' ? d.role === 'owner' : d.role !== 'owner'))
      .filter((d) => !q || d.title.toLowerCase().includes(q) || d.ownerName.toLowerCase().includes(q))
      .sort((a, b) => (sort === 'title' ? a.title.localeCompare(b.title) : b.updatedAt.localeCompare(a.updatedAt)));
  }, [docs, query, filter, sort]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const doc = await api.createDocument(title, language);
      navigate(`/doc/${doc.documentId}`);
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  }

  async function remove(doc: DocumentSummary) {
    await api.deleteDocument(doc.documentId);
    setDeleting(null);
    await refresh();
  }

  return (
    <div className="flex min-h-full flex-col">
      <header className="flex flex-wrap items-center gap-2.5 border-b bg-card px-4 py-2">
        <div className="flex items-center gap-2 text-[15px] font-bold">
          <span className="rounded-md bg-primary px-1.5 py-0.5 font-mono text-xs text-primary-foreground">{'{ }'}</span> CollabCode
        </div>
        <div className="flex-1" />
        <AccountMenu dark={dark} onDarkChange={setDark} />
      </header>
      <LocalNotice />

      <main className="mx-auto flex w-full max-w-[1040px] flex-col gap-4 px-4 py-7">
        <div className="flex items-center justify-between">
          <h1 className="text-[22px] font-semibold">Documents</h1>
          <Button onClick={() => setCreating(true)}>+ New document</Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
            <TabsList>
              <TabsTrigger value="all">All</TabsTrigger>
              <TabsTrigger value="mine">Owned by me</TabsTrigger>
              <TabsTrigger value="shared">Shared with me</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="flex-1" />
          <Input className="w-60 max-w-full" placeholder="Search by title or owner" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search documents" />
          <Select<Sort>
            label="Sort documents"
            value={sort}
            onValueChange={setSort}
            options={[{ value: 'updated', label: 'Last modified' }, { value: 'title', label: 'Title' }]}
            className="min-w-[150px]"
          />
        </div>

        {error && <ErrorText>{error}</ErrorText>}

        {docs === null ? (
          <p className="text-muted-foreground">Loading documents…</p>
        ) : shown.length === 0 ? (
          <Empty>{docs.length === 0 ? 'No documents yet. Create one to get started.' : 'No documents match these filters.'}</Empty>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3.5">
            {shown.map((d) => (
              <Link
                key={d.documentId}
                to={`/doc/${d.documentId}`}
                className="group relative flex flex-col gap-1.5 rounded-lg border bg-card p-3.5 transition hover:border-primary hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div data-card-row className="flex items-center justify-between gap-2">
                  <div data-card-line className="min-w-0 break-words font-semibold">{d.title}</div>
                  {d.role === 'owner' ? (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="shrink-0 text-muted-foreground hover:text-destructive"
                      title="Delete document"
                      aria-label={`Delete ${d.title}`}
                      onClick={(e) => {
                        e.preventDefault();
                        setDeleting(d);
                      }}
                    >
                      <IconTrash />
                    </Button>
                  ) : (
                    // Same size as the trash button, so every card's rows line up.
                    <span className="size-8 shrink-0" aria-hidden="true" />
                  )}
                </div>
                <div data-card-line className="text-xs font-semibold text-warn">{LANGUAGES[d.language].label}</div>
                <div data-card-line className={cn('text-xs font-semibold capitalize', ROLE_TEXT[d.role])}>{d.role}</div>
                <div data-card-line className="text-[12.5px] text-muted-foreground">
                  {d.lastEditedByName ? `Last edited by ${d.lastEditedByName}` : `Created by ${d.ownerName}`}
                </div>
                <div data-card-line className="text-xs text-muted-foreground" title={relTime(d.updatedAt)}>
                  {formatTimestamp(d.updatedAt)}
                </div>
              </Link>
            ))}
          </div>
        )}
      </main>

      {creating && (
        <Modal title="New document" onClose={() => setCreating(false)}>
          <form onSubmit={create} className="flex flex-col gap-3.5">
            <Label>
              Title
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={`untitled.${LANGUAGES[language].ext}`} autoFocus />
            </Label>
            <div className="flex flex-col gap-1.5 text-sm font-medium">
              Language
              <Select<Language>
                label="Language"
                value={language}
                onValueChange={setLanguage}
                options={(Object.keys(LANGUAGES) as Language[]).map((id) => ({ value: id, label: LANGUAGES[id].label }))}
                className="w-full font-normal"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setCreating(false)}>
                Cancel
              </Button>
              <Button disabled={busy}>{busy ? 'Creating…' : 'Create'}</Button>
            </div>
          </form>
        </Modal>
      )}

      {deleting && <DeleteDialog doc={deleting} onClose={() => setDeleting(null)} onDelete={() => remove(deleting)} />}
    </div>
  );
}

/** Deleting is permanent, so the owner types the document name to confirm. */
function DeleteDialog({ doc, onClose, onDelete }: { doc: DocumentSummary; onClose: () => void; onDelete: () => Promise<void> }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal title="Delete document" onClose={onClose}>
      <form
        className="flex flex-col gap-3.5"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            await onDelete();
          } catch (err) {
            setError(errMsg(err));
            setBusy(false);
          }
        }}
      >
        <p className="m-0">
          This permanently deletes <strong>{doc.title}</strong> for everyone: its code, versions, run results, comments and sharing.
          It cannot be undone.
        </p>
        <Label>
          Type the document name to confirm
          <Input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={doc.title} autoComplete="off" />
        </Label>
        {error && <ErrorText>{error}</ErrorText>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={busy || typed !== doc.title}>
            {busy ? 'Deleting…' : 'Delete permanently'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
