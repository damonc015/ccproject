// AWS storage: DynamoDB tables and the documents bucket, as in "Application data contract" (schemas/SCHEMAS.md, D-39).
import {
  BatchGetCommand, BatchWriteCommand, DeleteCommand, GetCommand, PutCommand, QueryCommand, TransactWriteCommand,
  type QueryCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import type { AccessRequest, Collaborator, DocumentView, PendingRequest, Role, RunView, Store, Thread, User, VersionMeta } from './store.js';

type Sender = { send(command: any): Promise<any> };
type Item = Record<string, any>;

export interface DynamoTables {
  users: string; documents: string; members: string; versions: string; commentThreads: string; runs: string; accessRequests: string;
}
export interface DynamoOptions {
  /** DynamoDBDocumentClient. */
  db: Sender;
  /** S3Client. */
  s3: Sender;
  tables: DynamoTables;
  bucket: string;
}

/** Same rule as the collaboration server: ids that can safely form S3 keys. */
const ID = /^[A-Za-z0-9_-]{1,128}$/;
/** TransactWriteItems holds at most 100 items: the document plus 99 members. */
const MEMBERS_IN_TRANSACTION = 99;
const THREAD_UPDATE_ATTEMPTS = 10;

const conditionFailed = (error: unknown) => (error as Error).name === 'ConditionalCheckFailedException';
const user = ({ userId, email, name }: Item): User => ({ userId, email, name });
const live = (thread: Item, nowSeconds: number) => thread.expiresAt == null || thread.expiresAt > nowSeconds;
const toThread = ({ revision: _revision, ...thread }: Item) => thread as Thread;
const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class DynamoStore implements Store {
  constructor(private o: DynamoOptions) {}

  async ensureUser(newUser: User) {
    try {
      await this.o.db.send(new PutCommand({ TableName: this.o.tables.users, Item: user(newUser), ConditionExpression: 'attribute_not_exists(userId)' }));
    } catch (error) {
      if (!conditionFailed(error)) throw error;
    }
  }

  async getUser(userId: string) {
    const { Item } = await this.o.db.send(new GetCommand({ TableName: this.o.tables.users, Key: { userId } }));
    return Item ? user(Item) : null;
  }

  async findUserByEmail(email: string) {
    const [found] = await this.query({
      TableName: this.o.tables.users, IndexName: 'email-index',
      KeyConditionExpression: 'email = :email', ExpressionAttributeValues: { ':email': email },
    });
    return found ? user(found) : null;
  }

  async listDocuments(userId: string) {
    const memberships = await this.query({
      TableName: this.o.tables.members, IndexName: 'user-index',
      KeyConditionExpression: 'userId = :userId', ExpressionAttributeValues: { ':userId': userId },
    });
    const roles = new Map<string, Role>(memberships.map((m) => [m.documentId, m.role]));
    // A deleted document's leftover member items (beyond one transaction) find no document and drop out here.
    const docs = await this.batchGet(this.o.tables.documents, memberships.map(({ documentId }) => ({ documentId })));
    const names = await this.names(docs.flatMap((d) => [d.ownerId, d.lastEditedBy]));
    return docs
      .map((d) => this.view(d, roles.get(d.documentId) ?? null, names) as DocumentView & { role: Role })
      .sort((a, b) => byString(b.updatedAt, a.updatedAt) || byString(a.documentId, b.documentId));
  }

  async getDocument(documentId: string, userId: string) {
    const [{ Item: doc }, { Item: member }] = await Promise.all([
      this.o.db.send(new GetCommand({ TableName: this.o.tables.documents, Key: { documentId }, ConsistentRead: true })),
      this.o.db.send(new GetCommand({ TableName: this.o.tables.members, Key: { documentId, userId }, ConsistentRead: true })),
    ]);
    if (!doc) return null;
    return this.view(doc, member?.role ?? null, await this.names([doc.ownerId, doc.lastEditedBy]));
  }

  /** The owner gets a member item too, so every role check is one read (D-39). */
  async createDocument({ documentId, title, language, ownerId, createdAt }: Parameters<Store['createDocument']>[0]) {
    await this.o.db.send(new TransactWriteCommand({
      TransactItems: [
        { Put: {
          TableName: this.o.tables.documents,
          Item: { documentId, title, language, ownerId, createdAt, updatedAt: createdAt },
          ConditionExpression: 'attribute_not_exists(documentId)',
        } },
        { Put: { TableName: this.o.tables.members, Item: { documentId, userId: ownerId, role: 'owner' } } },
      ],
    }));
  }

  /**
   * D-33: the document and its members go in one transaction, so access ends at once for everyone; the
   * purge Lambda (LF5) removes versions, runs and threads from the table stream. D-31: then the S3 prefix.
   */
  async deleteDocument(documentId: string) {
    const members = await this.query({
      TableName: this.o.tables.members, ConsistentRead: true, ProjectionExpression: 'documentId, userId',
      KeyConditionExpression: 'documentId = :documentId', ExpressionAttributeValues: { ':documentId': documentId },
    });
    const deleteMember = ({ userId }: Item) => ({ Delete: { TableName: this.o.tables.members, Key: { documentId, userId } } });
    await this.o.db.send(new TransactWriteCommand({
      TransactItems: [
        { Delete: { TableName: this.o.tables.documents, Key: { documentId } } },
        ...members.slice(0, MEMBERS_IN_TRANSACTION).map(deleteMember),
      ],
    }));
    await this.batchDelete(this.o.tables.members, members.slice(MEMBERS_IN_TRANSACTION).map(({ userId }) => ({ documentId, userId })));
    try {
      await this.deletePrefix(documentId);
    } catch (error) {
      // The document is already gone; the collaboration server deletes the prefix again after its tombstone (D-31).
      console.error(`S3 cleanup failed for ${documentId}; the collaboration server retries it:`, error);
    }
  }

  /**
   * LF5 (D-33): after the document item is gone, removes its versions, comment threads, runs and access
   * requests (D-46). Safe to
   * repeat, because stream records can be delivered more than once.
   */
  async purgeDocument(documentId: string) {
    const byDocument = { KeyConditionExpression: 'documentId = :documentId', ExpressionAttributeValues: { ':documentId': documentId } };
    const [versions, threads, runs, requests] = await Promise.all([
      this.query({ TableName: this.o.tables.versions, ProjectionExpression: 'versionId', ...byDocument }),
      this.query({ TableName: this.o.tables.commentThreads, ProjectionExpression: 'threadId', ...byDocument }),
      this.query({ TableName: this.o.tables.runs, IndexName: 'document-index', ProjectionExpression: 'jobId', ...byDocument }),
      this.query({ TableName: this.o.tables.accessRequests, ProjectionExpression: 'userId', ...byDocument }),
    ]);
    await Promise.all([
      this.batchDelete(this.o.tables.versions, versions.map(({ versionId }) => ({ documentId, versionId }))),
      this.batchDelete(this.o.tables.commentThreads, threads.map(({ threadId }) => ({ documentId, threadId }))),
      this.batchDelete(this.o.tables.runs, runs.map(({ jobId }) => ({ jobId }))),
      this.batchDelete(this.o.tables.accessRequests, requests.map(({ userId }) => ({ documentId, userId }))),
    ]);
  }

  async collaborators(documentId: string) {
    const members = await this.query({
      TableName: this.o.tables.members, ConsistentRead: true,
      KeyConditionExpression: 'documentId = :documentId', ExpressionAttributeValues: { ':documentId': documentId },
    });
    const users = await this.batchGet(this.o.tables.users, members.map(({ userId }) => ({ userId })));
    const byId = new Map(users.map((u) => [u.userId, user(u)]));
    return members
      .filter((m) => byId.has(m.userId))
      .map((m): Collaborator => ({ ...byId.get(m.userId)!, role: m.role }))
      .sort((a, b) => byString(a.name, b.name) || byString(a.userId, b.userId));
  }

  async setMember(documentId: string, userId: string, role: Exclude<Role, 'owner'>) {
    await this.o.db.send(new PutCommand({ TableName: this.o.tables.members, Item: { documentId, userId, role } }));
  }

  async removeMember(documentId: string, userId: string) {
    await this.o.db.send(new DeleteCommand({ TableName: this.o.tables.members, Key: { documentId, userId } }));
  }

  async listVersions(documentId: string) {
    const items = await this.query({
      TableName: this.o.tables.versions,
      KeyConditionExpression: 'documentId = :documentId', ExpressionAttributeValues: { ':documentId': documentId },
    });
    return items
      .map(({ versionId, label, createdByName, createdAt }): VersionMeta => ({ versionId, documentId, label, createdByName, createdAt }))
      .sort((a, b) => byString(b.createdAt, a.createdAt) || byString(b.versionId, a.versionId));
  }

  async versionContent(documentId: string, versionId: string) {
    if (!(await this.versionCreatedAt(documentId, versionId))) return null;
    try {
      const { Body } = await this.o.s3.send(new GetObjectCommand({ Bucket: this.o.bucket, Key: `documents/${documentId}/versions/${versionId}.txt` }));
      return (await Body.transformToString()) as string;
    } catch (error) {
      if ((error as Error).name === 'NoSuchKey') return null;
      throw error;
    }
  }

  async versionCreatedAt(documentId: string, versionId: string) {
    if (!ID.test(documentId) || !ID.test(versionId)) return null;
    const { Item } = await this.o.db.send(new GetCommand({ TableName: this.o.tables.versions, Key: { documentId, versionId } }));
    return (Item?.createdAt as string | undefined) ?? null;
  }

  async getRun(documentId: string, jobId: string): Promise<RunView | null> {
    const { Item } = await this.o.db.send(new GetCommand({ TableName: this.o.tables.runs, Key: { jobId }, ConsistentRead: true }));
    if (!Item || Item.documentId !== documentId) return null;
    return {
      jobId, status: Item.status, stdout: Item.stdout ?? '', stderr: Item.stderr ?? '', exitCode: Item.exitCode ?? null,
      error: Item.error ?? '', startedAt: Item.startedAt ?? null, finishedAt: Item.finishedAt ?? null,
    };
  }

  async getAccessRequest(documentId: string, userId: string) {
    const { Item } = await this.o.db.send(new GetCommand({ TableName: this.o.tables.accessRequests, Key: { documentId, userId }, ConsistentRead: true }));
    return (Item as AccessRequest | undefined) ?? null;
  }

  async putAccessRequest(request: AccessRequest) {
    await this.o.db.send(new PutCommand({ TableName: this.o.tables.accessRequests, Item: request }));
  }

  async deleteAccessRequest(documentId: string, userId: string) {
    await this.o.db.send(new DeleteCommand({ TableName: this.o.tables.accessRequests, Key: { documentId, userId } }));
  }

  async listAccessRequests(documentId: string, nowSeconds: number) {
    const items = (await this.query({
      TableName: this.o.tables.accessRequests, ConsistentRead: true,
      KeyConditionExpression: 'documentId = :documentId', ExpressionAttributeValues: { ':documentId': documentId },
    })).filter((r) => r.status === 'pending' && r.expiresAt > nowSeconds); // TTL deletes lazily
    const users = new Map((await this.batchGet(this.o.tables.users, items.map(({ userId }) => ({ userId })))).map((u) => [u.userId, u]));
    return items
      .filter((r) => users.has(r.userId))
      .map((r): PendingRequest => ({ userId: r.userId, email: users.get(r.userId)!.email, name: users.get(r.userId)!.name, message: r.message, createdAt: r.createdAt }))
      .sort((a, b) => byString(a.createdAt, b.createdAt) || byString(a.userId, b.userId));
  }

  async listThreads(documentId: string, nowSeconds: number) {
    const items = await this.query({
      TableName: this.o.tables.commentThreads,
      KeyConditionExpression: 'documentId = :documentId', ExpressionAttributeValues: { ':documentId': documentId },
    });
    // TTL deletes lazily (up to days late), so expired threads are filtered here too.
    return items
      .filter((t) => live(t, nowSeconds))
      .map(toThread)
      .sort((a, b) => byString(a.createdAt, b.createdAt) || byString(a.threadId, b.threadId));
  }

  async getThread(documentId: string, threadId: string, nowSeconds: number) {
    const { Item } = await this.o.db.send(new GetCommand({ TableName: this.o.tables.commentThreads, Key: { documentId, threadId }, ConsistentRead: true }));
    return Item && live(Item, nowSeconds) ? toThread(Item) : null;
  }

  async createThread(thread: Thread) {
    await this.o.db.send(new PutCommand({
      TableName: this.o.tables.commentThreads, Item: { ...thread, revision: 0 }, ConditionExpression: 'attribute_not_exists(threadId)',
    }));
  }

  /** Optimistic concurrency: the write only succeeds if nobody changed the thread since it was read; else retry. */
  async updateThread(documentId: string, threadId: string, nowSeconds: number, change: (thread: Thread) => void) {
    for (let attempt = 1; ; attempt++) {
      const { Item } = await this.o.db.send(new GetCommand({ TableName: this.o.tables.commentThreads, Key: { documentId, threadId }, ConsistentRead: true }));
      if (!Item || !live(Item, nowSeconds)) return null;
      const thread = toThread(Item);
      change(thread);
      try {
        await this.o.db.send(new PutCommand({
          TableName: this.o.tables.commentThreads,
          Item: { ...thread, revision: Item.revision + 1 },
          ConditionExpression: 'revision = :revision',
          ExpressionAttributeValues: { ':revision': Item.revision },
        }));
        return thread;
      } catch (error) {
        if (!conditionFailed(error)) throw error;
        if (attempt >= THREAD_UPDATE_ATTEMPTS) throw new Error(`Comment thread ${threadId} is busy; try again.`);
        await sleep(Math.random() * 20 * attempt);
      }
    }
  }

  private view(doc: Item, role: Role | null, names: Map<string, string>): DocumentView {
    return {
      documentId: doc.documentId, title: doc.title, language: doc.language, ownerId: doc.ownerId,
      ownerName: names.get(doc.ownerId) ?? '', lastEditedByName: doc.lastEditedBy ? names.get(doc.lastEditedBy) ?? null : null,
      role, createdAt: doc.createdAt, updatedAt: doc.updatedAt,
    };
  }

  private async names(userIds: Array<string | undefined>) {
    const users = await this.batchGet(this.o.tables.users, [...new Set(userIds.filter(Boolean))].map((userId) => ({ userId })));
    return new Map(users.map((u) => [u.userId as string, u.name as string]));
  }

  private async query(input: QueryCommandInput) {
    const items: Item[] = [];
    let ExclusiveStartKey: Item | undefined;
    do {
      const page = await this.o.db.send(new QueryCommand({ ...input, ExclusiveStartKey }));
      items.push(...(page.Items ?? []));
      ExclusiveStartKey = page.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return items;
  }

  /** BatchGetItem in chunks of 100, retrying keys DynamoDB leaves unprocessed under throttling. */
  private async batchGet(table: string, keys: Item[]) {
    const items: Item[] = [];
    for (let i = 0; i < keys.length; i += 100) {
      let request: Item | undefined = { [table]: { Keys: keys.slice(i, i + 100) } };
      for (let attempt = 0; request && Object.keys(request).length; attempt++) {
        if (attempt) await sleep(50 * 2 ** Math.min(attempt, 5));
        const page = await this.o.db.send(new BatchGetCommand({ RequestItems: request }));
        items.push(...(page.Responses?.[table] ?? []));
        request = page.UnprocessedKeys;
      }
    }
    return items;
  }

  private async batchDelete(table: string, keys: Item[]) {
    for (let i = 0; i < keys.length; i += 25) {
      let request: Item | undefined = { [table]: keys.slice(i, i + 25).map((Key) => ({ DeleteRequest: { Key } })) };
      for (let attempt = 0; request && Object.keys(request).length; attempt++) {
        if (attempt) await sleep(50 * 2 ** Math.min(attempt, 5));
        request = (await this.o.db.send(new BatchWriteCommand({ RequestItems: request }))).UnprocessedItems;
      }
    }
  }

  private async deletePrefix(documentId: string) {
    if (!ID.test(documentId)) throw new Error(`Invalid document id: ${JSON.stringify(documentId)}`);
    let ContinuationToken: string | undefined;
    do {
      const page = await this.o.s3.send(new ListObjectsV2Command({ Bucket: this.o.bucket, Prefix: `documents/${documentId}/`, ContinuationToken }));
      const Objects = (page.Contents ?? []).map(({ Key }: Item) => ({ Key }));
      if (Objects.length) {
        const { Errors } = await this.o.s3.send(new DeleteObjectsCommand({ Bucket: this.o.bucket, Delete: { Objects, Quiet: true } }));
        if (Errors?.length) throw new Error(`S3 delete failed for ${documentId}: ${Errors[0].Code} ${Errors[0].Key}`);
      }
      ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (ContinuationToken);
  }
}
