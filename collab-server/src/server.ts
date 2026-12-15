import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { Server, type Connection, type Document } from '@hocuspocus/server';
import * as Y from 'yjs';

export type Role = 'owner' | 'editor' | 'commenter' | 'viewer';
/** `name`: display name from the verified token, when the adapter has one. */
export interface Caller { userId: string; token: string; name?: string }

/** A failure with a code the browser understands (e.g. RUN_IN_PROGRESS); other errors reply FAILED. */
export class BackendError extends Error {
  constructor(public code: string, message: string) { super(message); }
}
export interface VersionMeta { versionId: string; documentId: string; label: string; createdByName: string; createdAt: string }

/** Storage and permission adapter. LocalBackend (local.ts) now; S3/DynamoDB/SQS in AWS. */
/** Demo-only run outcomes the local run stub can record. */
export const SIMULATED_RUNS = ['NONZERO_EXIT', 'TIMEOUT', 'CODE_TOO_LARGE', 'DISPATCH_FAILED'] as const;
export type SimulatedRun = (typeof SIMULATED_RUNS)[number];

export interface Backend {
  /** Resolves the caller and their role, or null when the token is invalid or has no access. */
  authorize(token: string, documentId: string): Promise<{ caller: Caller; role: Role } | null>;
  /**
   * Current role of an already authorized caller, for re-checks. Adapters whose tokens expire implement it
   * (D-29: never reuse the connect-time token); without it, re-checks call `authorize` with that token.
   */
  roleOf?(caller: Caller, documentId: string): Promise<Role | null>;
  loadState(documentId: string, caller: Caller): Promise<Uint8Array | null>;
  /** `caller` is the last editor, when known. */
  saveState(documentId: string, state: Uint8Array, text: string, caller?: Caller): Promise<void>;
  createVersion(documentId: string, caller: Caller, label: string, text: string): Promise<VersionMeta>;
  versionText(documentId: string, caller: Caller, versionId: string): Promise<string>;
  /** `simulate`: demo-only fixed outcome (local run stub); real adapters ignore it. */
  enqueueRun(documentId: string, caller: Caller, code: string, simulate?: SimulatedRun): Promise<string>;
  /** Removes all stored state for a deleted document. Must be safe to repeat. */
  deleteState(documentId: string): Promise<void>;
}

/**
 * Wraps the backend so a deleted document can never be written back (no orphaned state):
 * a tombstone blocks later saves, and deletion waits for a save already in flight.
 * ponytail: tombstones live until restart; document IDs are random and never reused, so the set only grows
 * by one per deletion. A restarted server cannot reopen a deleted document anyway (authorization fails).
 */
function withDeletionGuard(backend: Backend) {
  const deleted = new Set<string>();
  const inFlight = new Map<string, Promise<unknown>>();
  const store: Backend = {
    authorize: (...args) => backend.authorize(...args),
    roleOf: async (caller, documentId) => backend.roleOf
      ? backend.roleOf(caller, documentId)
      : (await backend.authorize(caller.token, documentId))?.role ?? null,
    loadState: (...args) => backend.loadState(...args),
    createVersion: (...args) => backend.createVersion(...args),
    versionText: (...args) => backend.versionText(...args),
    enqueueRun: (...args) => backend.enqueueRun(...args),
    deleteState: (documentId) => backend.deleteState(documentId),
    saveState(documentId, state, text, caller) {
      if (deleted.has(documentId)) return Promise.resolve();
      const save = backend.saveState(documentId, state, text, caller);
      inFlight.set(documentId, save.catch(() => {}));
      return save;
    },
  };
  async function deleteDocument(documentId: string) {
    deleted.add(documentId);
    await inFlight.get(documentId);
    await backend.deleteState(documentId);
  }
  return { store, deleteDocument };
}

interface Context { caller: Caller; role: Role }

export const DOCUMENT_ID = /^[A-Za-z0-9_-]{1,128}$/;
/**
 * Equal to MAX_CODE in sandbox/runner.py. The code travels in the RunStatus item (400 KB), not the 8 KB
 * ECS override (D-34); 64,000 characters leave room for the 20,000-character stdout and stderr.
 */
export const MAX_CODE_LENGTH = 64_000;
const MAX_LABEL_LENGTH = 200;
const TEXT_FIELD = 'code';
const canEdit = (role: Role) => role === 'owner' || role === 'editor';

export interface CollabOptions {
  backend: Backend;
  port: number;
  address?: string;
  debounce?: number;
  maxDebounce?: number;
  /**
   * Safety re-check (anti-entropy): how often every open connection re-reads its role. Role changes
   * normally arrive at once through the access-changed push; this only bounds staleness if a push is lost.
   */
  recheckMs?: number;
  /** Shared secret for POST /internal/access-changed (sent by the API). Unset: the endpoint does not exist. */
  internalSecret?: string;
  /** Local demos only (DEMO_TOOLS=true): allows failNextSave and simulated run outcomes. Never in AWS. */
  demoTools?: boolean;
}

