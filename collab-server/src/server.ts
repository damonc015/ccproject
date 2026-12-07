import { Server, type Connection, type Document } from '@hocuspocus/server';
import * as Y from 'yjs';

export type Role = 'owner' | 'editor' | 'viewer';
export interface Caller { userId: string; token: string }
export interface VersionMeta { versionId: string; documentId: string; label: string; createdByName: string; createdAt: string }

/** Storage and permission adapter. LocalBackend (local.ts) now; S3/DynamoDB/SQS in AWS. */
export interface Backend {
  /** Resolves the caller and their role, or null when the token is invalid or has no access. */
  authorize(token: string, documentId: string): Promise<{ caller: Caller; role: Role } | null>;
  loadState(documentId: string, caller: Caller): Promise<Uint8Array | null>;
  /** `caller` is the last editor, when known. */
  saveState(documentId: string, state: Uint8Array, text: string, caller?: Caller): Promise<void>;
  createVersion(documentId: string, caller: Caller, label: string, text: string): Promise<VersionMeta>;
  versionText(documentId: string, caller: Caller, versionId: string): Promise<string>;
  enqueueRun(documentId: string, caller: Caller, code: string): Promise<string>;
}

interface Context { caller: Caller; role: Role }

export const DOCUMENT_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** Matches Person 4's sandbox limit (schemas/SCHEMAS.md). */
export const MAX_CODE_LENGTH = 7000;
const MAX_LABEL_LENGTH = 200;
const TEXT_FIELD = 'code';
const canEdit = (role: Role) => role !== 'viewer';

export interface CollabOptions {
  backend: Backend;
  port: number;
  address?: string;
  debounce?: number;
  maxDebounce?: number;
  /** How often open connections re-check their role (revocation and downgrades). */
  recheckMs?: number;
}

export async function createCollabServer({ backend, port, address = '127.0.0.1', debounce = 2000, maxDebounce = 10000, recheckMs = 30000 }: CollabOptions) {
  let rechecking = false;
  const recheck = setInterval(async () => {
    if (rechecking) return;
    rechecking = true;
    try {
      for (const document of server.hocuspocus.documents.values()) {
        for (const connection of document.getConnections() as Connection<Context>[]) {
          await recheckConnection(backend, document, connection);
        }
      }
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
      if (request.url !== '/health') return;
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ status: 'ok' }));
      throw null; // handled; stops Hocuspocus's default response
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
      await persist(backend, document, documentName, lastContext?.caller);
    },

    async onStateless({ connection, document, documentName, payload }) {
      await handleMessage(backend, connection as Connection<Context>, document, documentName, payload);
    },

    async onDestroy() {
      clearInterval(recheck);
    },
  });

  await server.listen();
  return server;
}

async function recheckConnection(backend: Backend, document: Document, connection: Connection<Context>) {
  const { caller } = connection.context;
  try {
    const access = await backend.authorize(caller.token, document.name);
    if (!access) {
      connection.close({ code: 4403, reason: 'Access revoked' });
      return;
    }
    connection.context.role = access.role;
    connection.readOnly = !canEdit(access.role);
  } catch (error) {
    // ponytail: on a backend outage keep the last known role instead of dropping every session.
    console.error(`role recheck failed for ${document.name}:`, error);
  }
}

/** Saves the document and tells every client the outcome (drives the editor's save status). */
async function persist(backend: Backend, document: Document, documentName: string, caller?: Caller) {
  try {
    await backend.saveState(documentName, Y.encodeStateAsUpdate(document), document.getText(TEXT_FIELD).toString(), caller);
  } catch (error) {
    document.broadcastStateless(JSON.stringify({ type: 'saveFailed' }));
    throw error;
  }
  document.broadcastStateless(JSON.stringify({ type: 'saved' }));
}

type Reply ={ ok: true; data: unknown } | { ok: false; error: { code: string; message: string } };

async function handleMessage(backend: Backend, connection: Connection<Context>, document: Document, documentName: string, payload: string) {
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

  if (!['saveVersion', 'restoreVersion', 'run', 'saveNow'].includes(message?.type as string)) return fail('BAD_REQUEST', 'Unknown message type.');
  if (!canEdit(role)) return fail('FORBIDDEN', 'Editor access required.');

  try {
    switch (message.type) {
      case 'saveNow':
        await persist(backend, document, documentName, caller);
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
        return reply({ ok: true, data: { jobId: await backend.enqueueRun(documentName, caller, code) } });
      }
    }
  } catch (error) {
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
