import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { createCollabServer, applyTextDiff, MAX_CODE_LENGTH } from '../src/server.js';
import { FakeBackend, connect, until, type Client } from './helpers.js';

let backend: FakeBackend;
let server: Awaited<ReturnType<typeof createCollabServer>>;
let url: string;
const clients: Client[] = [];

async function open(documentId: string, token: string) {
  const client = await connect(url, documentId, token);
  clients.push(client);
  return client;
}

beforeEach(async () => {
  backend = new FakeBackend()
    .user('t-owner', 'owner').user('t-editor', 'editor').user('t-viewer', 'viewer').user('t-out', 'outsider')
    .grant('doc1', 'owner', 'owner').grant('doc1', 'editor', 'editor').grant('doc1', 'viewer', 'viewer');
  server = await createCollabServer({ backend, port: 0, debounce: 50, maxDebounce: 200, recheckMs: 100 });
  url = `ws://127.0.0.1:${server.address.port}`;
});

afterEach(async () => {
  clients.splice(0).forEach((c) => c.close());
  await server.destroy();
});

test('edits from one client reach another client on the same document', async () => {
  const a = await open('doc1', 't-owner');
  const b = await open('doc1', 't-editor');
  a.text.insert(0, 'print(1)');
  await until(() => b.text.toString() === 'print(1)');
});

test('rejects unknown tokens, users without access and invalid document ids', async () => {
  await assert.rejects(open('doc1', 'nope'), /auth failed/);
  await assert.rejects(open('doc1', 't-out'), /auth failed/);
  backend.grant('../etc', 'owner', 'owner');
  await assert.rejects(open('../etc', 't-owner'), /auth failed/);
});

test('viewer edits are not applied on the server or broadcast', async () => {
  const owner = await open('doc1', 't-owner');
  const viewer = await open('doc1', 't-viewer');
  viewer.text.insert(0, 'hacked');
  owner.text.insert(0, 'ok');
  await until(() => viewer.text.toString().includes('ok'));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(owner.text.toString(), 'ok');
});

test('document state is persisted after edits and loaded by a fresh server', async () => {
  const a = await open('doc1', 't-owner');
  a.text.insert(0, 'x = 1');
  await until(() => backend.texts.get('doc1') === 'x = 1');
  a.close();
  clients.length = 0;
  await server.destroy();

  server = await createCollabServer({ backend, port: 0, debounce: 50, maxDebounce: 200, recheckMs: 100 });
  url = `ws://127.0.0.1:${server.address.port}`;
  const b = await open('doc1', 't-editor');
  assert.equal(b.text.toString(), 'x = 1');
});

test('saveVersion snapshots the current text with the caller as author', async () => {
  const a = await open('doc1', 't-editor');
  a.text.insert(0, 'v1');
  await until(() => server.hocuspocus.documents.get('doc1')?.getText('code').toString() === 'v1');
  const reply = await a.request({ type: 'saveVersion', label: 'first' });
  assert.equal(reply.ok, true);
  assert.equal(reply.data.label, 'first');
  const stored = backend.versions.get(reply.data.versionId)!;
  assert.equal(stored.text, 'v1');
  assert.equal(stored.meta.createdByName, 'editor');
});

test('viewers cannot save, restore or run', async () => {
  const v = await open('doc1', 't-viewer');
  for (const type of ['saveVersion', 'restoreVersion', 'run']) {
    const reply = await v.request({ type, label: 'x', versionId: 'v1' });
    assert.equal(reply.ok, false, type);
    assert.equal(reply.error!.code, 'FORBIDDEN', type);
  }
  assert.equal(backend.versions.size, 0);
  assert.equal(backend.runs.length, 0);
});

test('restoreVersion snapshots the current text first, then all clients converge on the version', async () => {
  const a = await open('doc1', 't-owner');
  const b = await open('doc1', 't-editor');
  a.text.insert(0, 'old');
  await until(() => b.text.toString() === 'old');
  const saved = await a.request({ type: 'saveVersion', label: 'old' });
  a.text.delete(0, 3);
  a.text.insert(0, 'new code');
  await until(() => b.text.toString() === 'new code');

  const reply = await b.request({ type: 'restoreVersion', versionId: saved.data.versionId });
  assert.equal(reply.ok, true);
  await until(() => a.text.toString() === 'old' && b.text.toString() === 'old');
  const backup = backend.versions.get(reply.data.backup.versionId)!;
  assert.equal(backup.text, 'new code');
  assert.match(backup.meta.label, /before restore/i);
});

test('restoreVersion reports an unknown version without changing the document', async () => {
  const a = await open('doc1', 't-owner');
  a.text.insert(0, 'keep');
  const reply = await a.request({ type: 'restoreVersion', versionId: 'missing' });
  assert.equal(reply.ok, false);
  assert.equal(reply.error!.code, 'FAILED');
  assert.equal(a.text.toString(), 'keep');
});

