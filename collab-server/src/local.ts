// Local development adapter: talks to Person 3's local API (backend/, dev identity header)
// and keeps Yjs state on disk. The AWS adapter (S3, DynamoDB, SQS) replaces this.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as Y from 'yjs';
import { DOCUMENT_ID, type Backend, type Caller, type Role, type SimulatedRun, type VersionMeta } from './server.js';

export interface LocalOptions { apiBaseUrl: string; dataDir: string }

class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export class LocalBackend implements Backend {
  constructor(private opts: LocalOptions) {}

  async authorize(token: string, documentId: string) {
    try {
      const doc = await this.call<{ role: Role }>(token, 'GET', `/documents/${enc(documentId)}`);
      return { caller: { userId: token, token }, role: doc.role };
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 404)) return null;
      throw error;
    }
  }

  async loadState(documentId: string, caller: Caller) {
    const dir = this.dir(documentId);
    try {
      return new Uint8Array(await readFile(join(dir, 'state.bin')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    // First open: seed from the text the local API already holds, then persist so every later load
    // reuses the same Yjs history (re-seeding would duplicate text in clients that kept the old one).
    const { content } = await this.call<{ content: string }>(caller.token, 'GET', `/dev/documents/${enc(documentId)}/content`);
    if (!content) return null;
    const doc = new Y.Doc();
    doc.getText('code').insert(0, content);
    const state = Y.encodeStateAsUpdate(doc);
    await this.saveState(documentId, state, content);
    return state;
  }

  async saveState(documentId: string, state: Uint8Array, text: string, caller?: Caller) {
    const dir = this.dir(documentId);
    await mkdir(dir, { recursive: true });
    await atomicWrite(join(dir, 'state.bin'), state);
    await atomicWrite(join(dir, 'content.txt'), text);
    if (!caller) return;
    // Mirror the text so the local API's content and "last edited" time stay current.
    // ponytail: best effort, disk is the source of truth; a failed mirror only leaves the API text stale.
    try {
      await this.call(caller.token, 'PUT', `/dev/documents/${enc(documentId)}/content`, { content: text });
    } catch (error) {
      console.error(`content mirror failed for ${documentId}:`, error);
    }
  }

  async deleteState(documentId: string) {
    await rm(this.dir(documentId), { recursive: true, force: true });
  }

  createVersion(documentId: string, caller: Caller, label: string, text: string) {
    return this.call<VersionMeta>(caller.token, 'POST', `/dev/documents/${enc(documentId)}/versions`, { label, content: text });
  }

  async versionText(documentId: string, caller: Caller, versionId: string) {
    return (await this.call<{ content: string }>(caller.token, 'GET',
      `/documents/${enc(documentId)}/versions/${enc(versionId)}/content`)).content;
  }

  async enqueueRun(documentId: string, caller: Caller, code: string, simulate?: SimulatedRun) {
    return (await this.call<{ jobId: string }>(caller.token, 'POST', `/dev/documents/${enc(documentId)}/runs`, { code, simulate })).jobId;
  }

  private dir(documentId: string) {
    if (!DOCUMENT_ID.test(documentId)) throw new Error(`Invalid document id: ${JSON.stringify(documentId)}`);
    return join(this.opts.dataDir, documentId);
  }

  private async call<T>(token: string, method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(this.opts.apiBaseUrl.replace(/\/$/, '') + path, {
      method,
      headers: { 'X-Dev-User-Id': token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new ApiError(response.status, `${method} ${path} failed: ${response.status} ${payload?.error?.code ?? ''}`.trim());
    }
    return (response.status === 204 ? undefined : response.json()) as Promise<T>;
  }
}

const enc = encodeURIComponent;

async function atomicWrite(path: string, data: Uint8Array | string) {
  await writeFile(`${path}.tmp`, data);
  await rename(`${path}.tmp`, path);
}
