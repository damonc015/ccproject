import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { AwsBackend, pollAccessChanges, type AwsOptions } from '../src/aws.js';
import { BackendError } from '../src/server.js';

// In-memory stand-in for the DynamoDB document client, S3 and SQS: commands are matched by class name.
const KEYS: Record<string, string[]> = {
  Documents: ['documentId'], Members: ['documentId', 'userId'], Versions: ['documentId', 'versionId'], RunStatus: ['jobId'],
};
const keyOf = (table: string, item: Record<string, unknown>) => `${table}|${KEYS[table].map((k) => item[k]).join('|')}`;
const named = (name: string, message = name) => Object.assign(new Error(message), { name });

class FakeAws {
  calls: Array<{ name: string; input: any }> = [];
  items = new Map<string, Record<string, any>>();
  objects = new Map<string, Uint8Array>();
  sent: any[] = [];
  inbox: Array<{ Body: string; ReceiptHandle: string }> = [];
  deletedMessages: string[] = [];
  failing = new Map<string, Error>();
  listPage = 2;

  client = { send: (command: any) => this.handle(command.constructor.name, command.input) };

  put(table: string, item: Record<string, any>) { this.items.set(keyOf(table, item), item); return this; }
  get(table: string, key: Record<string, any>) { return this.items.get(keyOf(table, key)); }
  names() { return this.calls.map((c) => c.name); }

  private async handle(name: string, input: any): Promise<any> {
    this.calls.push({ name, input });
    const failure = this.failing.get(name);
    if (failure) throw failure;
    switch (name) {
      case 'GetCommand': return { Item: this.get(input.TableName, input.Key) };
      case 'PutCommand': this.put(input.TableName, input.Item); return {};
      case 'UpdateCommand': {
        const item = this.get(input.TableName, input.Key);
        if (input.ConditionExpression?.includes('attribute_exists') && !item) throw named('ConditionalCheckFailedException');
        const values = Object.fromEntries(Object.entries(input.ExpressionAttributeValues ?? {}).map(([k, v]) => [k.slice(1), v]));
        this.put(input.TableName, { ...item, ...input.Key, ...values });
        return {};
      }
      case 'PutObjectCommand': {
        const body = input.Body;
        this.objects.set(input.Key, typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body));
        return {};
      }
      case 'GetObjectCommand': {
        const bytes = this.objects.get(input.Key);
        if (!bytes) throw named('NoSuchKey');
        return { Body: { transformToByteArray: async () => bytes, transformToString: async () => new TextDecoder().decode(bytes) } };
      }
      case 'ListObjectsV2Command': {
        // Like S3, the continuation token marks a position in key order, so deleting listed keys skips nothing.
        const keys = [...this.objects.keys()].filter((k) => k.startsWith(input.Prefix) && k > (input.ContinuationToken ?? '')).sort();
        const page = keys.slice(0, this.listPage);
        const more = keys.length > this.listPage;
        return { Contents: page.map((Key) => ({ Key })), IsTruncated: more, NextContinuationToken: more ? page.at(-1) : undefined };
      }
      case 'DeleteObjectsCommand':
        for (const { Key } of input.Delete.Objects) this.objects.delete(Key);
        return { Errors: [] };
      case 'SendMessageCommand': this.sent.push(JSON.parse(input.MessageBody)); return { MessageId: 'm' };
      case 'ReceiveMessageCommand': {
        const batch = this.inbox.splice(0, input.MaxNumberOfMessages ?? 1);
        if (!batch.length) await new Promise((r) => setTimeout(r, 5));
        return { Messages: batch };
      }
      case 'DeleteMessageCommand': this.deletedMessages.push(input.ReceiptHandle); return {};
    }
    throw new Error(`FakeAws: unexpected ${name}`);
  }
}

let aws: FakeAws;
let backend: AwsBackend;
let clock: Date;
const owner = { userId: 'u-owner', token: 'tok-owner', name: 'Olive Owner' };

beforeEach(() => {
  aws = new FakeAws()
    .put('Documents', { documentId: 'doc1', title: 'T', language: 'python', ownerId: 'u-owner' })
    .put('Members', { documentId: 'doc1', userId: 'u-owner', role: 'owner' })
    .put('Members', { documentId: 'doc1', userId: 'u-viewer', role: 'viewer' });
  clock = new Date('2026-12-14T12:00:00.000Z');
  const options: AwsOptions = {
    verifier: {
      async verify(token: string) {
        if (token === 'tok-owner') return { sub: 'u-owner', name: 'Olive Owner' };
        if (token === 'tok-viewer') return { sub: 'u-viewer', name: 'Vic Viewer' };
        if (token === 'tok-stranger') return { sub: 'u-stranger', name: 'Sam' };
        throw new Error('JwtExpiredError');
      },
    },
    db: aws.client, s3: aws.client, sqs: aws.client,
    tables: { documents: 'Documents', members: 'Members', versions: 'Versions', runs: 'RunStatus' },
    bucket: 'docs-bucket',
    runQueueUrl: 'https://sqs.example/RunQueue',
    now: () => clock,
  };
  backend = new AwsBackend(options);
});

