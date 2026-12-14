// AWS adapter: Cognito JWT at connect, roles and metadata in DynamoDB, Yjs state and texts in S3,
// runs through SQS. Names and keys follow "Application data contract" in schemas/SCHEMAS.md (D-39).
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3';
import { DeleteMessageCommand, ReceiveMessageCommand, SendMessageCommand } from '@aws-sdk/client-sqs';
import { BackendError, DOCUMENT_ID, type Backend, type Caller, type Role, type VersionMeta } from './server.js';

type Sender = { send(command: any, options?: { abortSignal?: AbortSignal }): Promise<any> };

export interface AwsOptions {
  /** CognitoJwtVerifier for ID tokens in production. */
  verifier: { verify(token: string): Promise<{ sub: string; name?: unknown }> };
  /** DynamoDBDocumentClient, S3Client, SQSClient. */
  db: Sender;
  s3: Sender;
  sqs: Sender;
  tables: { documents: string; members: string; versions: string; runs: string };
  bucket: string;
  runQueueUrl: string;
  now?: () => Date;
}

const ROLES: readonly Role[] = ['owner', 'editor', 'commenter', 'viewer'];
/** D-35: a job still queued or running this long after creation was lost and no longer blocks. */
const STALE_RUN_MS = 5 * 60_000;
const RUN_TIMEOUT_SEC = 10;

export class AwsBackend implements Backend {
  /** D-35: last job per user and document. ponytail: in memory, so a restart allows one extra run. */
  private lastJob = new Map<string, string>();
  private now: () => Date;

  constructor(private opts: AwsOptions) {
    this.now = opts.now ?? (() => new Date());
  }

  /** D-29: the token is verified once, here; later checks use `roleOf` with the user id. */
  async authorize(token: string, documentId: string) {
    let claims: Awaited<ReturnType<AwsOptions['verifier']['verify']>>;
    try {
      claims = await this.opts.verifier.verify(token);
    } catch {
      return null;
    }
    const caller: Caller = { userId: claims.sub, token, ...(typeof claims.name === 'string' ? { name: claims.name } : {}) };
    const role = await this.roleOf(caller, documentId);
    return role ? { caller, role } : null;
  }

  async roleOf(caller: Caller, documentId: string) {
    // Strongly consistent: a re-check right after the API's commit must see the new role.
    const { Item } = await this.opts.db.send(new GetCommand({
      TableName: this.opts.tables.members, Key: { documentId, userId: caller.userId }, ConsistentRead: true,
    }));
    return ROLES.includes(Item?.role) ? (Item!.role as Role) : null;
  }

  async loadState(documentId: string, _caller?: Caller) {
    try {
      const { Body } = await this.opts.s3.send(new GetObjectCommand({ Bucket: this.opts.bucket, Key: this.key(documentId, 'state.bin') }));
      return await Body.transformToByteArray() as Uint8Array;
    } catch (error) {
      if ((error as Error).name === 'NoSuchKey') return null;
      throw error;
    }
  }

  async saveState(documentId: string, state: Uint8Array, text: string, caller?: Caller) {
    await Promise.all([
      this.putObject(this.key(documentId, 'state.bin'), state, 'application/octet-stream'),
      this.putObject(this.key(documentId, 'content.txt'), text, 'text/plain; charset=utf-8'),
    ]);
    if (!caller) return;
    try {
      await this.opts.db.send(new UpdateCommand({
        TableName: this.opts.tables.documents,
        Key: { documentId },
        UpdateExpression: 'SET updatedAt = :updatedAt, lastEditedBy = :lastEditedBy',
        ConditionExpression: 'attribute_exists(documentId)', // never recreate a deleted document's item
        ExpressionAttributeValues: { ':updatedAt': this.now().toISOString(), ':lastEditedBy': caller.userId },
      }));
    } catch (error) {
      if ((error as Error).name !== 'ConditionalCheckFailedException') throw error;
    }
  }

