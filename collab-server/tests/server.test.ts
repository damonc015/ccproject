import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { createCollabServer, applyTextDiff, MAX_CODE_LENGTH, BackendError } from '../src/server.js';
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
    .user('t-commenter', 'commenter')
    .grant('doc1', 'owner', 'owner').grant('doc1', 'editor', 'editor').grant('doc1', 'viewer', 'viewer')
    .grant('doc1', 'commenter', 'commenter');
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

test('commenters are read-only: edits are dropped and they cannot save, restore or run', async () => {
  const owner = await open('doc1', 't-owner');
  const c = await open('doc1', 't-commenter');
  c.text.insert(0, 'hacked');
  owner.text.insert(0, 'ok');
  await until(() => c.text.toString().includes('ok'));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(owner.text.toString(), 'ok');
  for (const type of ['saveVersion', 'restoreVersion', 'run']) {
    const reply = await c.request({ type, label: 'x', versionId: 'v1' });
    assert.equal(reply.error?.code, 'FORBIDDEN', type);
  }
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

describe('access-changed push (invalidation) with a slow safety re-check', () => {
  let push: Awaited<ReturnType<typeof createCollabServer>>;
  let pushUrl: string;
  const own: Client[] = [];
  const post = (body: unknown, secret?: string) =>
    fetch(`http://127.0.0.1:${push.address.port}/internal/access-changed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(secret ? { 'X-Internal-Secret': secret } : {}) },
      body: JSON.stringify(body),
    });
  const openPush = async (token: string) => {
    const c = await connect(pushUrl, 'doc1', token);
    own.push(c);
    return c;
  };

  beforeEach(async () => {
    // A re-check interval far longer than the test, so only the push can explain a change.
    push = await createCollabServer({ backend, port: 0, debounce: 50, maxDebounce: 200, recheckMs: 600_000, internalSecret: 'sek' });
    pushUrl = `ws://127.0.0.1:${push.address.port}`;
  });
  afterEach(async () => {
    own.splice(0).forEach((c) => c.close());
    await push.destroy();
  });

  test('a downgrade applies at once: the user is told and further edits are dropped', async () => {
    const owner = await openPush('t-owner');
    const editor = await openPush('t-editor');
    backend.grant('doc1', 'editor', 'viewer');
    assert.equal((await post({ documentId: 'doc1' }, 'sek')).status, 204);
    await until(() => editor.stateless.some((p) => JSON.parse(p).type === 'roleChanged' && JSON.parse(p).role === 'viewer'));
    editor.text.insert(0, 'late');
    owner.text.insert(0, 'ok');
    await until(() => editor.text.toString().includes('ok'));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(owner.text.toString(), 'ok');
  });

  test('an upgrade applies at once and edits start flowing', async () => {
    const owner = await openPush('t-owner');
    const viewer = await openPush('t-viewer');
    backend.grant('doc1', 'viewer', 'editor');
    await post({ documentId: 'doc1' }, 'sek');
    await until(() => viewer.stateless.some((p) => JSON.parse(p).type === 'roleChanged' && JSON.parse(p).role === 'editor'));
    viewer.text.insert(0, 'now allowed');
    await until(() => owner.text.toString() === 'now allowed');
  });

  test('removed users are disconnected at once', async () => {
    const editor = await openPush('t-editor');
    let closed = false;
    editor.provider.on('close', () => { closed = true; });
    backend.grant('doc1', 'editor', null);
    await post({ documentId: 'doc1' }, 'sek');
    await until(() => closed);
  });

  test('the endpoint needs the shared secret and a document id; unchanged roles get no message', async () => {
    const editor = await openPush('t-editor');
    backend.grant('doc1', 'editor', 'viewer');
    assert.equal((await post({ documentId: 'doc1' })).status, 401);
    assert.equal((await post({ documentId: 'doc1' }, 'wrong')).status, 401);
    assert.equal((await post({}, 'sek')).status, 400);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(editor.stateless.filter((p) => JSON.parse(p).type === 'roleChanged').length, 0);
    backend.grant('doc1', 'editor', 'editor');
    assert.equal((await post({ documentId: 'doc1' }, 'sek')).status, 204);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(editor.stateless.filter((p) => JSON.parse(p).type === 'roleChanged').length, 0);
  });

  test('a deleted document closes every session as deleted, saves nothing more, and its state is removed', async () => {
    const owner = await openPush('t-owner');
    const editor = await openPush('t-editor');
    owner.text.insert(0, 'x = 1');
    await until(() => backend.log.includes('save:doc1'));
    const reasons: string[] = [];
    editor.provider.on('close', ({ event }: { event: { reason: string } }) => reasons.push(event.reason));
    editor.text.insert(0, 'pending edit '); // a save is now scheduled
    backend.grant('doc1', 'owner', null).grant('doc1', 'editor', null);
    assert.equal((await post({ documentId: 'doc1', deleted: true }, 'sek')).status, 204);
    await until(() => reasons.includes('Document deleted'));
    await new Promise((r) => setTimeout(r, 400)); // longer than the save debounce
    const last = backend.log.lastIndexOf('delete:doc1');
    assert.ok(last >= 0, 'state deleted');
    assert.deepEqual(backend.log.slice(last + 1).filter((e) => e.endsWith(':doc1')), [], 'nothing saved after the delete');
    assert.equal(backend.states.has('doc1'), false);
  });

  test('a save already in flight finishes before the state is deleted, so nothing is orphaned', async () => {
    const owner = await openPush('t-owner');
    owner.text.insert(0, 'first');
    await until(() => backend.log.includes('save:doc1'));
    backend.saveDelayMs = 150;
    owner.text.insert(0, 'second ');
    await until(() => backend.log.filter((e) => e === 'save-start:doc1').length === 2);
    backend.grant('doc1', 'owner', null);
    await post({ documentId: 'doc1', deleted: true }, 'sek');
    await until(() => backend.log.includes('delete:doc1'));
    const order = backend.log.filter((e) => e.endsWith(':doc1'));
    assert.deepEqual(order.slice(-2), ['save:doc1', 'delete:doc1']);
    assert.equal(backend.states.has('doc1'), false);
  });

  test('a removed user (document still exists) is closed as revoked, and the state is kept', async () => {
    const owner = await openPush('t-owner');
    owner.text.insert(0, 'keep me');
    await until(() => backend.log.includes('save:doc1'));
    const editor = await openPush('t-editor');
    const reasons: string[] = [];
    editor.provider.on('close', ({ event }: { event: { reason: string } }) => reasons.push(event.reason));
    backend.grant('doc1', 'editor', null);
    await post({ documentId: 'doc1', deleted: false }, 'sek');
    await until(() => reasons.length > 0);
    assert.deepEqual(reasons, ['Access revoked']);
    assert.equal(backend.log.includes('delete:doc1'), false);
    assert.equal(backend.states.has('doc1'), true);
  });

  test('without a configured secret the endpoint does not exist', async () => {
    const plain = await createCollabServer({ backend, port: 0, recheckMs: 600_000 });
    try {
      const res = await fetch(`http://127.0.0.1:${plain.address.port}/internal/access-changed`, { method: 'POST', body: '{}' });
      assert.equal(res.status, 404);
    } finally {
      await plain.destroy();
    }
  });
});

describe('demo tools (DEMO_TOOLS=true only)', () => {
  let demo: Awaited<ReturnType<typeof createCollabServer>>;
  const own: Client[] = [];
  const openDemo = async (token: string) => {
    const c = await connect(`ws://127.0.0.1:${demo.address.port}`, 'doc1', token);
    own.push(c);
    return c;
  };
  beforeEach(async () => {
    demo = await createCollabServer({ backend, port: 0, debounce: 50, maxDebounce: 200, recheckMs: 600_000, demoTools: true });
  });
  afterEach(async () => {
    own.splice(0).forEach((c) => c.close());
    await demo.destroy();
  });

  test('failNextSave makes the next save fail (clients see saveFailed), then saves recover', async () => {
    const a = await openDemo('t-editor');
    assert.equal((await a.request({ type: 'failNextSave' })).ok, true);
    a.text.insert(0, 'x');
    await until(() => a.stateless.some((p) => JSON.parse(p).type === 'saveFailed'));
    assert.equal(backend.texts.get('doc1'), undefined);
    assert.equal((await a.request({ type: 'saveNow' })).ok, true);
    assert.equal(backend.texts.get('doc1'), 'x');
  });

  test('run passes a simulated outcome to the backend', async () => {
    const a = await openDemo('t-editor');
    a.text.insert(0, 'print(1)');
    await until(() => demo.hocuspocus.documents.get('doc1')?.getText('code').toString() === 'print(1)');
    assert.equal((await a.request({ type: 'run', simulate: 'TIMEOUT' })).ok, true);
    assert.equal(backend.runs.at(-1)?.simulate, 'TIMEOUT');
    await a.request({ type: 'run', simulate: 'rm -rf' });
    assert.equal(backend.runs.at(-1)?.simulate, undefined, 'unknown outcomes are dropped');
  });

  test('viewers cannot use demo tools either', async () => {
    const v = await openDemo('t-viewer');
    assert.equal((await v.request({ type: 'failNextSave' })).error?.code, 'FORBIDDEN');
  });
});

test('without DEMO_TOOLS, demo requests are refused and simulated runs are ignored', async () => {
  const a = await open('doc1', 't-editor');
  assert.equal((await a.request({ type: 'failNextSave' })).error?.code, 'BAD_REQUEST');
  a.text.insert(0, 'print(1)');
  await until(() => server.hocuspocus.documents.get('doc1')?.getText('code').toString() === 'print(1)');
  await a.request({ type: 'run', simulate: 'TIMEOUT' });
  assert.equal(backend.runs.at(-1)?.simulate, undefined);
});

describe('AWS adapter hooks (D-29, D-30, D-35)', () => {
  test('re-checks use roleOf with the stored caller, so an expired connect token keeps working', async () => {
    const owner = await open('doc1', 't-owner');
    const editor = await open('doc1', 't-editor');
    const roleOf = async (caller: { userId: string }, documentId: string) => backend.roles.get(`${documentId}:${caller.userId}`) ?? null;
    Object.assign(backend, { roleOf });
    backend.tokens.delete('t-editor'); // the connect-time token has expired
    await new Promise((r) => setTimeout(r, 300)); // several re-checks at 100 ms
    editor.text.insert(0, 'still here');
    await until(() => owner.text.toString() === 'still here');
    backend.grant('doc1', 'editor', 'viewer');
    await until(() => editor.stateless.some((p) => JSON.parse(p).type === 'roleChanged' && JSON.parse(p).role === 'viewer'));
  });

  test('a backend error code reaches the client unchanged (run limit)', async () => {
    backend.enqueueRun = async () => { throw new BackendError('RUN_IN_PROGRESS', 'A run is already in progress.'); };
    const a = await open('doc1', 't-editor');
    const reply = await a.request({ type: 'run' });
    assert.equal(reply.error?.code, 'RUN_IN_PROGRESS');
  });

  test('accessChanged applies a role change, and a deletion closes sessions and removes state', async () => {
    const owner = await open('doc1', 't-owner');
    const editor = await open('doc1', 't-editor');
    backend.grant('doc1', 'editor', 'viewer');
    await server.accessChanged('doc1', false);
    await until(() => editor.stateless.some((p) => JSON.parse(p).type === 'roleChanged' && JSON.parse(p).role === 'viewer'));
    const reasons: string[] = [];
    owner.provider.on('close', ({ event }: { event: { reason: string } }) => reasons.push(event.reason));
    await server.accessChanged('doc1', true);
    assert.ok(backend.log.includes('delete:doc1'));
    await until(() => reasons.includes('Document deleted'));
  });

  test('accessChanged rejects an invalid document id', async () => {
    await assert.rejects(server.accessChanged('../etc', false), /Invalid document id/);
  });
});

test('D-34: the code limit is 64,000 characters, well above the old 7,000 ECS override limit', () => {
  assert.equal(MAX_CODE_LENGTH, 64_000);
});

test('a failed save is logged as "save failed" so CloudWatch can count it', async (t) => {
  const logged: string[] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { logged.push(args.map(String).join(' ')); });
  const a = await open('doc1', 't-owner');
  backend.failSaves = true;
  a.text.insert(0, 'x');
  await until(() => a.stateless.some((p) => JSON.parse(p).type === 'saveFailed'));
  assert.ok(logged.some((line) => line.includes('save failed for doc1')), logged.join('\n'));
  backend.failSaves = false;
});
