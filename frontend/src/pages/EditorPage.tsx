import { useEffect, useReducer, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, type DocumentSummary, type RunStatus, type VersionMeta } from '../api';
import { useAuth } from '../auth/AuthContext';
import { getCognitoIdToken } from '../auth/cognito';
import { MockCollabProvider, type PresenceUser } from '../collab/mockProvider';
import { ServerCollabProvider } from '../collab/serverProvider';
import { Editor } from '../components/Editor';
import { RunPanel } from '../components/RunPanel';
import { ShareDialog } from '../components/ShareDialog';
import { VersionPanel } from '../components/VersionPanel';
import { LocalNotice } from '../components/LocalNotice';
import { COLLAB_URL, USE_COLLAB_SERVER, USE_LOCAL_API, USE_MOCK_AUTH } from '../config';
import { errMsg, useTheme } from '../util';

const CONN_TEXT = { connecting: 'Connecting…', connected: 'Connected', disconnected: 'Disconnected' };
const SAVE_TEXT = { saving: 'Saving…', saved: 'Saved', failed: 'Save failed', pending: 'Unsaved changes' };
const POLL_MS = 1000;
const FONT_KEY = 'ccdemo.fontSize';

export function EditorPage() {
  const { documentId = '' } = useParams();
  const { user } = useAuth();
  const [dark, setDark] = useTheme();
  const [doc, setDoc] = useState<DocumentSummary | null>(null);
  const [provider, setProvider] = useState<MockCollabProvider | ServerCollabProvider | null>(null);
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState<'output' | 'versions'>('output');
  const [sharing, setSharing] = useState(false);
  const [fontSize, setFontSize] = useState(() => Number(localStorage.getItem(FONT_KEY)) || 14);
  const [run, setRun] = useState<RunStatus | null>(null);
  const [runError, setRunError] = useState('');
  const [runBusy, setRunBusy] = useState(false);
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
    setRun(null);

    const collabTokenPromise = USE_COLLAB_SERVER
      ? (USE_MOCK_AUTH ? Promise.resolve(user?.userId ?? '') : getCognitoIdToken())
      : Promise.resolve('');

    Promise.all([api.getDocument(documentId), USE_COLLAB_SERVER ? '' : api.loadContent(documentId), collabTokenPromise])
      .then(([meta, content, collabToken]) => {
        if (cancelled) return;
        const me: PresenceUser = { name: user?.name ?? 'You', color: '#3b5bdb', colorLight: '#3b5bdb33' };
        const readOnly = meta.role === 'viewer';
        if (USE_COLLAB_SERVER) {
          if (!user || !collabToken) throw new Error('Not signed in.');
          created = new ServerCollabProvider({ url: COLLAB_URL, documentId, token: collabToken, user: me, readOnly });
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
      .catch((e) => !cancelled && setLoadError(errMsg(e)));

    return () => {
      cancelled = true;
      runToken.current++;
      created?.destroy();
    };
  }, [documentId, user?.name, user?.userId]);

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

  const fatalError = loadError || (provider instanceof ServerCollabProvider ? provider.closedReason : '');
  if (fatalError) {
    return (
      <div className="auth-page">
        <div className="auth-card">
          <div className="error" role="alert">{fatalError}</div>
          <Link className="btn wide" to="/">
            Back to documents
          </Link>
        </div>
      </div>
    );
  }
  if (!doc || !provider || (provider instanceof ServerCollabProvider && !provider.synced)) {
    return <div className="auth-page muted">Opening document…</div>;
  }

  const canEdit = doc.role !== 'viewer';
  const people = [...provider.awareness.getStates().entries()]
    .filter(([, s]) => s.user)
    .map(([id, s]) => ({ id, user: s.user as PresenceUser, self: id === provider.doc.clientID }));

  async function startRun() {
    const token = ++runToken.current;
    setTab('output');
    setRunError('');
    setRunBusy(true);
    setRun({ jobId: '', status: 'queued', stdout: '', stderr: '', exitCode: null, error: '', startedAt: null, finishedAt: null });
    try {
      // The collab server runs its own copy of the shared text, writes the queued job and returns jobId.
      const { jobId } = provider instanceof ServerCollabProvider
        ? await provider.request<{ jobId: string }>('run')
        : await api.startRun(documentId, provider!.getText());
      for (;;) {
        const status = await api.getRun(documentId, jobId);
        if (token !== runToken.current) return;
        setRun(status);
        if (status.status === 'completed' || status.status === 'failed') break;
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
    } catch (e) {
      if (token !== runToken.current) return;
      setRunError(errMsg(e));
    }
    setRunBusy(false);
  }

  function download() {
    const url = URL.createObjectURL(new Blob([provider!.getText()], { type: 'text/x-python' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = doc!.title.endsWith('.py') ? doc!.title : `${doc!.title}.py`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="page editor-page">
      <header className="topbar">
        <Link to="/" className="btn ghost icon" title="Back to documents" aria-label="Back to documents">
          ←
        </Link>
        <div className="doc-title">
          <strong>{doc.title}</strong>
          <span className={`badge role-${doc.role}`}>{doc.role}</span>
        </div>

        <span className={`pill conn-${provider.status}`} title="Connection to the collaboration server">
          <span className="dot" />
          {CONN_TEXT[provider.status]}
        </span>
        {canEdit && (
          <span className={`pill save-${provider.saveStatus}`}>
            {SAVE_TEXT[provider.saveStatus]}
            {provider.saveStatus === 'failed' && (
              <button className="link" onClick={() => provider.retrySave()}>
                Retry
              </button>
            )}
          </span>
        )}

        <div className="spacer" />

        <div className="presence" aria-label="People in this document">
          {people.map((p) => (
            <span key={p.id} className="avatar" style={{ background: p.user.color }} title={p.self ? `${p.user.name} (you)` : p.user.name}>
              {p.user.name[0]?.toUpperCase()}
            </span>
          ))}
        </div>

        <details className="menu">
          <summary className="btn">Demo</summary>
          <div className="menu-items">
            <button onClick={() => (provider.status === 'disconnected' ? provider.connect() : provider.disconnect())}>
              {provider.status === 'disconnected' ? 'Reconnect' : 'Drop connection'}
            </button>
            {provider instanceof MockCollabProvider && (
              <>
                <button onClick={() => provider.simulatePeerEdit()}>Simulate collaborator edit</button>
                <button
                  disabled={!canEdit}
                  onClick={() => {
                    provider.failNextSave = true;
                    rerender();
                  }}
                >
                  {provider.failNextSave ? 'Next save will fail ✓' : 'Fail the next save'}
                </button>
              </>
            )}
          </div>
        </details>

        <details className="menu">
          <summary className="btn">View</summary>
          <div className="menu-items">
            <button onClick={() => setDark(!dark)}>{dark ? 'Light theme' : 'Dark theme'}</button>
            <button onClick={() => setFontSize((s) => Math.min(22, s + 1))}>Larger text ({fontSize}px)</button>
            <button onClick={() => setFontSize((s) => Math.max(11, s - 1))}>Smaller text</button>
            <button onClick={download}>Download .py</button>
          </div>
        </details>

        <button className="btn" onClick={() => setSharing(true)}>
          Share
        </button>
        <button className="btn primary" onClick={startRun} disabled={runBusy || (USE_LOCAL_API && !canEdit)}>
          {runBusy ? 'Running…' : '▶ Run'}
        </button>
      </header>
      <LocalNotice />

      {!canEdit && <div className="banner">{USE_LOCAL_API && !USE_COLLAB_SERVER
        ? 'You have view-only access. Reload to see saved changes from other test users.'
        : 'You have view-only access. Edits by others still appear live.'}</div>}

      <div className="workspace">
        <Editor provider={provider} readOnly={!canEdit} dark={dark} fontSize={fontSize} />
        <aside className="side">
          <div className="tabs compact" role="tablist">
            <button role="tab" aria-selected={tab === 'output'} onClick={() => setTab('output')}>
              Output
            </button>
            <button role="tab" aria-selected={tab === 'versions'} onClick={() => setTab('versions')}>
              Versions
            </button>
          </div>
          {tab === 'output' ? (
            <RunPanel run={run} requestError={runError} />
          ) : (
            <VersionPanel
              documentId={documentId}
              canEdit={canEdit}
              saveVersion={(label) => provider instanceof ServerCollabProvider
                ? provider.request<VersionMeta>('saveVersion', { label })
                : api.createVersion(documentId, label, provider.getText())}
              restore={async (versionId, content) => {
                if (provider instanceof ServerCollabProvider) await provider.request('restoreVersion', { versionId });
                else provider.replaceContent(content);
              }}
            />
          )}
        </aside>
      </div>

      {sharing && <ShareDialog documentId={documentId} myRole={doc.role} onClose={() => setSharing(false)} />}
    </div>
  );
}