export async function createCollabServer({ backend: rawBackend, port, address = '127.0.0.1', debounce = 2000, maxDebounce = 10000, recheckMs = 300_000, internalSecret, demoTools = false }: CollabOptions) {
  const demo: Demo = { enabled: demoTools, failNextSave: new Set() };
  const { store: backend, deleteDocument } = withDeletionGuard(rawBackend);
  const recheckDocument = async (document: Document) => {
    for (const connection of document.getConnections() as Connection<Context>[]) {
      await recheckConnection(backend, document, connection);
    }
  };
  let rechecking = false;
  const recheck = setInterval(async () => {
    if (rechecking) return;
    rechecking = true;
    try {
      for (const document of server.hocuspocus.documents.values()) await recheckDocument(document);
    } finally {
      rechecking = false;
    }
  }, recheckMs);

  const server = new Server<Context>({
    port,
    address,
    quiet: true,
    debounce,
    maxDebounce,

    async onRequest({ request, response }) {
      if (request.url === '/health') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ status: 'ok' }));
        throw null; // handled; stops Hocuspocus's default response
      }
      if (request.url === '/internal/access-changed') {
        // Push invalidation from the API: re-check this document's connections now.
        const status = await (async () => {
          if (!internalSecret || request.method !== 'POST') return 404;
          if (!secretMatches(request.headers['x-internal-secret'], internalSecret)) return 401;
          let body: { documentId?: unknown; deleted?: unknown };
          try {
            body = JSON.parse(await readBody(request));
          } catch {
            return 400;
          }
          const { documentId, deleted } = body;
          if (typeof documentId !== 'string' || !DOCUMENT_ID.test(documentId)) return 400;
          await accessChanged(documentId, deleted === true);
          return 204;
        })();
        response.writeHead(status);
        response.end();
        throw null;
      }
    },

    async onAuthenticate({ token, documentName, connectionConfig }) {
      if (!DOCUMENT_ID.test(documentName)) throw new Error('Invalid document id');
      const access = await backend.authorize(token, documentName);
      if (!access) throw new Error('Forbidden');
      connectionConfig.readOnly = !canEdit(access.role);
      return access satisfies Context;
    },

    async onLoadDocument({ document, documentName, context }) {
      const state = await backend.loadState(documentName, context.caller);
      if (state) Y.applyUpdate(document, state);
    },

    async onStoreDocument({ document, documentName, lastContext }) {
      await persist(backend, document, documentName, lastContext?.caller, demo);
    },

    async onStateless({ connection, document, documentName, payload }) {
      await handleMessage(backend, connection as Connection<Context>, document, documentName, payload, demo);
    },

    async onDestroy() {
      clearInterval(recheck);
    },
  });

  /** Push invalidation (HTTP locally, the SQS access-change queue in AWS): re-check or delete one document. */
  async function accessChanged(documentId: string, deleted: boolean) {
    if (!DOCUMENT_ID.test(documentId)) throw new Error('Invalid document id');
    const document = server.hocuspocus.documents.get(documentId);
    if (deleted) {
      // Close everyone as "deleted" (not "revoked"), then drop the stored state for good.
      for (const connection of document?.getConnections() ?? []) {
        connection.close({ code: 4404, reason: DOCUMENT_DELETED });
      }
      await deleteDocument(documentId);
    } else if (document) {
      await recheckDocument(document);
    }
  }

  await server.listen();
  return Object.assign(server, { accessChanged });
}

async function recheckConnection(backend: Backend, document: Document, connection: Connection<Context>) {
  const { caller } = connection.context;
  try {
    const role = await backend.roleOf!(caller, document.name);
    if (!role) {
      connection.close({ code: 4403, reason: ACCESS_REVOKED });
      return;
    }
    const changed = connection.context.role !== role;
    connection.context.role = role;
    connection.readOnly = !canEdit(role);
    // The browser reloads its session: a fresh copy drops any edits the server already refused.
    if (changed) connection.sendStateless(JSON.stringify({ type: 'roleChanged', role }));
  } catch (error) {
    // ponytail: on a backend outage keep the last known role instead of dropping every session.
    console.error(`role recheck failed for ${document.name}:`, error);
  }
}

/** Close reasons the browser matches on (Hocuspocus delivers per-document closes as code 1000 + reason). */
export const ACCESS_REVOKED = 'Access revoked';
export const DOCUMENT_DELETED = 'Document deleted';

/** Constant-time comparison, so the secret cannot be guessed byte by byte from response timing. */
function secretMatches(given: string | string[] | undefined, expected: string) {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readBody(request: IncomingMessage, limit = 4096): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > limit) reject(new Error('Body too large'));
    });
    request.on('end', () => resolve(body));
    request.on('error', reject);
  });
}

