import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from './helpers.js';
import { openDatabase, SCHEMA_VERSION } from '../src/storage/database.js';

const base = '/documents/doc_demo/comments';
const thread = (body = 'Why a loop here?') => ({ anchor: '{"start":{},"end":{}}', quotedText: 'print("Hello")', body });

/** doc_demo: demo owns, grace edits, linus views. Outsider becomes a commenter. */
async function withCommenter(t: Parameters<typeof fixture>[0], enableCollabStub = false) {
  const ctx = fixture(t, enableCollabStub);
  await ctx.as().post('/documents/doc_demo/collaborators').send({ email: 'outsider@example.com', role: 'commenter' }).expect(200);
  return ctx;
}

test('commenter is a shareable role that reads but cannot edit, version or run', async t => {
  const { as } = await withCommenter(t, true);
  const doc = await as('outsider').get('/documents/doc_demo').expect(200);
  assert.equal(doc.body.role, 'commenter');
  await as('outsider').get('/documents/doc_demo/versions').expect(200);
  await as('outsider').put('/dev/documents/doc_demo/content').send({ content: 'x' }).expect(403);
  await as('outsider').post('/dev/documents/doc_demo/versions').send({ content: 'x', label: 'v' }).expect(403);
  await as('outsider').post('/dev/documents/doc_demo/runs').send({ code: 'print(1)' }).expect(403);
});

test('viewers cannot see or write comments; outsiders get 404', async t => {
  const { as } = await withCommenter(t);
  await as('linus').get(base).expect(403);
  await as('linus').post(base).send(thread()).expect(403);
  await as('outsider').get(base).expect(200);
  const { as: as2 } = fixture(t);
  await as2('outsider').get(base).expect(404);
});

test('owner, editor and commenter start threads and reply; the server sets author and time', async t => {
  const { as } = await withCommenter(t);
  const created = await as('outsider').post(base).send({ ...thread(), authorId: 'forged' }).expect(400);
  assert.equal(created.body.error.code, 'INVALID_INPUT');
  const t1 = (await as('outsider').post(base).send(thread()).expect(201)).body;
  assert.equal(t1.authorId, 'u_outsider@example.com');
  assert.equal(t1.authorName, 'Outsider');
  assert.equal(t1.quotedText, 'print("Hello")');
  assert.ok(Date.parse(t1.createdAt));
  assert.deepEqual(t1.replies, []);
  assert.equal(t1.resolvedAt, null);
  await as('grace').post(`${base}/${t1.threadId}/replies`).send({ body: 'It is faster.' }).expect(201);
  const after = (await as().post(`${base}/${t1.threadId}/replies`).send({ body: 'Agreed.' }).expect(201)).body;
  assert.deepEqual(after.replies.map((r: { authorName: string; body: string }) => [r.authorName, r.body]), [['Grace', 'It is faster.'], ['Demo User', 'Agreed.']]);
  assert.ok(after.replies[0].replyId);
  const list = (await as('grace').get(base).expect(200)).body;
  assert.equal(list.length, 1);
  assert.equal(list[0].replies.length, 2);
});

test('validation: body 1 to 1000 characters, anchor and quote required, unknown thread 404', async t => {
  const { as } = await withCommenter(t);
  await as().post(base).send(thread('')).expect(400);
  await as().post(base).send(thread('   ')).expect(400);
  await as().post(base).send(thread('x'.repeat(1001))).expect(400);
  await as().post(base).send(thread('x'.repeat(1000))).expect(201);
  await as().post(base).send({ body: 'no anchor' }).expect(400);
  await as().post(`${base}/thread_missing/replies`).send({ body: 'hi' }).expect(404);
});