test('authorize verifies the token and reads the role from Members (D-29)', async () => {
  assert.deepEqual(await backend.authorize('tok-owner', 'doc1'), { caller: owner, role: 'owner' });
  assert.equal((await backend.authorize('tok-viewer', 'doc1'))?.role, 'viewer');
  assert.deepEqual(aws.calls.at(-1), { name: 'GetCommand', input: { TableName: 'Members', Key: { documentId: 'doc1', userId: 'u-viewer' }, ConsistentRead: true } });
});

test('authorize returns null for a bad token or a user who is not a member', async () => {
  assert.equal(await backend.authorize('expired', 'doc1'), null);
  assert.equal(await backend.authorize('tok-stranger', 'doc1'), null);
});

test('authorize fails loudly when DynamoDB is down, so an outage is not read as "no access"', async () => {
  aws.failing.set('GetCommand', new Error('ServiceUnavailable'));
  await assert.rejects(backend.authorize('tok-owner', 'doc1'), /ServiceUnavailable/);
});

test('roleOf reads the role by user id without touching the (possibly expired) token', async () => {
  assert.equal(await backend.roleOf({ userId: 'u-viewer', token: 'expired' }, 'doc1'), 'viewer');
  assert.equal(await backend.roleOf({ userId: 'u-stranger', token: 'expired' }, 'doc1'), null);
});

test('a document with no saved state loads as empty (P2-F)', async () => {
  assert.equal(await backend.loadState('doc1', owner), null);
});

test('saveState writes the Yjs state and the text under the document prefix, and loadState reads it back', async () => {
  await backend.saveState('doc1', new Uint8Array([1, 2, 3]), 'x = 1');
  assert.deepEqual(aws.objects.get('documents/doc1/state.bin'), new Uint8Array([1, 2, 3]));
  assert.equal(new TextDecoder().decode(aws.objects.get('documents/doc1/content.txt')), 'x = 1');
  assert.deepEqual(await backend.loadState('doc1', owner), new Uint8Array([1, 2, 3]));
  assert.ok(!aws.names().includes('UpdateCommand'), 'no last editor without a caller');
});

test('saveState records the last editor, only on a document that still exists', async () => {
  await backend.saveState('doc1', new Uint8Array([1]), 'a', owner);
  const doc = aws.get('Documents', { documentId: 'doc1' })!;
  assert.equal(doc.lastEditedBy, 'u-owner');
  assert.equal(doc.updatedAt, clock.toISOString());
  assert.equal(doc.title, 'T', 'other fields kept');

  aws.items.delete('Documents|doc1'); // deleted meanwhile: the update must not recreate the item
  await backend.saveState('doc1', new Uint8Array([2]), 'b', owner);
  assert.equal(aws.get('Documents', { documentId: 'doc1' }), undefined);
});

test('invalid document ids never reach S3 keys', async () => {
  await assert.rejects(backend.loadState('../other', owner), /Invalid document id/);
  await assert.rejects(backend.deleteState('a/b'), /Invalid document id/);
});

test('createVersion stores the text in S3 and the metadata in Versions', async () => {
  const meta = await backend.createVersion('doc1', owner, '', 'print(1)');
  assert.match(meta.versionId, /^version_[0-9a-f-]{36}$/);
  assert.deepEqual(meta, { versionId: meta.versionId, documentId: 'doc1', label: 'Untitled version', createdByName: 'Olive Owner', createdAt: clock.toISOString() });
  assert.equal(new TextDecoder().decode(aws.objects.get(`documents/doc1/versions/${meta.versionId}.txt`)), 'print(1)');
  assert.deepEqual(aws.get('Versions', { documentId: 'doc1', versionId: meta.versionId }), { ...meta, createdBy: 'u-owner' });
  assert.equal(await backend.versionText('doc1', owner, meta.versionId), 'print(1)');
});

test('versionText refuses unknown versions and versions of another document', async () => {
  const meta = await backend.createVersion('doc1', owner, 'L', 'x');
  await assert.rejects(backend.versionText('doc1', owner, 'version_missing'), { code: 'VERSION_NOT_FOUND' });
  await assert.rejects(backend.versionText('doc2', owner, meta.versionId), { code: 'VERSION_NOT_FOUND' });
  await assert.rejects(backend.versionText('doc1', owner, '../x'), { code: 'VERSION_NOT_FOUND' });
});

