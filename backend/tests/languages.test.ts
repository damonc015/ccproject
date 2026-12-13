import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from './helpers.js';
import { openDatabase, SCHEMA_VERSION } from '../src/storage/database.js';

test('a document is Python unless created as JavaScript; the default title follows the language', async t => {
  const { as } = fixture(t);
  const py = (await as().post('/documents').send({}).expect(201)).body;
  assert.equal(py.language, 'python');
  assert.equal(py.title, 'untitled.py');
  const js = (await as().post('/documents').send({ language: 'javascript' }).expect(201)).body;
  assert.equal(js.language, 'javascript');
  assert.equal(js.title, 'untitled.js');
  const named = (await as().post('/documents').send({ title: 'app.js', language: 'javascript' }).expect(201)).body;
  assert.equal(named.title, 'app.js');
  const listed = (await as().get('/documents').expect(200)).body as { documentId: string; language: string }[];
  assert.equal(listed.find(d => d.documentId === js.documentId)?.language, 'javascript');
});

test('unsupported languages are rejected', async t => {
  const { as } = fixture(t);
  await as().post('/documents').send({ language: 'ruby' }).expect(400);
  await as().post('/documents').send({ language: 'JavaScript' }).expect(400);
  await as().post('/documents').send({ language: 1 }).expect(400);
});

test('a run records the language of its document', async t => {
  const { as, db } = fixture(t, true);
  const js = (await as().post('/documents').send({ language: 'javascript' }).expect(201)).body;
  const { jobId } = (await as().post(`/dev/documents/${js.documentId}/runs`).send({ code: 'console.log(1)' }).expect(201)).body;
  const row = db.prepare('SELECT language FROM runs WHERE jobId = ?').get(jobId) as { language: string };
  assert.equal(row.language, 'javascript');
});

test('a version 2 database upgrades to the latest version and accepts JavaScript documents and runs', t => {
  const file = join(mkdtempSync(join(tmpdir(), 'ccproject-migrate3-')), 'v2.sqlite');
  const seed = openDatabase(file);
  seed.exec(`INSERT INTO users (userId, email, name) VALUES ('u1', 'a@x.com', 'A');
    INSERT INTO documents (documentId, title, ownerId, createdAt, updatedAt) VALUES ('d1', 't.py', 'u1', 'now', 'now');
    INSERT INTO comment_threads (threadId, documentId, anchor, quotedText, authorId, authorName, body, createdAt)
      VALUES ('th1', 'd1', '{}', 'q', 'u1', 'A', 'hi', 'now');
    INSERT INTO runs (jobId, documentId, requestedBy, status, createdAt) VALUES ('j1', 'd1', 'u1', 'completed', 'now');
    PRAGMA user_version = 2;`);
  // Recreate the version 2 CHECKs so the upgrade path is exercised.
  seed.exec(`PRAGMA foreign_keys = OFF;
    CREATE TABLE documents_old AS SELECT * FROM documents; DROP TABLE documents;
    CREATE TABLE documents (documentId TEXT PRIMARY KEY, title TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'python' CHECK (language = 'python'), ownerId TEXT NOT NULL REFERENCES users(userId),
      createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL) STRICT;
    INSERT INTO documents SELECT documentId, title, language, ownerId, createdAt, updatedAt FROM documents_old; DROP TABLE documents_old;
    PRAGMA user_version = 2;`);
  seed.close();

  const db = openDatabase(file);
  t.after(() => db.close());
  assert.equal((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, SCHEMA_VERSION);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM comment_threads').get() as { n: number }).n, 1, 'comments survive');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM runs').get() as { n: number }).n, 1, 'runs survive');
  db.prepare("INSERT INTO documents (documentId, title, language, ownerId, createdAt, updatedAt) VALUES ('d2', 'a.js', 'javascript', 'u1', 'now', 'now')").run();
  db.prepare("INSERT INTO runs (jobId, documentId, requestedBy, language, status, createdAt) VALUES ('j2', 'd2', 'u1', 'javascript', 'queued', 'now')").run();
  assert.throws(() => db.prepare("UPDATE documents SET language = 'ruby' WHERE documentId = 'd2'").run());
  assert.throws(() => db.prepare("UPDATE runs SET language = 'ruby' WHERE jobId = 'j2'").run());
  db.prepare('DELETE FROM documents WHERE documentId = ?').run('d1');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM comment_threads').get() as { n: number }).n, 0, 'cascade still works');
});

test('documents record who edited them last; the gallery shows that name', async t => {
  const { as } = fixture(t, true);
  const doc = (await as().post('/documents').send({ title: 'cards.py' }).expect(201)).body;
  assert.equal(doc.lastEditedByName, null, 'nobody has edited a new document yet');
  await as().post(`/documents/${doc.documentId}/collaborators`).send({ email: 'grace@example.com', role: 'editor' }).expect(200);

  await as().put(`/dev/documents/${doc.documentId}/content`).send({ content: 'x = 1' }).expect(204);
  let listed = (await as('grace').get('/documents').expect(200)).body.find((d: { documentId: string }) => d.documentId === doc.documentId);
  assert.equal(listed.lastEditedByName, 'Demo User');

  await as('grace').put(`/dev/documents/${doc.documentId}/content`).send({ content: 'x = 2' }).expect(204);
  listed = (await as().get('/documents').expect(200)).body.find((d: { documentId: string }) => d.documentId === doc.documentId);
  assert.equal(listed.lastEditedByName, 'Grace');
  assert.equal((await as().get(`/documents/${doc.documentId}`).expect(200)).body.lastEditedByName, 'Grace');
});
