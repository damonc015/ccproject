import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Caller } from '../auth/local.js';
import { HttpError } from '../errors.js';
import { requireRole } from '../permissions.js';
import { transaction } from '../storage/database.js';

export const MAX_REPLIES = 50;
const RESOLVED_TTL_SECONDS = 30 * 24 * 60 * 60;

export interface Reply { replyId: string; authorId: string; authorName: string; body: string; createdAt: string; editedAt: string | null }
export interface Thread {
  threadId: string; documentId: string; anchor: string; quotedText: string;
  authorId: string; authorName: string; body: string; createdAt: string; editedAt: string | null;
  replies: Reply[];
  resolvedAt: string | null; resolvedBy: string | null; resolvedByName: string | null;
  /** Epoch seconds, like a DynamoDB TTL attribute. Set on resolve, cleared on reopen. */
  expiresAt: number | null;
}
type Row = Omit<Thread, 'replies'> & { replies: string };

const parse = (row: Row): Thread => ({ ...row, replies: JSON.parse(row.replies) as Reply[] });
const nowSeconds = () => Math.floor(Date.now() / 1000);
/** Expired threads count as gone even before the purge runs (DynamoDB TTL deletes lazily too). */
const LIVE = '(expiresAt IS NULL OR expiresAt > ?)';

/**
 * Comment threads. Viewers cannot see comments; commenters and up can read, write, resolve and reopen.
 * Only authors edit their text. Nothing is deleted except by the 30 day expiry after resolve.
 */
export class CommentService {
  constructor(private db: DatabaseSync) {}

  list(documentId: string, userId: string, versionId?: string): Thread[] {
    requireRole(this.db, documentId, userId, 'commenter');
    // ponytail: purge on read stands in for DynamoDB TTL locally.
    this.db.prepare('DELETE FROM comment_threads WHERE documentId = ? AND expiresAt <= ?').run(documentId, nowSeconds());
    const threads = (this.db.prepare(`SELECT * FROM comment_threads WHERE documentId = ? AND ${LIVE} ORDER BY createdAt, threadId`)
      .all(documentId, nowSeconds()) as unknown as Row[]).map(parse);
    if (!versionId) return threads;

    const version = this.db.prepare('SELECT createdAt FROM versions WHERE versionId = ? AND documentId = ?')
      .get(versionId, documentId) as { createdAt: string } | undefined;
    if (!version) throw new HttpError(404, 'VERSION_NOT_FOUND', 'Version not found.');
    // Server-assigned ISO timestamps compare correctly as strings.
    const at = version.createdAt;
    return threads
      .filter((t) => t.createdAt <= at)
      .map((t) => ({
        ...t,
        replies: t.replies.filter((r) => r.createdAt <= at),
        ...(t.resolvedAt && t.resolvedAt > at ? { resolvedAt: null, resolvedBy: null, resolvedByName: null, expiresAt: null } : {}),
      }));
  }

  create(documentId: string, user: Caller, input: { anchor: string; quotedText: string; body: string }): Thread {
    requireRole(this.db, documentId, user.userId, 'commenter');
    const threadId = `thread_${randomUUID()}`;
    this.db.prepare(`INSERT INTO comment_threads (threadId, documentId, anchor, quotedText, authorId, authorName, body, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(threadId, documentId, input.anchor, input.quotedText, user.userId, user.name, input.body, new Date().toISOString());
    return this.get(documentId, threadId);
  }

  reply(documentId: string, threadId: string, user: Caller, body: string): Thread {
    return this.update(documentId, threadId, user.userId, (t) => {
      if (t.resolvedAt) throw new HttpError(409, 'THREAD_RESOLVED', 'Reopen the thread to reply.');
      if (t.replies.length >= MAX_REPLIES) {
        throw new HttpError(409, 'THREAD_FULL', `This thread has reached ${MAX_REPLIES} replies. Resolve it and start a new thread.`);
      }
      t.replies.push({ replyId: `reply_${randomUUID()}`, authorId: user.userId, authorName: user.name, body, createdAt: new Date().toISOString(), editedAt: null });
    });
  }

  editThread(documentId: string, threadId: string, userId: string, body: string): Thread {
    return this.update(documentId, threadId, userId, (t) => {
      if (t.authorId !== userId) throw new HttpError(403, 'FORBIDDEN', 'Only the author can edit this comment.');
      t.body = body;
      t.editedAt = new Date().toISOString();
    });
  }

  editReply(documentId: string, threadId: string, replyId: string, userId: string, body: string): Thread {
    return this.update(documentId, threadId, userId, (t) => {
      const reply = t.replies.find((r) => r.replyId === replyId);
      if (!reply) throw new HttpError(404, 'REPLY_NOT_FOUND', 'Reply not found.');
      if (reply.authorId !== userId) throw new HttpError(403, 'FORBIDDEN', 'Only the author can edit this comment.');
      reply.body = body;
      reply.editedAt = new Date().toISOString();
    });
  }

  resolve(documentId: string, threadId: string, user: Caller): Thread {
    return this.update(documentId, threadId, user.userId, (t) => {
      if (t.resolvedAt) return;
      const now = Date.now();
      t.resolvedAt = new Date(now).toISOString();
      t.resolvedBy = user.userId;
      t.resolvedByName = user.name;
      t.expiresAt = Math.floor(now / 1000) + RESOLVED_TTL_SECONDS;
    });
  }

  reopen(documentId: string, threadId: string, userId: string): Thread {
    return this.update(documentId, threadId, userId, (t) => {
      t.resolvedAt = t.resolvedBy = t.resolvedByName = null;
      t.expiresAt = null;
    });
  }

  private get(documentId: string, threadId: string): Thread {
    const row = this.db.prepare(`SELECT * FROM comment_threads WHERE threadId = ? AND documentId = ? AND ${LIVE}`)
      .get(threadId, documentId, nowSeconds()) as Row | undefined;
    if (!row) throw new HttpError(404, 'THREAD_NOT_FOUND', 'Comment thread not found.');
    return parse(row);
  }

  /** Read-modify-write inside one transaction; SQLite serializes writers, so concurrent replies cannot be lost. */
  private update(documentId: string, threadId: string, userId: string, change: (t: Thread) => void): Thread {
    return transaction(this.db, () => {
      requireRole(this.db, documentId, userId, 'commenter');
      const thread = this.get(documentId, threadId);
      change(thread);
      this.db.prepare(`UPDATE comment_threads SET body = ?, editedAt = ?, replies = ?, resolvedAt = ?, resolvedBy = ?,
        resolvedByName = ?, expiresAt = ? WHERE threadId = ?`)
        .run(thread.body, thread.editedAt, JSON.stringify(thread.replies), thread.resolvedAt, thread.resolvedBy,
          thread.resolvedByName, thread.expiresAt, threadId);
      return thread;
    });
  }
}
