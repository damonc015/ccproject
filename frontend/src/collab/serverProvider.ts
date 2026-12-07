import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import type { Awareness } from 'y-protocols/awareness';
import { ApiError } from '../api/types';
import type { ConnStatus, PresenceUser, SaveStatus } from './mockProvider';

// Real counterpart of MockCollabProvider: same fields the editor uses, backed by Person 2's
// Hocuspocus server (collab-server/README.md describes the message contract).

interface Options {
  url: string;
  documentId: string;
  token: string;
  user: PresenceUser;
  readOnly: boolean;
}

interface Pending {
  resolve: (data: any) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const REQUEST_TIMEOUT_MS = 15000;
const ACCESS_REVOKED = 4403;

export class ServerCollabProvider {
  readonly doc = new Y.Doc();
  readonly ytext = this.doc.getText('code');
  readonly awareness: Awareness;

  status: ConnStatus = 'connecting';
  saveStatus: SaveStatus = 'saved';
  /** True once the first sync with the server finished. */
  synced = false;
  /** Set when the server refuses or revokes access. */
  closedReason = '';

  private provider: HocuspocusProvider;
  private listeners = new Set<() => void>();
  private pending = new Map<string, Pending>();
  private dirty = false;
  private seq = 0;

  constructor(private opts: Options) {
    this.provider = new HocuspocusProvider({
      url: opts.url,
      name: opts.documentId,
      token: opts.token,
      document: this.doc,
      onStatus: ({ status }) => {
        this.status = status as ConnStatus;
        if (status !== 'connected' && this.dirty) this.saveStatus = 'pending';
        this.emit();
      },
      onSynced: () => {
        this.synced = true;
        this.emit();
      },
      onStateless: ({ payload }) => this.onMessage(payload),
      onAuthenticationFailed: () => this.close('You no longer have access to this document.'),
      onClose: ({ event }) => {
        if (event.code === ACCESS_REVOKED) this.close('Your access to this document was removed.');
      },
    });
    this.awareness = this.provider.awareness!;
    this.awareness.setLocalStateField('user', opts.user);

    this.doc.on('update', (_update: Uint8Array, origin: unknown) => {
      if (opts.readOnly || origin === this.provider) return; // remote changes are not ours to save
      this.dirty = true;
      this.saveStatus = this.status === 'connected' ? 'saving' : 'pending';
      this.emit();
    });
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit() {
    this.listeners.forEach((fn) => fn());
  }

  connect() {
    if (!this.closedReason) this.provider.connect();
  }

  disconnect() {
    this.provider.disconnect();
  }

  getText() {
    return this.ytext.toString();
  }

  /** Ask the server to save now (after a failed save). */
  retrySave() {
    this.saveStatus = 'saving';
    this.emit();
    this.request('saveNow').catch(() => {
      this.saveStatus = 'failed';
      this.emit();
    });
  }

  /** Send a request (saveVersion, restoreVersion, run, saveNow) and wait for the server's reply. */
  request<T = unknown>(type: string, body: Record<string, unknown> = {}): Promise<T> {
    if (this.status !== 'connected') return Promise.reject(new ApiError(0, 'Not connected to the collaboration server.'));
    const requestId = `${type}-${++this.seq}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new ApiError(0, 'The collaboration server did not respond.'));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(requestId, { resolve, reject, timer });
      this.provider.sendStateless(JSON.stringify({ type, requestId, ...body }));
    });
  }

  private onMessage(payload: string) {
    let message: { type?: string; requestId?: string; ok?: boolean; data?: unknown; error?: { code: string; message: string } };
    try {
      message = JSON.parse(payload);
    } catch {
      return;
    }
    if (message.type === 'result' && message.requestId) {
      const waiting = this.pending.get(message.requestId);
      if (!waiting) return;
      clearTimeout(waiting.timer);
      this.pending.delete(message.requestId);
      if (message.ok) waiting.resolve(message.data);
      else waiting.reject(new ApiError(0, message.error?.message ?? 'Request failed.'));
    } else if (message.type === 'saved') {
      // ponytail: a save that started just before our last edit was acknowledged can mark it saved early;
      // the next debounced save (at most a few seconds later) still includes it.
      if (this.dirty && this.provider.unsyncedChanges === 0) {
        this.dirty = false;
        this.saveStatus = 'saved';
        this.emit();
      }
    } else if (message.type === 'saveFailed' && !this.opts.readOnly) {
      this.dirty = true;
      this.saveStatus = 'failed';
      this.emit();
    }
  }

  private close(reason: string) {
    this.closedReason = reason;
    this.provider.disconnect();
    this.emit();
  }

  destroy() {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new ApiError(0, 'Connection closed.'));
    }
    this.pending.clear();
    this.listeners.clear();
    this.provider.destroy();
    this.doc.destroy();
  }
}
