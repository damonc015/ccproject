import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import type * as Y from 'yjs';
import { locateQuote, resolveAnchor } from '../collab/anchors';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError, canEditCode, type CommentThread, type DocumentSummary, type RunStatus, type SimulatedRun, type VersionMeta } from '../api';
import { useAuth } from '../auth/AuthContext';
import { getCognitoIdToken } from '../auth/cognito';
import { MockCollabProvider, type PresenceUser } from '../collab/mockProvider';
import { ServerCollabProvider } from '../collab/serverProvider';
import type { Viewing } from '../components/CommentsPanel';
import { SidePanel, type SideTab } from '../components/SidePanel';
import { VersionBanner } from '../components/VersionsPanel';
import { Editor, type AnchoredThread } from '../components/Editor';
import { OutputDock } from '../components/RunPanel';
import { Modal } from '../components/Modal';
import { ShareDialog } from '../components/ShareDialog';
import { RequestAccess } from '../components/RequestAccess';
import { LocalNotice } from '../components/LocalNotice';
import { AccountMenu, FONT_PRESETS, nearestPreset } from '../components/HeaderMenus';
import { Badge, roleTone, type Tone } from '../components/ui/badge';
import { Button, buttonClass } from '../components/ui/button';
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSwitch,
} from '../components/ui/dropdown-menu';
import { ErrorText, outputClass } from '../components/ui/feedback';
import { cn } from '../components/ui/cn';
import { IconArrowLeft, IconPlay, IconShare } from '../components/ui/icons';
import { COLLAB_URL, USE_COLLAB_SERVER, USE_HTTP_API, USE_LOCAL_API, USE_MOCK_AUTH } from '../config';
import { errMsg, presenceColor, useTheme } from '../util';
import { fileNameFor, LANGUAGES } from '../languages';

const CONN: Record<string, { text: string; tone: Tone }> = {
  connecting: { text: 'Connecting…', tone: 'warn' },
  connected: { text: 'Connected', tone: 'ok' },
  disconnected: { text: 'Disconnected', tone: 'bad' },
};
const SAVE: Record<string, { text: string; tone: Tone }> = {
  saving: { text: 'Saving…', tone: 'warn' },
  saved: { text: 'Saved', tone: 'ok' },
  failed: { text: 'Save failed', tone: 'bad' },
  pending: { text: 'Unsaved changes', tone: 'warn' },
};
/** Old version text with each open thread's quote marked (see locateQuote). Overlapping matches are skipped. */
/** Old version text with every line an open thread's quote touches marked (see locateQuote). */
function highlightQuotes(text: string, threads: CommentThread[], doc: Y.Doc) {
  const ranges = threads
    .filter((t) => !t.resolvedAt)
    .map((t) => locateQuote(text, t.quotedText, resolveAnchor(doc, t.anchor)?.from ?? 0))
    .filter((r): r is { from: number; to: number } => r !== null);
  let offset = 0;
  return text.split('\n').map((line, i, all) => {
    const from = offset;
    offset += line.length + 1;
    const marked = ranges.some((r) => r.from <= from + line.length && Math.max(r.from, r.to - 1) >= from);
    const newline = i < all.length - 1 ? '\n' : '';
    return marked ? (
      <span key={i}>
        <span className="comment-line inline-block w-full">{line}</span>
        {newline}
      </span>
    ) : (
      line + newline
    );
  });
}

const SAVE_TEXT: Partial<Record<Tone, string>> = { ok: 'text-ok', warn: 'text-warn', bad: 'text-bad' };
const RUN_RESULTS: [SimulatedRun | 'normal', string][] = [
  ['normal', 'Normal'],
  ['NONZERO_EXIT', 'Error exit'],
  ['TIMEOUT', 'Timeout'],
  ['CODE_TOO_LARGE', 'Code too large'],
  ['DISPATCH_FAILED', 'Sandbox failed'],
];
const POLL_MS = 1000;

const FONT_KEY = 'ccdemo.fontSize';

