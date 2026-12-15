// One contract, every store: the same tests run against SqliteStore and, when DYNAMODB_ENDPOINT is set
// (`npm run test:dynamo` with DynamoDB Local running), against DynamoStore.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../src/storage/database.js';
import { SqliteStore } from '../src/storage/sqlite-store.js';
import type { Store, Thread, VersionMeta } from '../src/storage/store.js';
import { dynamoHarness, type Harness } from './dynamo-harness.js';

function sqliteHarness(): Harness {
  const db = openDatabase();
  return {
    store: new SqliteStore(db),
    async seedVersion(m, content) {
      db.prepare('INSERT INTO versions VALUES (?, ?, ?, ?, ?, ?, ?)').run(m.versionId, m.documentId, m.label, m.createdBy, m.createdByName, m.createdAt, content);
    },
    async seedRun(r) {
      db.prepare(`INSERT INTO runs (jobId, documentId, requestedBy, status, stdout, exitCode, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(r.jobId, r.documentId, r.requestedBy, r.status, r.stdout ?? null, r.exitCode ?? null, r.createdAt);
    },
    async markEdited(documentId, userId, updatedAt) {
      db.prepare('UPDATE documents SET lastEditedBy = ?, updatedAt = ? WHERE documentId = ?').run(userId, updatedAt, documentId);
    },
    async close() { db.close(); },
  };
}

const harnesses: Array<[string, () => Promise<Harness>]> = [['SqliteStore', async () => sqliteHarness()]];
if (process.env.DYNAMODB_ENDPOINT) harnesses.push(['DynamoStore', () => dynamoHarness(process.env.DYNAMODB_ENDPOINT!)]);

const ada = { userId: 'u-ada', email: 'ada@example.com', name: 'Ada' };
const bob = { userId: 'u-bob', email: 'bob@example.com', name: 'Bob' };
const cy = { userId: 'u-cy', email: 'cy@example.com', name: 'Cy' };
const T0 = '2026-12-14T10:00:00.000Z';
const T1 = '2026-12-14T11:00:00.000Z';
const T2 = '2026-12-14T12:00:00.000Z';
const NOW = Math.floor(Date.parse('2026-12-14T13:00:00.000Z') / 1000);

for (const [name, make] of harnesses) {
  describe(`${name} contract`, () => {
    let h: Harness;
    let s: Store;
    const newDoc = async (ownerId = ada.userId, createdAt = T0) => {
      const documentId = `doc_${randomUUID()}`;
      await s.createDocument({ documentId, title: 'a.py', language: 'python', ownerId, createdAt });
      return documentId;
    };
    before(async () => {
      h = await make();
      s = h.store;
      for (const user of [ada, bob, cy]) await s.ensureUser(user);
    });
    after(() => h.close());

    test('users: ensureUser creates once and never overwrites; lookups by id and email', async () => {
      await s.ensureUser({ ...ada, name: 'Changed' });
      assert.deepEqual(await s.getUser('u-ada'), ada);
      assert.deepEqual(await s.findUserByEmail('bob@example.com'), bob);
      assert.equal(await s.getUser('u-nobody'), null);
      assert.equal(await s.findUserByEmail('nobody@example.com'), null);
    });

    test('documents: the creator owns it, others have no role until shared', async () => {
      const id = await newDoc();
      assert.deepEqual(await s.getDocument(id, ada.userId), {
        documentId: id, title: 'a.py', language: 'python', ownerId: ada.userId, ownerName: 'Ada',
        lastEditedByName: null, role: 'owner', createdAt: T0, updatedAt: T0,
      });
      assert.equal((await s.getDocument(id, bob.userId))?.role, null);
      assert.equal(await s.getDocument('doc_missing', ada.userId), null);
    });

    test('members: share, change role, remove; collaborators sorted by name with the owner', async () => {
      const id = await newDoc();
      await s.setMember(id, cy.userId, 'viewer');
      await s.setMember(id, bob.userId, 'viewer');
      await s.setMember(id, bob.userId, 'editor');
      assert.deepEqual(await s.collaborators(id), [
        { ...ada, role: 'owner' }, { ...bob, role: 'editor' }, { ...cy, role: 'viewer' },
      ]);
      assert.equal((await s.getDocument(id, bob.userId))?.role, 'editor');
      await s.removeMember(id, bob.userId);
      assert.equal((await s.getDocument(id, bob.userId))?.role, null);
      assert.deepEqual((await s.collaborators(id)).map((c) => c.userId), ['u-ada', 'u-cy']);
    });

    test('gallery: owned and shared documents, newest update first, with the last editor', async () => {
      const older = await newDoc(bob.userId, T0);
      const newer = await newDoc(bob.userId, T1);
      const notMine = await newDoc(bob.userId, T2);
      await s.setMember(older, cy.userId, 'commenter');
      await s.setMember(newer, cy.userId, 'viewer');
      await h.markEdited(older, ada.userId, T2);
      const list = (await s.listDocuments(cy.userId)).filter((d) => [older, newer, notMine].includes(d.documentId));
      assert.deepEqual(list.map((d) => [d.documentId, d.role, d.lastEditedByName, d.ownerName]),
        [[older, 'commenter', 'Ada', 'Bob'], [newer, 'viewer', null, 'Bob']]);
      assert.ok((await s.listDocuments(bob.userId)).some((d) => d.documentId === notMine && d.role === 'owner'));
    });

    test('delete: the document and its access disappear for everyone', async () => {
      const id = await newDoc();
      await s.setMember(id, bob.userId, 'editor');
      await s.deleteDocument(id);
      assert.equal(await s.getDocument(id, ada.userId), null);
      assert.ok(!(await s.listDocuments(bob.userId)).some((d) => d.documentId === id));
      assert.ok(!(await s.listDocuments(ada.userId)).some((d) => d.documentId === id));
    });

    test('versions: newest first, text and time by id, nothing across documents', async () => {
      const id = await newDoc();
      const other = await newDoc();
      const meta = (versionId: string, createdAt: string) => ({ versionId, documentId: id, label: versionId, createdByName: 'Ada', createdAt });
      await h.seedVersion({ ...meta('version_a', T0), createdBy: ada.userId }, 'one');
      await h.seedVersion({ ...meta('version_b', T1), createdBy: ada.userId }, 'two');
      assert.deepEqual(await s.listVersions(id), [meta('version_b', T1), meta('version_a', T0)]);
      assert.equal(await s.versionContent(id, 'version_a'), 'one');
      assert.equal(await s.versionCreatedAt(id, 'version_b'), T1);
      assert.equal(await s.versionContent(other, 'version_a'), null);
      assert.equal(await s.versionContent(id, 'version_missing'), null);
      assert.equal(await s.versionCreatedAt(id, '../x'), null);
    });

    test('runs: status by job id, only within its document, missing fields as empty values', async () => {
      const id = await newDoc();
      const jobId = randomUUID();
      await h.seedRun({ jobId, documentId: id, requestedBy: ada.userId, status: 'queued', createdAt: T0 });
      assert.deepEqual(await s.getRun(id, jobId), {
        jobId, status: 'queued', stdout: '', stderr: '', exitCode: null, error: '', startedAt: null, finishedAt: null,
      });
      assert.equal(await s.getRun(await newDoc(), jobId), null);
      assert.equal(await s.getRun(id, randomUUID()), null);
    });

    const thread = (documentId: string, createdAt: string, extra: Partial<Thread> = {}): Thread => ({
      threadId: `thread_${randomUUID()}`, documentId, anchor: 'a1', quotedText: 'q', authorId: ada.userId, authorName: 'Ada',
      body: 'hello', createdAt, editedAt: null, replies: [], resolvedAt: null, resolvedBy: null, resolvedByName: null, expiresAt: null, ...extra,
    });

    test('threads: oldest first, expired ones hidden, read back exactly', async () => {
      const id = await newDoc();
      const second = thread(id, T1);
      const first = thread(id, T0);
      const expired = thread(id, T0, { resolvedAt: T0, expiresAt: NOW - 1 });
      for (const t of [second, first, expired]) await s.createThread(t);
      assert.deepEqual(await s.listThreads(id, NOW), [first, second]);
      assert.deepEqual(await s.getThread(id, first.threadId, NOW), first);
      assert.equal(await s.getThread(id, expired.threadId, NOW), null);
      assert.equal(await s.getThread(await newDoc(), first.threadId, NOW), null);
    });

    test('updateThread applies a change, aborts on throw, and is null for a missing thread', async () => {
      const id = await newDoc();
      const t = thread(id, T0);
      await s.createThread(t);
      const updated = await s.updateThread(id, t.threadId, NOW, (x) => { x.body = 'edited'; x.editedAt = T1; });
      assert.equal(updated?.body, 'edited');
      await assert.rejects(s.updateThread(id, t.threadId, NOW, (x) => { x.body = 'lost'; throw new Error('refused'); }), /refused/);
      assert.equal((await s.getThread(id, t.threadId, NOW))?.body, 'edited');
      assert.equal(await s.updateThread(id, 'thread_missing', NOW, () => {}), null);
    });

    test('access requests: stored per person, pending ones listed with the requester, expired ones hidden (D-46)', async () => {
      const id = await newDoc();
      const pending = { documentId: id, userId: bob.userId, status: 'pending' as const, message: 'hi', createdAt: T1, decidedAt: null, expiresAt: NOW + 100 };
      await s.putAccessRequest(pending);
      await s.putAccessRequest({ ...pending, userId: cy.userId, status: 'denied', decidedAt: T2 });
      await s.ensureUser({ userId: 'u-old', email: 'old@example.com', name: 'Old' });
      await s.putAccessRequest({ ...pending, userId: 'u-old', expiresAt: NOW - 1 });
      assert.deepEqual(await s.getAccessRequest(id, bob.userId), pending);
      assert.equal((await s.getAccessRequest(id, cy.userId))?.status, 'denied');
      assert.equal(await s.getAccessRequest(id, 'u-nobody'), null);
      assert.deepEqual(await s.listAccessRequests(id, NOW), [{ userId: bob.userId, email: bob.email, name: bob.name, message: 'hi', createdAt: T1 }]);
      await s.putAccessRequest({ ...pending, message: 'changed' });
      assert.equal((await s.getAccessRequest(id, bob.userId))?.message, 'changed');
      await s.deleteAccessRequest(id, bob.userId);
      assert.equal(await s.getAccessRequest(id, bob.userId), null);
    });

    test('updateThread loses no concurrent reply', async () => {
      const id = await newDoc();
      const t = thread(id, T0);
      await s.createThread(t);
      await Promise.all(Array.from({ length: 8 }, (_, i) => s.updateThread(id, t.threadId, NOW, (x) => {
        x.replies.push({ replyId: `reply_${i}`, authorId: bob.userId, authorName: 'Bob', body: `r${i}`, createdAt: T1, editedAt: null });
      })));
      assert.equal((await s.getThread(id, t.threadId, NOW))?.replies.length, 8);
    });
  });
}
