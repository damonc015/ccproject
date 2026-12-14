import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { purgeHandler } from '../src/purge.js';
import { dynamoHarness } from './dynamo-harness.js';
import type { DynamoStore } from '../src/storage/dynamo-store.js';

const record = (eventName: string, documentId: string) => ({ eventName, dynamodb: { Keys: { documentId: { S: documentId } } } });

test('LF5 purges only for REMOVE stream records, and a failure propagates so the stream retries (D-33)', async () => {
  const purged: string[] = [];
  const handler = purgeHandler({ purgeDocument: async (id) => { purged.push(id); } });
  await handler({ Records: [record('INSERT', 'doc_a'), record('REMOVE', 'doc_b'), record('MODIFY', 'doc_c'), record('REMOVE', 'doc_d')] });
  assert.deepEqual(purged, ['doc_b', 'doc_d']);

  const failing = purgeHandler({ purgeDocument: async () => { throw new Error('throttled'); } });
  await assert.rejects(failing({ Records: [record('REMOVE', 'doc_b')] }), /throttled/);
});

test('purgeDocument removes the document\'s versions, runs and threads, nothing else', { skip: !process.env.DYNAMODB_ENDPOINT && 'needs DynamoDB Local (npm run test:dynamo)' }, async () => {
  const h = await dynamoHarness(process.env.DYNAMODB_ENDPOINT!);
  try {
    const store = h.store as DynamoStore;
    await store.ensureUser({ userId: 'u-ada', email: 'ada@example.com', name: 'Ada' });
    const [gone, kept] = [`doc_${randomUUID()}`, `doc_${randomUUID()}`];
    const at = '2026-12-14T10:00:00.000Z';
    for (const documentId of [gone, kept]) {
      await store.createDocument({ documentId, title: 'a.py', language: 'python', ownerId: 'u-ada', createdAt: at });
      for (let i = 0; i < 30; i++) {
        await h.seedVersion({ versionId: `version_${i}`, documentId, label: 'v', createdBy: 'u-ada', createdByName: 'Ada', createdAt: at }, 'x');
      }
      await h.seedRun({ jobId: randomUUID(), documentId, requestedBy: 'u-ada', status: 'completed', createdAt: at });
      await store.createThread({ threadId: `thread_${randomUUID()}`, documentId, anchor: 'a', quotedText: '', authorId: 'u-ada', authorName: 'Ada',
        body: 'b', createdAt: at, editedAt: null, replies: [], resolvedAt: null, resolvedBy: null, resolvedByName: null, expiresAt: null });
    }
    await store.putAccessRequest({ documentId: gone, userId: 'u-x', status: 'pending', message: '', createdAt: at, decidedAt: null, expiresAt: 9e9 });
    await store.putAccessRequest({ documentId: kept, userId: 'u-x', status: 'pending', message: '', createdAt: at, decidedAt: null, expiresAt: 9e9 });
    await store.deleteDocument(gone);
    await store.purgeDocument(gone);
    await store.purgeDocument(gone); // stream retries must be safe
    assert.deepEqual(await store.listVersions(gone), []);
    assert.deepEqual(await store.listThreads(gone, 0), []);
    assert.equal((await store.listVersions(kept)).length, 30);
    assert.equal((await store.listThreads(kept, 0)).length, 1);
    assert.equal(await h.countRuns(gone), 0);
    assert.equal(await h.countRuns(kept), 1);
    assert.equal(await store.getAccessRequest(gone, 'u-x'), null);
    assert.ok(await store.getAccessRequest(kept, 'u-x'));
  } finally {
    await h.close();
  }
});
