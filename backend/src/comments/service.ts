import { randomUUID } from 'node:crypto';
import type { Caller } from '../auth/local.js';
import { HttpError } from '../errors.js';
import { requireRole } from '../permissions.js';
import type { Store, Thread } from '../storage/store.js';

export type { Reply, Thread } from '../storage/store.js';

export const MAX_REPLIES = 50;
const RESOLVED_TTL_SECONDS = 30 * 24 * 60 * 60;
const nowSeconds = () => Math.floor(Date.now() / 1000);
const notFound = () => new HttpError(404, 'THREAD_NOT_FOUND', 'Comment thread not found.');

/**
 * Comment threads. Viewers cannot see comments; commenters and up can read, write, resolve and reopen.
 * Only authors edit their text. Nothing is deleted except by the 30 day expiry after resolve.
 */
export class CommentService {
  constructor(private store: Store) {}

  async list(documentId: string, userId: string, versionId?: string): Promise<Thread[]> {
    await requireRole(this.store, documentId, userId, 'commenter');
    const threads = await this.store.listThreads(documentId, nowSeconds());
    if (!versionId) return threads;

    const at = await this.store.versionCreatedAt(documentId, versionId);
    if (!at) throw new HttpError(404, 'VERSION_NOT_FOUND', 'Version not found.');
    // Server-assigned ISO timestamps compare correctly as strings.
    return threads
      .filter((t) => t.createdAt <= at)
      .map((t) => ({
        ...t,
        replies: t.replies.filter((r) => r.createdAt <= at),
        ...(t.resolvedAt && t.resolvedAt > at ? { resolvedAt: null, resolvedBy: null, resolvedByName: null, expiresAt: null } : {}),
      }));
  }

  async create(documentId: string, user: Caller, input: { anchor: string; quotedText: string; body: string }): Promise<Thread> {
    await requireRole(this.store, documentId, user.userId, 'commenter');
    const thread: Thread = {
      threadId: `thread_${randomUUID()}`, documentId, anchor: input.anchor, quotedText: input.quotedText,
      authorId: user.userId, authorName: user.name, body: input.body, createdAt: new Date().toISOString(), editedAt: null,
      replies: [], resolvedAt: null, resolvedBy: null, resolvedByName: null, expiresAt: null,
    };
    await this.store.createThread(thread);
    const saved = await this.store.getThread(documentId, thread.threadId, nowSeconds());
    if (!saved) throw notFound();
    return saved;
  }

  reply(documentId: string, threadId: string, user: Caller, body: string) {
    return this.update(documentId, threadId, user.userId, (t) => {
      if (t.resolvedAt) throw new HttpError(409, 'THREAD_RESOLVED', 'Reopen the thread to reply.');
      if (t.replies.length >= MAX_REPLIES) {
        throw new HttpError(409, 'THREAD_FULL', `This thread has reached ${MAX_REPLIES} replies. Resolve it and start a new thread.`);
      }
      t.replies.push({ replyId: `reply_${randomUUID()}`, authorId: user.userId, authorName: user.name, body, createdAt: new Date().toISOString(), editedAt: null });
    });
  }

  editThread(documentId: string, threadId: string, userId: string, body: string) {
    return this.update(documentId, threadId, userId, (t) => {
      if (t.authorId !== userId) throw new HttpError(403, 'FORBIDDEN', 'Only the author can edit this comment.');
      t.body = body;
      t.editedAt = new Date().toISOString();
    });
  }

  editReply(documentId: string, threadId: string, replyId: string, userId: string, body: string) {
    return this.update(documentId, threadId, userId, (t) => {
      const reply = t.replies.find((r) => r.replyId === replyId);
      if (!reply) throw new HttpError(404, 'REPLY_NOT_FOUND', 'Reply not found.');
      if (reply.authorId !== userId) throw new HttpError(403, 'FORBIDDEN', 'Only the author can edit this comment.');
      reply.body = body;
      reply.editedAt = new Date().toISOString();
    });
  }

  resolve(documentId: string, threadId: string, user: Caller) {
    return this.update(documentId, threadId, user.userId, (t) => {
      if (t.resolvedAt) return;
      const now = Date.now();
      t.resolvedAt = new Date(now).toISOString();
      t.resolvedBy = user.userId;
      t.resolvedByName = user.name;
      t.expiresAt = Math.floor(now / 1000) + RESOLVED_TTL_SECONDS;
    });
  }

  reopen(documentId: string, threadId: string, userId: string) {
    return this.update(documentId, threadId, userId, (t) => {
      t.resolvedAt = t.resolvedBy = t.resolvedByName = null;
      t.expiresAt = null;
    });
  }

  private async update(documentId: string, threadId: string, userId: string, change: (t: Thread) => void): Promise<Thread> {
    await requireRole(this.store, documentId, userId, 'commenter');
    const thread = await this.store.updateThread(documentId, threadId, nowSeconds(), change);
    if (!thread) throw notFound();
    return thread;
  }
}