test('only the author edits a comment or reply; nothing can be deleted', async t => {
  const { as } = await withCommenter(t);
  const t1 = (await as().post(base).send(thread()).expect(201)).body;
  const withReply = (await as('outsider').post(`${base}/${t1.threadId}/replies`).send({ body: 'first' }).expect(201)).body;
  const replyId = withReply.replies[0].replyId;

  await as('grace').put(`${base}/${t1.threadId}`).send({ body: 'hijack' }).expect(403);
  const edited = (await as().put(`${base}/${t1.threadId}`).send({ body: 'Why a while loop?' }).expect(200)).body;
  assert.equal(edited.body, 'Why a while loop?');
  assert.ok(edited.editedAt);

  await as().put(`${base}/${t1.threadId}/replies/${replyId}`).send({ body: 'hijack' }).expect(403);
  const replyEdited = (await as('outsider').put(`${base}/${t1.threadId}/replies/${replyId}`).send({ body: 'second' }).expect(200)).body;
  assert.equal(replyEdited.replies[0].body, 'second');
  assert.ok(replyEdited.replies[0].editedAt);

  await as().delete(`${base}/${t1.threadId}`).expect(404);
  await as().delete(`${base}/${t1.threadId}/replies/${replyId}`).expect(404);
});

test('a thread holds at most 50 replies', async t => {
  const { as } = await withCommenter(t);
  const t1 = (await as().post(base).send(thread()).expect(201)).body;
  for (let i = 0; i < 50; i++) await as().post(`${base}/${t1.threadId}/replies`).send({ body: `r${i}` }).expect(201);
  const full = await as().post(`${base}/${t1.threadId}/replies`).send({ body: 'one too many' }).expect(409);
  assert.equal(full.body.error.code, 'THREAD_FULL');
});

test('commenters, editors and owner resolve and reopen whole threads; resolve sets a 30 day expiry', async t => {
  const { as } = await withCommenter(t);
  const t1 = (await as().post(base).send(thread()).expect(201)).body;
  await as('linus').post(`${base}/${t1.threadId}/resolve`).expect(403);
  const resolved = (await as('outsider').post(`${base}/${t1.threadId}/resolve`).expect(200)).body;
  assert.ok(resolved.resolvedAt);
  assert.equal(resolved.resolvedBy, 'u_outsider@example.com');
  assert.equal(resolved.resolvedByName, 'Outsider');
  const days = (resolved.expiresAt * 1000 - Date.parse(resolved.resolvedAt)) / 86_400_000;
  assert.ok(Math.abs(days - 30) < 0.01, `expiresAt should be 30 days after resolve, got ${days}`);

  const blocked = await as('grace').post(`${base}/${t1.threadId}/replies`).send({ body: 'late' }).expect(409);
  assert.equal(blocked.body.error.code, 'THREAD_RESOLVED');

  const reopened = (await as('grace').post(`${base}/${t1.threadId}/reopen`).expect(200)).body;
  assert.equal(reopened.resolvedAt, null);
  assert.equal(reopened.resolvedBy, null);
  assert.equal(reopened.expiresAt, null);
});

test('expired resolved threads are gone and cannot be reopened', async t => {
  const { as, db } = await withCommenter(t);
  const t1 = (await as().post(base).send(thread()).expect(201)).body;
  await as().post(`${base}/${t1.threadId}/resolve`).expect(200);
  db.prepare('UPDATE comment_threads SET expiresAt = ? WHERE threadId = ?').run(Math.floor(Date.now() / 1000) - 1, t1.threadId);
  assert.equal((await as().get(base).expect(200)).body.length, 0);
  await as().post(`${base}/${t1.threadId}/reopen`).expect(404);
});

