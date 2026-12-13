import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import { LocalBackend } from '../src/local.js';

// Stand-in for Person 3's local Express API (backend/), same routes and shapes.
interface Call { method: string; path: string; user?: string; body?: any }
let api: Server;
let calls: Call[];
let dir: string;
let backend: LocalBackend;
const roles: Record<string, string> = { 'u_demo@example.com': 'owner', 'u_linus@example.com': 'viewer' };

beforeEach(async () => {
  calls = [];
  api = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const user = req.headers['x-dev-user-id'] as string | undefined;
    calls.push({ method: req.method!, path: req.url!, user, body: raw ? JSON.parse(raw) : undefined });
    const send = (status: number, body?: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (!user || !(user in roles) && user !== 'u_outsider@example.com') return send(401, { error: { code: 'UNAUTHENTICATED', message: 'x' } });
    const route = `${req.method} ${req.url}`;
    if (route === 'GET /documents/doc_demo') return roles[user] ? send(200, { documentId: 'doc_demo', role: roles[user] }) : send(404, { error: { code: 'DOCUMENT_NOT_FOUND', message: 'x' } });
    if (route === 'GET /dev/documents/doc_demo/content') return send(200, { content: 'print("seed")\n' });
    if (route === 'GET /dev/documents/doc_new/content') return send(200, { content: '' });
    if (route === 'POST /dev/documents/doc_demo/versions') return send(201, { versionId: 'version_1', documentId: 'doc_demo', label: 'L', createdByName: 'Demo User', createdAt: 't' });
    if (route === 'GET /documents/doc_demo/versions/version_1/content') return send(200, { content: 'old text' });
    if (route === 'POST /dev/documents/doc_demo/runs') return send(201, { jobId: 'job-123' });
    if (route === 'PUT /dev/documents/doc_demo/content') { res.writeHead(204); return res.end(); }
    if (route === 'GET /documents/doc_down') return send(500, { error: { code: 'INTERNAL', message: 'boom' } });
    send(404, { error: { code: 'NOT_FOUND', message: 'x' } });
  });
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
  dir = mkdtempSync(join(tmpdir(), 'collab-'));
  const port = (api.address() as { port: number }).port;
  backend = new LocalBackend({ apiBaseUrl: `http://127.0.0.1:${port}`, dataDir: dir });
});

afterEach(async () => {
  await new Promise((r) => api.close(r));
  rmSync(dir, { recursive: true, force: true });
});

const demo = { userId: 'u_demo@example.com', token: 'u_demo@example.com' };

test('authorize asks the local API for the caller role, using the token as the dev identity', async () => {
  assert.deepEqual(await backend.authorize('u_demo@example.com', 'doc_demo'), { caller: demo, role: 'owner' });
  assert.deepEqual(await backend.authorize('u_linus@example.com', 'doc_demo'),
    { caller: { userId: 'u_linus@example.com', token: 'u_linus@example.com' }, role: 'viewer' });
  assert.equal(calls[0].user, 'u_demo@example.com');
});

test('authorize returns null for unknown users and documents without access', async () => {
  assert.equal(await backend.authorize('nobody', 'doc_demo'), null);
  assert.equal(await backend.authorize('u_outsider@example.com', 'doc_demo'), null);
});

test('authorize fails loudly when the API errors instead of granting access', async () => {
  await assert.rejects(backend.authorize('u_demo@example.com', 'doc_down'), /500/);
});

test('loadState seeds a new document from the API content once and persists it', async () => {
  const state = await backend.loadState('doc_demo', demo);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state!);
  assert.equal(doc.getText('code').toString(), 'print("seed")\n');
  assert.ok(existsSync(join(dir, 'doc_demo', 'state.bin')));

  calls = [];
  const again = await backend.loadState('doc_demo', demo);
  assert.deepEqual(again, state);
  assert.equal(calls.length, 0);
});

test('loadState returns null for an empty new document', async () => {
  assert.equal(await backend.loadState('doc_new', demo), null);
});

test('saveState writes the Yjs state and the plain text', async () => {
  const doc = new Y.Doc();
  doc.getText('code').insert(0, 'a = 1');
  await backend.saveState('doc_demo', Y.encodeStateAsUpdate(doc), 'a = 1');
  assert.equal(readFileSync(join(dir, 'doc_demo', 'content.txt'), 'utf8'), 'a = 1');
  assert.deepEqual(new Uint8Array(readFileSync(join(dir, 'doc_demo', 'state.bin'))), Y.encodeStateAsUpdate(doc));
});

test('deleteState removes the document folder, and is safe to repeat', async () => {
  await backend.saveState('doc_demo', new Uint8Array([1]), 'a = 1');
  assert.equal(existsSync(join(dir, 'doc_demo')), true);
  await backend.deleteState('doc_demo');
  assert.equal(existsSync(join(dir, 'doc_demo')), false);
  await backend.deleteState('doc_demo');
  await assert.rejects(backend.deleteState('../etc'), /Invalid document id/);
});

test('saveState mirrors the text to the local API as the last editor', async () => {
  await backend.saveState('doc_demo', new Uint8Array([0, 0]), 'mirrored', demo);
  const put = calls.find((c) => c.method === 'PUT');
  assert.equal(put?.path, '/dev/documents/doc_demo/content');
  assert.equal(put?.user, demo.token);
  assert.deepEqual(put?.body, { content: 'mirrored' });
});

test('saveState still saves to disk when the mirror call fails', async () => {
  await backend.saveState('doc_demo', new Uint8Array([0, 0]), 'disk only', { userId: 'x', token: 'nobody' });
  assert.equal(readFileSync(join(dir, 'doc_demo', 'content.txt'), 'utf8'), 'disk only');
});

test('rejects document ids that could escape the data directory', async () => {
  await assert.rejects(backend.saveState('../evil', new Uint8Array(), ''), /invalid document id/i);
  await assert.rejects(backend.loadState('a/b', demo), /invalid document id/i);
});

test('createVersion posts the label and text as the caller', async () => {
  const meta = await backend.createVersion('doc_demo', demo, 'L', 'code');
  assert.equal(meta.versionId, 'version_1');
  const call = calls.at(-1)!;
  assert.equal(call.user, demo.token);
  assert.deepEqual(call.body, { label: 'L', content: 'code' });
});

test('versionText reads the version content', async () => {
  assert.equal(await backend.versionText('doc_demo', demo, 'version_1'), 'old text');
  await assert.rejects(backend.versionText('doc_demo', demo, 'missing'), /404/);
});

test('enqueueRun posts the code and returns the jobId', async () => {
  assert.equal(await backend.enqueueRun('doc_demo', demo, 'print(1)'), 'job-123');
  assert.deepEqual(calls.at(-1)!.body, { code: 'print(1)' });
});
