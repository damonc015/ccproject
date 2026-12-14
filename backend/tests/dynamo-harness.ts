// DynamoStore on DynamoDB Local (tables created per run, same keys as infra/lib/data-stack.ts) with an in-memory S3.
import { randomUUID } from 'node:crypto';
import { CreateTableCommand, DeleteTableCommand, DynamoDBClient, type CreateTableCommandInput } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { DynamoStore, type DynamoTables } from '../src/storage/dynamo-store.js';
import type { Store, VersionMeta } from '../src/storage/store.js';

export interface Harness {
  store: Store;
  /** Written by the collaboration server in AWS, so not part of the Store interface. */
  seedVersion(meta: VersionMeta & { createdBy: string }, content: string): Promise<void>;
  seedRun(run: { jobId: string; documentId: string; requestedBy: string; status: string; createdAt: string; stdout?: string; exitCode?: number }): Promise<void>;
  markEdited(documentId: string, userId: string, updatedAt: string): Promise<void>;
  close(): Promise<void>;
}

const named = (name: string) => Object.assign(new Error(name), { name });

/** In-memory stand-in for the S3 calls DynamoStore makes. */
export class FakeS3 {
  objects = new Map<string, string>();
  async send(command: { constructor: { name: string }; input: any }) {
    const { name } = command.constructor;
    const input = command.input;
    if (name === 'PutObjectCommand') { this.objects.set(input.Key, String(input.Body)); return {}; }
    if (name === 'GetObjectCommand') {
      const text = this.objects.get(input.Key);
      if (text === undefined) throw named('NoSuchKey');
      return { Body: { transformToString: async () => text } };
    }
    if (name === 'ListObjectsV2Command') {
      const keys = [...this.objects.keys()].filter((k) => k.startsWith(input.Prefix)).sort();
      return { Contents: keys.map((Key) => ({ Key })), IsTruncated: false };
    }
    if (name === 'DeleteObjectsCommand') {
      for (const { Key } of input.Delete.Objects) this.objects.delete(Key);
      return { Errors: [] };
    }
    throw new Error(`FakeS3: unexpected ${name}`);
  }
}

const S = 'S' as const;
const key = (hash: string, range?: string) => ({
  KeySchema: [{ AttributeName: hash, KeyType: 'HASH' as const }, ...(range ? [{ AttributeName: range, KeyType: 'RANGE' as const }] : [])],
});
const gsi = (IndexName: string, hash: string, range?: string) => ({ IndexName, ...key(hash, range), Projection: { ProjectionType: 'ALL' as const } });

export async function dynamoHarness(endpoint: string, s3 = new FakeS3()): Promise<Harness & { countRuns(documentId: string): Promise<number> }> {
  const raw = new DynamoDBClient({ endpoint, region: 'us-east-1', credentials: { accessKeyId: 'local', secretAccessKey: 'local' } });
  const db = DynamoDBDocumentClient.from(raw);
  const prefix = `t${randomUUID().slice(0, 8)}_`;
  const tables: DynamoTables = {
    users: `${prefix}Users`, documents: `${prefix}Documents`, members: `${prefix}Members`,
    versions: `${prefix}Versions`, commentThreads: `${prefix}CommentThreads`, runs: `${prefix}RunStatus`,
    accessRequests: `${prefix}AccessRequests`,
  };
  const attrs = (...names: string[]) => names.map((AttributeName) => ({ AttributeName, AttributeType: S }));
  const specs: CreateTableCommandInput[] = [
    { TableName: tables.users, ...key('userId'), AttributeDefinitions: attrs('userId', 'email'), GlobalSecondaryIndexes: [gsi('email-index', 'email')] },
    { TableName: tables.documents, ...key('documentId'), AttributeDefinitions: attrs('documentId') },
    { TableName: tables.members, ...key('documentId', 'userId'), AttributeDefinitions: attrs('documentId', 'userId'), GlobalSecondaryIndexes: [gsi('user-index', 'userId', 'documentId')] },
    { TableName: tables.versions, ...key('documentId', 'versionId'), AttributeDefinitions: attrs('documentId', 'versionId') },
    { TableName: tables.commentThreads, ...key('documentId', 'threadId'), AttributeDefinitions: attrs('documentId', 'threadId') },
    { TableName: tables.accessRequests, ...key('documentId', 'userId'), AttributeDefinitions: attrs('documentId', 'userId') },
    { TableName: tables.runs, ...key('jobId'), AttributeDefinitions: attrs('jobId', 'documentId'), GlobalSecondaryIndexes: [gsi('document-index', 'documentId')] },
  ];
  await Promise.all(specs.map((spec) => raw.send(new CreateTableCommand({ ...spec, BillingMode: 'PAY_PER_REQUEST' }))));

  return {
    store: new DynamoStore({ db, s3, tables, bucket: 'test-bucket' }),
    async seedVersion({ versionId, documentId, label, createdBy, createdByName, createdAt }, content) {
      s3.objects.set(`documents/${documentId}/versions/${versionId}.txt`, content);
      await db.send(new PutCommand({ TableName: tables.versions, Item: { documentId, versionId, label, createdBy, createdByName, createdAt } }));
    },
    async countRuns(documentId) {
      const { Count } = await db.send(new QueryCommand({
        TableName: tables.runs, IndexName: 'document-index',
        KeyConditionExpression: 'documentId = :d', ExpressionAttributeValues: { ':d': documentId }, Select: 'COUNT',
      }));
      return Count ?? 0;
    },
    async seedRun(run) {
      await db.send(new PutCommand({ TableName: tables.runs, Item: run }));
    },
    async markEdited(documentId, userId, updatedAt) {
      await db.send(new UpdateCommand({
        TableName: tables.documents, Key: { documentId },
        UpdateExpression: 'SET lastEditedBy = :u, updatedAt = :t', ExpressionAttributeValues: { ':u': userId, ':t': updatedAt },
      }));
    },
    async close() {
      await Promise.all(Object.values(tables).map((TableName) => raw.send(new DeleteTableCommand({ TableName }))));
      raw.destroy();
    },
  };
}