test('run enqueues the server copy of the shared text and returns the jobId', async () => {
  const a = await open('doc1', 't-editor');
  a.text.insert(0, 'print("hi")');
  await until(() => server.hocuspocus.documents.get('doc1')?.getText('code').toString() === 'print("hi")');
  const reply = await a.request({ type: 'run' });
  assert.deepEqual(reply, { type: 'result', requestId: reply.requestId, ok: true, data: { jobId: 'job-1' } } as any);
  assert.deepEqual(backend.runs[0], { documentId: 'doc1', caller: { userId: 'editor', token: 't-editor' }, code: 'print("hi")' });
});

test('run rejects code longer than the sandbox limit', async () => {
  const a = await open('doc1', 't-editor');
  a.text.insert(0, 'x'.repeat(MAX_CODE_LENGTH + 1));
  await until(() => (server.hocuspocus.documents.get('doc1')?.getText('code').length ?? 0) > MAX_CODE_LENGTH);
  const reply = await a.request({ type: 'run' });
  assert.equal(reply.error!.code, 'CODE_TOO_LARGE');
  assert.equal(backend.runs.length, 0);
});

test('unknown or malformed messages get BAD_REQUEST', async () => {
  const a = await open('doc1', 't-owner');
  const reply = await a.request({ type: 'dance' });
  assert.equal(reply.error!.code, 'BAD_REQUEST');
  a.provider.sendStateless('not json');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(a.provider.isSynced, true);
});

test('commentsChanged is relayed to the other clients, viewers included, but not echoed', async () => {
  const a = await open('doc1', 't-editor');
  const v = await open('doc1', 't-viewer');
  a.provider.sendStateless(JSON.stringify({ type: 'commentsChanged' }));
  await until(() => v.stateless.some((p) => JSON.parse(p).type === 'commentsChanged'));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(a.stateless.filter((p) => JSON.parse(p).type === 'commentsChanged').length, 0);
});

test('revoked users are disconnected and downgraded users become read-only', async () => {
  const owner = await open('doc1', 't-owner');
  const editor = await open('doc1', 't-editor');
  const viewer = await open('doc1', 't-viewer');
  let closed = false;
  viewer.provider.on('close', () => { closed = true; });
  backend.grant('doc1', 'viewer', null);
  backend.grant('doc1', 'editor', 'viewer');
  await until(() => closed);

  await new Promise((r) => setTimeout(r, 200));
  editor.text.insert(0, 'blocked');
  owner.text.insert(0, 'ok');
  await until(() => editor.text.toString().includes('ok'));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(owner.text.toString(), 'ok');
});

const messages = (c: Client, type: string) => c.stateless.filter((p) => JSON.parse(p).type === type).length;

test('every client is told when the document was saved, with the last editor as caller', async () => {
  const a = await open('doc1', 't-editor');
  const v = await open('doc1', 't-viewer');
  a.text.insert(0, 'saved?');
  await until(() => messages(a, 'saved') > 0 && messages(v, 'saved') > 0);
  assert.deepEqual(backend.lastSaveCaller, { userId: 'editor', token: 't-editor' });
});

test('a failed save is reported, and saveNow retries it', async () => {
  const a = await open('doc1', 't-editor');
  backend.failSaves = true;
  a.text.insert(0, 'will fail');
  await until(() => messages(a, 'saveFailed') > 0);
  assert.equal(backend.texts.get('doc1'), undefined);

  backend.failSaves = false;
  const reply = await a.request({ type: 'saveNow' });
  assert.equal(reply.ok, true);
  assert.equal(backend.texts.get('doc1'), 'will fail');
  assert.ok(messages(a, 'saved') > 0);
});

test('viewers cannot trigger saveNow', async () => {
  const v = await open('doc1', 't-viewer');
  assert.equal((await v.request({ type: 'saveNow' })).error!.code, 'FORBIDDEN');
});

test('GET /health answers for the load balancer', async () => {
  const res = await fetch(`http://127.0.0.1:${server.address.port}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'ok' });
});

test('applyTextDiff only touches the changed middle, preserving concurrent edits elsewhere', () => {
  const doc = new Y.Doc();
  const text = doc.getText('code');
  text.insert(0, 'def f():\n    return 1\n');
  const before = Y.encodeStateAsUpdate(doc);

  const other = new Y.Doc();
  Y.applyUpdate(other, before);
  other.getText('code').insert(0, '# header\n');

  applyTextDiff(text, 'def f():\n    return 2\n');
  assert.equal(text.toString(), 'def f():\n    return 2\n');

  Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
  assert.equal(text.toString(), '# header\ndef f():\n    return 2\n');
});

test('applyTextDiff handles empty, identical and fully different text', () => {
  const text = new Y.Doc().getText('code');
  applyTextDiff(text, 'abc');
  assert.equal(text.toString(), 'abc');
  applyTextDiff(text, 'abc');
  assert.equal(text.toString(), 'abc');
  applyTextDiff(text, 'xyz');
  assert.equal(text.toString(), 'xyz');
  applyTextDiff(text, '');
  assert.equal(text.toString(), '');
  applyTextDiff(text, 'aaa');
  applyTextDiff(text, 'aa');
  assert.equal(text.toString(), 'aa');
});