test('enqueueRun writes the queued RunStatus item with the code (D-34) and sends only a small notice', async () => {
  const jobId = await backend.enqueueRun('doc1', owner, 'print(1)');
  const item = aws.get('RunStatus', { jobId })!;
  assert.deepEqual(item, { jobId, documentId: 'doc1', requestedBy: 'u-owner', language: 'python', code: 'print(1)', status: 'queued', createdAt: clock.toISOString() });
  assert.deepEqual(aws.sent, [{ jobId, documentId: 'doc1', requestedBy: 'u-owner', language: 'python', timeoutSec: 10 }]);
  assert.ok(aws.names().indexOf('PutCommand') < aws.names().indexOf('SendMessageCommand'));
});

test('one active run per user per document (D-35)', async () => {
  const first = await backend.enqueueRun('doc1', owner, 'a');
  await assert.rejects(backend.enqueueRun('doc1', owner, 'b'),
    (error: unknown) => error instanceof BackendError && error.code === 'RUN_IN_PROGRESS');
  assert.equal(aws.sent.length, 1);

  aws.put('RunStatus', { ...aws.get('RunStatus', { jobId: first }), status: 'running' });
  await assert.rejects(backend.enqueueRun('doc1', owner, 'b'), /in progress/);

  aws.put('RunStatus', { ...aws.get('RunStatus', { jobId: first }), status: 'completed' });
  const second = await backend.enqueueRun('doc1', owner, 'b');

  aws.put('Documents', { documentId: 'doc2', language: 'javascript' });
  await backend.enqueueRun('doc2', owner, 'c'); // another document is independent
  await backend.enqueueRun('doc1', { userId: 'u-viewer', token: 'x' }, 'd'); // another user too

  clock = new Date(clock.getTime() + 5 * 60_000 + 1); // still queued after 5 minutes: lost, no longer blocks
  assert.equal(aws.get('RunStatus', { jobId: second })!.status, 'queued');
  await backend.enqueueRun('doc1', owner, 'e');
});

test('a failed send marks the job failed and does not block the next run', async () => {
  aws.failing.set('SendMessageCommand', new Error('SQS down'));
  await assert.rejects(backend.enqueueRun('doc1', owner, 'a'), /SQS down/);
  const [job] = [...aws.items.values()].filter((i) => i.jobId);
  assert.equal(job.status, 'failed');
  assert.equal(job.error, 'DISPATCH_FAILED');
  aws.failing.clear();
  await backend.enqueueRun('doc1', owner, 'b');
});

test('enqueueRun fails for a document that no longer exists', async () => {
  await assert.rejects(backend.enqueueRun('gone', owner, 'a'), { code: 'DOCUMENT_NOT_FOUND' });
  assert.equal(aws.sent.length, 0);
});

test('deleteState removes every object under the prefix across pages and is safe to repeat (D-31)', async () => {
  for (const key of ['state.bin', 'content.txt', 'versions/a.txt', 'versions/b.txt', 'versions/c.txt']) {
    aws.objects.set(`documents/doc1/${key}`, new Uint8Array());
  }
  aws.objects.set('documents/doc10/state.bin', new Uint8Array());
  await backend.deleteState('doc1');
  assert.deepEqual([...aws.objects.keys()], ['documents/doc10/state.bin']);
  const before = aws.calls.length;
  await backend.deleteState('doc1');
  assert.deepEqual(aws.calls.slice(before).map((c) => c.name), ['ListObjectsV2Command']);
});

test('pollAccessChanges hands each event over and deletes it only after it was handled (D-30)', async () => {
  aws.inbox.push(
    { Body: JSON.stringify({ documentId: 'doc1', deleted: false }), ReceiptHandle: 'r1' },
    { Body: 'not json', ReceiptHandle: 'r2' },
    { Body: JSON.stringify({ documentId: 'boom', deleted: true }), ReceiptHandle: 'r3' },
    { Body: JSON.stringify({ documentId: 'doc2', deleted: true }), ReceiptHandle: 'r4' },
  );
  const seen: Array<[string, boolean]> = [];
  const controller = new AbortController();
  const done = pollAccessChanges({
    sqs: aws.client, queueUrl: 'https://sqs.example/AccessChangeQueue', signal: controller.signal, retryMs: 5,
    async onChange(documentId, deleted) {
      if (documentId === 'boom') throw new Error('handler failed');
      seen.push([documentId, deleted]);
    },
  });
  while (aws.inbox.length) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 20));
  controller.abort();
  await done;
  assert.deepEqual(seen, [['doc1', false], ['doc2', true]]);
  assert.deepEqual(aws.deletedMessages, ['r1', 'r2', 'r4'], 'a malformed event is dropped; a failed one is retried by SQS');
  assert.equal(aws.calls.find((c) => c.name === 'ReceiveMessageCommand')?.input.WaitTimeSeconds, 20);
});