test('version filter: only threads and replies that existed when the version was saved, resolve state as of then', async t => {
  const { as, db } = await withCommenter(t);
  const at = (iso: string) => iso;
  db.prepare("UPDATE versions SET createdAt = ? WHERE versionId = 'version_demo'").run(at('2026-12-10T12:00:00.000Z'));

  const before = (await as().post(base).send(thread('before')).expect(201)).body;
  const after = (await as().post(base).send(thread('after')).expect(201)).body;
  await as('grace').post(`${base}/${before.threadId}/replies`).send({ body: 'early reply' }).expect(201);
  await as('grace').post(`${base}/${before.threadId}/replies`).send({ body: 'late reply' }).expect(201);
  await as().post(`${base}/${before.threadId}/resolve`).expect(200);

  db.prepare('UPDATE comment_threads SET createdAt = ? WHERE threadId = ?').run('2026-12-10T10:00:00.000Z', before.threadId);
  db.prepare('UPDATE comment_threads SET createdAt = ? WHERE threadId = ?').run('2026-12-10T13:00:00.000Z', after.threadId);
  db.prepare(`UPDATE comment_threads SET replies = json_set(replies, '$[0].createdAt', ?, '$[1].createdAt', ?),
    resolvedAt = ? WHERE threadId = ?`).run('2026-12-10T11:00:00.000Z', '2026-12-10T14:00:00.000Z', '2026-12-10T15:00:00.000Z', before.threadId);

  const live = (await as().get(base).expect(200)).body;
  assert.equal(live.length, 2);

  const old = (await as().get(`${base}?versionId=version_demo`).expect(200)).body;
  assert.deepEqual(old.map((x: { body: string }) => x.body), ['before']);
  assert.deepEqual(old[0].replies.map((r: { body: string }) => r.body), ['early reply']);
  assert.equal(old[0].resolvedAt, null, 'resolved after the version, so open at that time');

  await as().get(`${base}?versionId=version_missing`).expect(404);
});

test('deleting a document deletes its comment threads', async t => {
  const { as, db } = await withCommenter(t);
  await as().post(base).send(thread()).expect(201);
  await as().delete('/documents/doc_demo').expect(204);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM comment_threads').get() as { n: number }).n, 0);
});

test('a version 1 database upgrades to the latest version and keeps its members', t => {
  const file = join(mkdtempSync(join(tmpdir(), 'ccproject-migrate-')), 'v1.sqlite');
  const v1 = new DatabaseSync(file);
  v1.exec(`
    CREATE TABLE users (userId TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, confirmed INTEGER NOT NULL DEFAULT 1) STRICT;
    CREATE TABLE documents (documentId TEXT PRIMARY KEY, title TEXT NOT NULL, language TEXT NOT NULL DEFAULT 'python',
      ownerId TEXT NOT NULL REFERENCES users(userId), createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL) STRICT;
    CREATE TABLE document_members (documentId TEXT NOT NULL REFERENCES documents(documentId) ON DELETE CASCADE,
      userId TEXT NOT NULL REFERENCES users(userId), role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
      PRIMARY KEY (documentId, userId)) STRICT;
    CREATE TABLE runs (jobId TEXT PRIMARY KEY, documentId TEXT NOT NULL REFERENCES documents(documentId) ON DELETE CASCADE,
      requestedBy TEXT NOT NULL REFERENCES users(userId), language TEXT NOT NULL DEFAULT 'python' CHECK (language = 'python'),
      status TEXT NOT NULL, stdout TEXT, stderr TEXT, exitCode INTEGER, error TEXT, createdAt TEXT NOT NULL,
      startedAt TEXT, finishedAt TEXT, taskArn TEXT, ttl INTEGER) STRICT;
    INSERT INTO users VALUES ('u1', 'a@x.com', 'A', 1), ('u2', 'b@x.com', 'B', 1);
    INSERT INTO documents VALUES ('d1', 't.py', 'python', 'u1', 'now', 'now');
    INSERT INTO document_members VALUES ('d1', 'u2', 'viewer');
    PRAGMA user_version = 1;`);
  v1.close();

  const db = openDatabase(file);
  t.after(() => db.close());
  assert.equal((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, SCHEMA_VERSION);
  assert.deepEqual({ ...db.prepare('SELECT * FROM document_members').get() }, { documentId: 'd1', userId: 'u2', role: 'viewer' });
  db.prepare("UPDATE document_members SET role = 'commenter'").run();
  assert.throws(() => db.prepare("UPDATE document_members SET role = 'admin'").run());
  db.prepare('SELECT * FROM comment_threads').all();
});