export function EditorPage() {
  const { documentId = '' } = useParams();
  const { user } = useAuth();
  const [dark, setDark] = useTheme();
  const [doc, setDoc] = useState<DocumentSummary | null>(null);
  const [provider, setProvider] = useState<MockCollabProvider | ServerCollabProvider | null>(null);
  const [loadError, setLoadError] = useState('');
  const [outputOpen, setOutputOpen] = useState(true);
  const [sideTab, setSideTab] = useState<SideTab | null>(null);
  // The editor's comment pencil: open Comments and start a draft on that range.
  const [draftRange, setDraftRange] = useState<{ from: number; to: number } | null>(null);
  const onDraftStarted = useCallback(() => setDraftRange(null), []);
  const [previewThreads, setPreviewThreads] = useState<CommentThread[]>([]);
  const [commentThreads, setCommentThreads] = useState<AnchoredThread[]>([]);
  // Click a comment: scroll the editor to it. Click a commented line: open and point to its comment.
  const [reveal, setReveal] = useState<{ anchor: string; nonce: number } | null>(null);
  const [focusThread, setFocusThread] = useState<{ id: string; nonce: number } | null>(null);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [viewing, setViewing] = useState<Viewing | null>(null);
  // Bumped when the server reports a role change: reloads the session with a fresh copy, which also
  // drops any local edits the server had already refused.
  const [session, setSession] = useState(0);
  const reopen = useCallback(() => setSession((n) => n + 1), []);
  // D-46: the document could not be opened (missing or no access): offer to request access.
  const [noAccess, setNoAccess] = useState(false);
  // Owner only: pending access requests, counted on the Share button.
  const [requestCount, setRequestCount] = useState(0);
  const [roleNotice, setRoleNotice] = useState('');
  // Demo menu: the next run's simulated result (local run stub only).
  const [nextRun, setNextRun] = useState<SimulatedRun | null>(null);
  const onAnchorsChange = useCallback((t: AnchoredThread[]) => setCommentThreads(t), []);
  const [sharing, setSharing] = useState(false);
  const [fontSize, setFontSize] = useState(() => FONT_PRESETS[nearestPreset(Number(localStorage.getItem(FONT_KEY)) || 14)].px);
  const [run, setRun] = useState<RunStatus | null>(null);
  const [runError, setRunError] = useState('');
  const [runBusy, setRunBusy] = useState(false);
  const [runTotal, setRunTotal] = useState<number | null>(null);
  const runToken = useRef(0);
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  // Load the document record, then open the collaboration session: the real server when
  // VITE_COLLAB_URL is set (it loads the content itself), otherwise the in-browser mock.
  useEffect(() => {
    let cancelled = false;
    let created: MockCollabProvider | ServerCollabProvider | null = null;
    setDoc(null);
    setProvider(null);
    setLoadError('');
    setNoAccess(false);
    setRun(null);

    const collabTokenPromise = USE_COLLAB_SERVER
      ? (USE_MOCK_AUTH ? Promise.resolve(user?.userId ?? '') : getCognitoIdToken())
      : Promise.resolve('');

    Promise.all([api.getDocument(documentId), USE_COLLAB_SERVER ? '' : api.loadContent(documentId), collabTokenPromise])
      .then(([meta, content, collabToken]) => {
        if (cancelled) return;
        const color = presenceColor(user?.userId ?? '');
        const me: PresenceUser = { id: user?.userId, name: user?.name ?? 'You', color, colorLight: `${color}33` };
        const readOnly = !canEditCode(meta.role);
        if (USE_COLLAB_SERVER) {
          if (!user || !collabToken) throw new Error('Not signed in.');
          const token = USE_MOCK_AUTH ? collabToken : getCognitoIdToken;
          created = new ServerCollabProvider({ url: COLLAB_URL, documentId, token, user: me, readOnly });
        } else {
          const mock = new MockCollabProvider({
            user: me,
            initialContent: content,
            readOnly,
            persist: (text) => api.saveContent(documentId, text),
          });
          mock.connect();
          created = mock;
        }
        setDoc(meta);
        setProvider(created);
      })
      .catch((e) => {
        if (cancelled) return;
        if (USE_HTTP_API && e instanceof ApiError && e.status === 404) setNoAccess(true);
        else setLoadError(errMsg(e));
      });

    return () => {
      cancelled = true;
      runToken.current++;
      created?.destroy();
    };
  }, [documentId, user?.name, user?.userId, session]);

  useEffect(() => {
    if (!provider) return;
    const unsub = provider.subscribe(rerender);
    provider.awareness.on('change', rerender);
    rerender(); // catch events (first sync) that fired before we subscribed
    return () => {
      unsub();
      provider.awareness.off('change', rerender);
    };
  }, [provider]);

  useEffect(() => localStorage.setItem(FONT_KEY, String(fontSize)), [fontSize]);

  const canSeeComments = USE_HTTP_API && Boolean(doc) && doc?.role !== 'viewer';
  // Live highlights come from here, not the Comments panel, so they show whichever panel is open.
  // The panel also reports its own writes through onAnchorsChange.
  useEffect(() => {
    if (!provider || !canSeeComments) return;
    let cancelled = false;
    const refresh = () =>
      api.listComments(documentId).then(
        (threads) => !cancelled && setCommentThreads(threads.filter((t) => !t.resolvedAt).map((t) => ({ id: t.threadId, anchor: t.anchor, quotedText: t.quotedText }))),
        () => {},
      );
    void refresh();
    const unsubscribe = provider.onCommentsChanged(refresh);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [provider, documentId, canSeeComments]);

  // Threads that existed at the viewed version, for highlights in its read-only preview.
  const previewVersionId = viewing?.meta.versionId;
  useEffect(() => {
    setPreviewThreads([]);
    if (!previewVersionId || !canSeeComments) return;
    let cancelled = false;
    api.listComments(documentId, previewVersionId).then((t) => !cancelled && setPreviewThreads(t), () => {});
    return () => {
      cancelled = true;
    };
  }, [documentId, previewVersionId, canSeeComments]);

  useEffect(() => {
    if (!(provider instanceof ServerCollabProvider)) return;
    return provider.onRoleChanged((role) => {
      setRoleNotice(`Your access changed to ${role}.`);
      setViewing(null);
      setSession((n) => n + 1);
    });
  }, [provider]);

  useEffect(() => {
    if (!roleNotice) return;
    const timer = setTimeout(() => setRoleNotice(''), 8000);
    return () => clearTimeout(timer);
  }, [roleNotice]);


  useEffect(() => {
    if (!USE_HTTP_API || doc?.role !== 'owner') return;
    api.listAccessRequests(documentId).then((r) => setRequestCount(r.length), (e) => console.error('access requests:', e));
  }, [documentId, doc?.role, sharing]);

  if (noAccess) return <RequestAccess documentId={documentId} onGranted={reopen} />;
  const fatalError = loadError || (provider instanceof ServerCollabProvider ? provider.closedReason : '');
  if (fatalError) {
    return (
      <div className="grid min-h-full place-items-center p-4">
        <div className="flex w-full max-w-[380px] flex-col gap-3.5 rounded-xl border bg-card p-7">
          <ErrorText>{fatalError}</ErrorText>
          <Link className={buttonClass('outline', 'lg', 'w-full')} to="/">
            Back to documents
          </Link>
        </div>
      </div>
    );
  }
  if (!doc || !provider || (provider instanceof ServerCollabProvider && !provider.synced)) {
    return <div className="grid min-h-full place-items-center p-4 text-muted-foreground">Opening document…</div>;
  }

  const canEdit = canEditCode(doc.role);
  const showComments = USE_HTTP_API && doc.role !== 'viewer';
  // One avatar per account (several tabs fold into one), you first.
  const people = [...provider.awareness.getStates().entries()]
    .filter(([, s]) => s.user)
    .map(([id, s]) => ({ id, user: s.user as PresenceUser, self: id === provider.doc.clientID }))
    .sort((a, b) => Number(b.self) - Number(a.self))
    .filter((p, i, all) => all.findIndex((q) => (q.user.id ?? q.id) === (p.user.id ?? p.id)) === i);

  async function startRun() {
    const token = ++runToken.current;
    const clickedAt = performance.now();
    setRunTotal(null);
    setOutputOpen(true);
    setRunError('');
    setRunBusy(true);
    setRun({ jobId: '', status: 'queued', stdout: '', stderr: '', exitCode: null, error: '', startedAt: null, finishedAt: null });
    try {
      // The collab server runs its own copy of the shared text, writes the queued job and returns jobId.
      const { jobId } = provider instanceof ServerCollabProvider
        ? await provider.request<{ jobId: string }>('run', nextRun ? { simulate: nextRun } : {})
        : await api.startRun(documentId, provider!.getText(), nextRun ?? undefined);
      setNextRun(null); // a simulated result applies to one run
      for (;;) {
        const status = await api.getRun(documentId, jobId);
        if (token !== runToken.current) return;
        setRun(status);
        if (status.status === 'completed' || status.status === 'failed') {
          setRunTotal((performance.now() - clickedAt) / 1000);
          break;
        }
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
    } catch (e) {
      if (token !== runToken.current) return;
      setRunError(errMsg(e));
    }
    setRunBusy(false);
  }

  const demoTools = (
    <>
          <DropdownMenuItem onSelect={() => (provider.status === 'disconnected' ? provider.connect() : provider.disconnect())}>
            {provider.status === 'disconnected' ? 'Reconnect' : 'Go offline'}
          </DropdownMenuItem>
          {provider instanceof ServerCollabProvider && (
            <DropdownMenuSwitch
              checked={provider.slowNetwork}
              onCheckedChange={(on) => {
                provider.slowNetwork = on;
                rerender();
              }}
            >
              Slow network (2 s)
            </DropdownMenuSwitch>
          )}
          {/* Needs the server's demo tools (DEMO_TOOLS=true, never in AWS) or the in-browser mock. */}
          {(USE_LOCAL_API || provider instanceof MockCollabProvider) && <DropdownMenuItem
            disabled={!canEdit}
            onSelect={async () => {
              if (provider instanceof ServerCollabProvider) await provider.request('failNextSave').catch(() => {});
              else provider.failNextSave = true;
              rerender();
            }}
          >
            Fail the next save
          </DropdownMenuItem>}
          {provider instanceof MockCollabProvider && (
            <DropdownMenuItem onSelect={() => provider.simulatePeerEdit()}>Simulate collaborator edit</DropdownMenuItem>
          )}
          {USE_LOCAL_API && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="pb-0.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Next run result</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={nextRun ?? 'normal'} onValueChange={(v) => setNextRun(v === 'normal' ? null : (v as SimulatedRun))}>
                {RUN_RESULTS.map(([value, label]) => (
                  <DropdownMenuRadioItem key={value} value={value}>{label}</DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </>
          )}
    </>
  );

  const fileName = fileNameFor(doc.title, doc.language);


  const versionProps = {
    documentId,
    fileName,
    currentText: () => provider.getText(),
    canEdit,
    viewing,
    onViewingChange: setViewing,
    saveVersion: (label: string) => provider instanceof ServerCollabProvider
      ? provider.request<VersionMeta>('saveVersion', { label })
      : api.createVersion(documentId, label, provider.getText()),
    restore: async (versionId: string, content: string) => {
      if (provider instanceof ServerCollabProvider) await provider.request('restoreVersion', { versionId });
      else provider.replaceContent(content);
    },
  };

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-2.5 border-b bg-card px-4 py-2">
        <Link to="/" className={buttonClass('ghost', 'icon')} title="Back to documents" aria-label="Back to documents">
          <IconArrowLeft />
        </Link>
        {/* One text baseline for the title, language, connection and save status. */}
        <div className="flex min-w-0 items-baseline gap-2">
          <strong className="truncate">{doc.title}</strong>
          <Badge tone="warn">{LANGUAGES[doc.language].label}</Badge>
          <Badge pill tone={CONN[provider.status].tone} className={`conn-${provider.status}`} style={{ alignItems: 'baseline' }} title="Connection to the collaboration server">
            <span className={`size-[7px] self-center rounded-full bg-current ${provider.status === 'connecting' ? 'animate-pulse' : ''}`} />
            {CONN[provider.status].text}
          </Badge>
          {canEdit && (
            <span className={cn('whitespace-nowrap text-xs font-medium', SAVE_TEXT[SAVE[provider.saveStatus].tone], `save-${provider.saveStatus}`)}>
              {SAVE[provider.saveStatus].text}
              {provider.saveStatus === 'failed' && (
                <button className="ml-1.5 cursor-pointer underline" onClick={() => provider.retrySave()}>
                  Retry
                </button>
              )}
            </span>
          )}
        </div>

        <div className="flex-1" />

        <div className="flex items-center gap-1.5">
          <Badge tone={roleTone(doc.role)} aria-label="Your role" title="Your role in this document">{doc.role}</Badge>
          {/* You first and slightly larger, then everyone else. */}
          <div className="flex items-center" aria-label="People in this document">
            {people.map((p) => (
              <span
                key={p.id}
                className={cn(
                  '-ml-2 grid flex-none place-items-center rounded-full border-2 border-card font-semibold text-white first:ml-0',
                  p.self ? 'relative z-10 size-[34px] text-[13px]' : 'size-[28px] text-xs',
                )}
                style={{ background: p.user.color }}
                title={p.self ? `${p.user.name} (you)` : p.user.name}
              >
                {p.user.name[0]?.toUpperCase()}
              </span>
            ))}
          </div>
        </div>

        <Button size="sm" onClick={startRun} disabled={runBusy || (USE_LOCAL_API && !canEdit)}>
          {runBusy ? 'Running…' : <><IconPlay /> Run</>}
        </Button>


        <Button
          variant="outline"
          size="sm"
          onClick={() => setSharing(true)}
          aria-label={requestCount ? `Share (${requestCount} request${requestCount === 1 ? '' : 's'})` : undefined}
        >
          <IconShare /> Share
          {requestCount > 0 && (
            <span className="rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground">{requestCount}</span>
          )}
        </Button>
        <AccountMenu dark={dark} onDarkChange={setDark} fontSize={fontSize} onFontSizeChange={setFontSize} demo={demoTools} />
      </header>
      <LocalNotice />
      {roleNotice && (
        <div role="status" className="bg-primary/10 px-4 py-1.5 text-[13px] text-primary">
          {roleNotice}
        </div>
      )}

      {!canEdit && <div className="bg-warn-bg px-4 py-1.5 text-[13px] text-warn">{doc.role === 'commenter'
        ? 'You can comment but not edit. Edits by others still appear live.'
        : USE_LOCAL_API && !USE_COLLAB_SERVER
          ? 'You have view-only access. Reload to see saved changes from other test users.'
          : 'You have view-only access. Edits by others still appear live.'}</div>}

            <main className="flex min-h-0 flex-1 flex-col p-3">
        {viewing && <div className="mb-3"><VersionBanner {...versionProps} viewing={viewing} doc={provider.doc} commentThreads={commentThreads} notifyCommentsChanged={() => provider.notifyCommentsChanged()} /></div>}
        <div className="flex min-h-0 flex-1 gap-3 max-[760px]:flex-col">
          <div className="grid min-h-0 min-w-0 flex-1">
            {viewing ? (
              <pre className={cn(outputClass, 'preview m-0 rounded-xl bg-card p-4 text-sm')} style={{ fontSize }}>
                {viewing.content === null ? 'Loading…' : highlightQuotes(viewing.content, previewThreads, provider.doc)}
              </pre>
            ) : (
              <Editor provider={provider} language={doc.language} readOnly={!canEdit} dark={dark} fontSize={fontSize} threads={commentThreads}
                reveal={reveal}
                activeThreadId={activeThreadId}
                onCommentedLineClick={showComments ? (id) => { setSideTab('comments'); setActiveThreadId(id); setFocusThread({ id, nonce: Date.now() }); } : undefined}
                onComment={showComments ? (range) => { setDraftRange(range); setSideTab('comments'); } : undefined} />
            )}
          </div>
          <SidePanel
            versions={versionProps}
            comments={showComments ? { documentId, userId: user!.userId, provider, draftRange, onDraftStarted, viewing, onAnchorsChange, focusThread, activeThreadId, onThreadSelect: (t) => { setActiveThreadId(t.threadId); setReveal({ anchor: t.anchor, nonce: Date.now() }); } } : null}
            open={sideTab}
            onOpenChange={setSideTab}
          />
        </div>
        <OutputDock open={outputOpen} onOpenChange={setOutputOpen} run={run} requestError={runError} totalSeconds={runTotal} />
      </main>


      {sharing && <ShareDialog documentId={documentId} myRole={doc.role} onClose={() => setSharing(false)} />}
    </div>
  );
}