/** Saves the document and tells every client the outcome (drives the editor's save status). */
async function persist(backend: Backend, document: Document, documentName: string, caller?: Caller, demo?: Demo) {
  try {
    if (demo?.failNextSave.delete(documentName)) throw new Error('Simulated save failure (demo tools)');
    await backend.saveState(documentName, Y.encodeStateAsUpdate(document), document.getText(TEXT_FIELD).toString(), caller);
  } catch (error) {
    // "save failed" is the CloudWatch metric filter's pattern (CollabStack alarm CollabCode-SaveFailures).
    console.error(`save failed for ${documentName}:`, error);
    document.broadcastStateless(JSON.stringify({ type: 'saveFailed' }));
    throw error;
  }
  document.broadcastStateless(JSON.stringify({ type: 'saved' }));
}

type Reply ={ ok: true; data: unknown } | { ok: false; error: { code: string; message: string } };

interface Demo { enabled: boolean; failNextSave: Set<string> }

async function handleMessage(backend: Backend, connection: Connection<Context>, document: Document, documentName: string, payload: string, demo: Demo) {
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(payload);
  } catch {
    return;
  }
  if (message?.type === 'commentsChanged') {
    document.broadcastStateless(JSON.stringify({ type: 'commentsChanged' }), (other) => other !== connection);
    return;
  }

  const requestId = message?.requestId;
  const reply = (body: Reply) => connection.sendStateless(JSON.stringify({ type: 'result', requestId, ...body }));
  const fail = (code: string, msg: string) => reply({ ok: false, error: { code, message: msg } });
  const { caller, role } = connection.context;
  const text = document.getText(TEXT_FIELD);

  const types = ['saveVersion', 'restoreVersion', 'run', 'saveNow', ...(demo.enabled ? ['failNextSave'] : [])];
  if (!types.includes(message?.type as string)) return fail('BAD_REQUEST', 'Unknown message type.');
  if (!canEdit(role)) return fail('FORBIDDEN', 'Editor access required.');

  try {
    switch (message.type) {
      case 'saveNow':
        await persist(backend, document, documentName, caller, demo);
        return reply({ ok: true, data: null });
      case 'saveVersion': {
        const label = typeof message.label === 'string' ? message.label.trim().slice(0, MAX_LABEL_LENGTH) : '';
        return reply({ ok: true, data: await backend.createVersion(documentName, caller, label, text.toString()) });
      }
      case 'restoreVersion': {
        if (typeof message.versionId !== 'string') return fail('BAD_REQUEST', 'versionId is required.');
        const target = await backend.versionText(documentName, caller, message.versionId);
        const backup = await backend.createVersion(documentName, caller, `Before restore (${new Date().toISOString()})`, text.toString());
        applyTextDiff(text, target);
        return reply({ ok: true, data: { backup } });
      }
      case 'run': {
        const code = text.toString();
        if (code.length > MAX_CODE_LENGTH) return fail('CODE_TOO_LARGE', `Code is limited to ${MAX_CODE_LENGTH} characters.`);
        const simulate = demo.enabled && SIMULATED_RUNS.includes(message.simulate as SimulatedRun) ? (message.simulate as SimulatedRun) : undefined;
        return reply({ ok: true, data: { jobId: await backend.enqueueRun(documentName, caller, code, simulate) } });
      }
      case 'failNextSave': {
        demo.failNextSave.add(documentName);
        return reply({ ok: true, data: null });
      }
    }
  } catch (error) {
    if (error instanceof BackendError) return fail(error.code, error.message);
    console.error(`${message.type} failed for ${documentName}:`, error);
    return fail('FAILED', error instanceof Error ? error.message : 'Request failed.');
  }
}

/**
 * Replace the text with `next` as one transaction that only touches the changed middle,
 * so concurrent edits before and after it survive (restore as a normal edit).
 */
export function applyTextDiff(ytext: Y.Text, next: string) {
  const current = ytext.toString();
  const max = Math.min(current.length, next.length);
  let start = 0;
  while (start < max && current[start] === next[start]) start++;
  let end = 0;
  while (end < max - start && current[current.length - 1 - end] === next[next.length - 1 - end]) end++;
  // Never split a UTF-16 surrogate pair.
  if (start > 0 && isHighSurrogate(current.charCodeAt(start - 1))) start--;
  if (end > 0 && isHighSurrogate(current.charCodeAt(current.length - end - 1))) end--;

  const removed = current.length - start - end;
  const inserted = next.slice(start, next.length - end);
  if (!removed && !inserted) return;
  ytext.doc!.transact(() => {
    if (removed) ytext.delete(start, removed);
    if (inserted) ytext.insert(start, inserted);
  });
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