  async deleteState(documentId: string) {
    const prefix = this.key(documentId, '');
    let token: string | undefined;
    do {
      const page = await this.opts.s3.send(new ListObjectsV2Command({ Bucket: this.opts.bucket, Prefix: prefix, ContinuationToken: token }));
      const objects = (page.Contents ?? []).map(({ Key }: { Key: string }) => ({ Key }));
      if (objects.length) {
        const { Errors } = await this.opts.s3.send(new DeleteObjectsCommand({ Bucket: this.opts.bucket, Delete: { Objects: objects, Quiet: true } }));
        if (Errors?.length) throw new Error(`S3 delete failed for ${documentId}: ${Errors[0].Code} ${Errors[0].Key}`);
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }

  async createVersion(documentId: string, caller: Caller, label: string, text: string) {
    const meta: VersionMeta = {
      versionId: `version_${randomUUID()}`, documentId, label: label || 'Untitled version',
      createdByName: caller.name ?? caller.userId, createdAt: this.now().toISOString(),
    };
    // Text first: a version item never points at missing text.
    await this.putObject(this.key(documentId, `versions/${meta.versionId}.txt`), text, 'text/plain; charset=utf-8');
    await this.opts.db.send(new PutCommand({ TableName: this.opts.tables.versions, Item: { ...meta, createdBy: caller.userId } }));
    return meta;
  }

  async versionText(documentId: string, _caller: Caller, versionId: string) {
    const notFound = new BackendError('VERSION_NOT_FOUND', 'Version not found.');
    if (!DOCUMENT_ID.test(versionId)) throw notFound;
    const { Item } = await this.opts.db.send(new GetCommand({ TableName: this.opts.tables.versions, Key: { documentId, versionId } }));
    if (!Item) throw notFound;
    const { Body } = await this.opts.s3.send(new GetObjectCommand({ Bucket: this.opts.bucket, Key: this.key(documentId, `versions/${versionId}.txt`) }));
    return await Body.transformToString() as string;
  }

  async enqueueRun(documentId: string, caller: Caller, code: string) {
    const { db, tables } = this.opts;
    const slot = `${caller.userId}|${documentId}`;
    const previous = this.lastJob.get(slot);
    if (previous) {
      const { Item } = await db.send(new GetCommand({ TableName: tables.runs, Key: { jobId: previous }, ConsistentRead: true }));
      const active = Item && (Item.status === 'queued' || Item.status === 'running')
        && this.now().getTime() - Date.parse(Item.createdAt) < STALE_RUN_MS;
      if (active) throw new BackendError('RUN_IN_PROGRESS', 'A run is already in progress.');
    }
    const { Item: doc } = await db.send(new GetCommand({ TableName: tables.documents, Key: { documentId } }));
    if (!doc) throw new BackendError('DOCUMENT_NOT_FOUND', 'Document not found.');

    const jobId = randomUUID();
    const job = { jobId, documentId, requestedBy: caller.userId, language: doc.language, code, status: 'queued', createdAt: this.now().toISOString() };
    // D-34: the code travels in the item; the message only says the job is ready.
    await db.send(new PutCommand({ TableName: tables.runs, Item: job, ConditionExpression: 'attribute_not_exists(jobId)' }));
    try {
      await this.opts.sqs.send(new SendMessageCommand({
        QueueUrl: this.opts.runQueueUrl,
        MessageBody: JSON.stringify({ jobId, documentId, requestedBy: caller.userId, language: doc.language, timeoutSec: RUN_TIMEOUT_SEC }),
      }));
    } catch (error) {
      await db.send(new UpdateCommand({
        TableName: tables.runs,
        Key: { jobId },
        UpdateExpression: 'SET #status = :status, #error = :error, finishedAt = :finishedAt',
        ExpressionAttributeNames: { '#status': 'status', '#error': 'error' },
        ExpressionAttributeValues: { ':status': 'failed', ':error': 'DISPATCH_FAILED', ':finishedAt': this.now().toISOString() },
      })).catch((markError: unknown) => console.error(`could not mark job ${jobId} failed:`, markError));
      throw error;
    }
    this.lastJob.set(slot, jobId);
    return jobId;
  }

  private key(documentId: string, name: string) {
    if (!DOCUMENT_ID.test(documentId)) throw new Error(`Invalid document id: ${JSON.stringify(documentId)}`);
    return `documents/${documentId}/${name}`;
  }

  private putObject(Key: string, Body: Uint8Array | string, ContentType: string) {
    return this.opts.s3.send(new PutObjectCommand({ Bucket: this.opts.bucket, Key, Body, ContentType }));
  }
}

export interface PollOptions {
  sqs: Sender;
  queueUrl: string;
  onChange(documentId: string, deleted: boolean): Promise<void>;
  signal: AbortSignal;
  /** Pause after a failed receive. */
  retryMs?: number;
}

/**
 * D-30: long-polls the access-change queue until `signal` aborts. An event is deleted only after it was
 * handled; a failed one returns after the visibility timeout (and to the queue's DLQ if it keeps failing).
 */
export async function pollAccessChanges({ sqs, queueUrl, onChange, signal, retryMs = 5000 }: PollOptions) {
  while (!signal.aborted) {
    let messages: Array<{ Body?: string; ReceiptHandle?: string }>;
    try {
      ({ Messages: messages = [] } = await sqs.send(
        new ReceiveMessageCommand({ QueueUrl: queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 20 }), { abortSignal: signal }));
    } catch (error) {
      if (signal.aborted) return;
      console.error('access-change receive failed:', error);
      await sleep(retryMs, undefined, { signal }).catch(() => {});
      continue;
    }
    for (const message of messages) {
      const event = parseAccessChange(message.Body);
      try {
        if (event) await onChange(event.documentId, event.deleted);
        else console.error('dropping malformed access-change event:', message.Body);
        await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: message.ReceiptHandle }));
      } catch (error) {
        console.error('access-change event failed, SQS will redeliver it:', error);
      }
    }
  }
}

function parseAccessChange(body: string | undefined) {
  try {
    const { documentId, deleted } = JSON.parse(body ?? '');
    return typeof documentId === 'string' && DOCUMENT_ID.test(documentId) ? { documentId, deleted: deleted === true } : null;
  } catch {
    return null;
  }
}
