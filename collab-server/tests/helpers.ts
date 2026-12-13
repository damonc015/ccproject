import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import type { Backend, Caller, Role, VersionMeta } from '../src/server.js';

export class FakeBackend implements Backend {
  tokens = new Map<string, string>();
  roles = new Map<string, Role>();
  states = new Map<string, Uint8Array>();
  texts = new Map<string, string>();
  versions = new Map<string, { meta: VersionMeta; text: string }>();
  runs: Array<{ documentId: string; caller: Caller; code: string; simulate?: string }> = [];
  saves = 0;
  failSaves = false;
  /** Slows saves down, to test a deletion that arrives while a save is in flight. */
  saveDelayMs = 0;
  /** Order of storage operations, e.g. ['save:doc1', 'delete:doc1']. */
  log: string[] = [];
  lastSaveCaller?: Caller;

  user(token: string, userId: string) { this.tokens.set(token, userId); return this; }
  grant(documentId: string, userId: string, role: Role | null) {
    if (role) this.roles.set(`${documentId}:${userId}`, role); else this.roles.delete(`${documentId}:${userId}`);
    return this;
  }

  async authorize(token: string, documentId: string) {
    const userId = this.tokens.get(token);
    const role = userId && this.roles.get(`${documentId}:${userId}`);
    return userId && role ? { caller: { userId, token }, role } : null;
  }
  async loadState(documentId: string) { return this.states.get(documentId) ?? null; }
  async saveState(documentId: string, state: Uint8Array, text: string, caller?: Caller) {
    if (this.failSaves) throw new Error('disk full');
    this.log.push(`save-start:${documentId}`);
    if (this.saveDelayMs) await new Promise((r) => setTimeout(r, this.saveDelayMs));
    this.log.push(`save:${documentId}`);
    this.saves++;
    this.lastSaveCaller = caller;
    this.states.set(documentId, state);
    this.texts.set(documentId, text);
  }
  async deleteState(documentId: string) {
    this.log.push(`delete:${documentId}`);
    this.states.delete(documentId);
    this.texts.delete(documentId);
  }
  async createVersion(documentId: string, caller: Caller, label: string, text: string) {
    const meta: VersionMeta = { versionId: `v${this.versions.size + 1}`, documentId, label,
      createdByName: caller.userId, createdAt: new Date().toISOString() };
    this.versions.set(meta.versionId, { meta, text });
    return meta;
  }
  async versionText(documentId: string, _caller: Caller, versionId: string) {
    const v = this.versions.get(versionId);
    if (!v || v.meta.documentId !== documentId) throw new Error('VERSION_NOT_FOUND');
    return v.text;
  }
  async enqueueRun(documentId: string, caller: Caller, code: string, simulate?: string) {
    this.runs.push({ documentId, caller, code, ...(simulate ? { simulate } : {}) });
    return `job-${this.runs.length}`;
  }
}

export interface Client {
  provider: HocuspocusProvider;
  doc: Y.Doc;
  text: Y.Text;
  stateless: string[];
  request(message: Record<string, unknown>): Promise<{ type: 'result'; requestId: string; ok: boolean; data?: any; error?: { code: string } }>;
  close(): void;
}

let requestCounter = 0;

export function connect(url: string, documentId: string, token: string): Promise<Client> {
  const doc = new Y.Doc();
  const stateless: string[] = [];
  const waiters = new Map<string, (value: any) => void>();
  return new Promise((resolve, reject) => {
    const provider: HocuspocusProvider = new HocuspocusProvider({
      url, name: documentId, token, document: doc,
      onAuthenticationFailed: ({ reason }) => { provider.destroy(); reject(new Error(`auth failed: ${reason}`)); },
      onStateless: ({ payload }) => {
        stateless.push(payload);
        const message = JSON.parse(payload);
        if (message.type === 'result') waiters.get(message.requestId)?.(message);
      },
      onSynced: () => resolve({
        provider, doc, text: doc.getText('code'), stateless,
        request(message) {
          const requestId = `r${++requestCounter}`;
          return new Promise((done) => {
            waiters.set(requestId, done);
            provider.sendStateless(JSON.stringify({ ...message, requestId }));
          });
        },
        close: () => provider.destroy(),
      }),
    });
  });
}

export async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}
