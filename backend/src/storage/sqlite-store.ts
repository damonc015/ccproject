import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './database.js';
import type { AccessRequest, Collaborator, DocumentSummary, DocumentView, PendingRequest, RunView, Store, Thread, User, VersionMeta } from './store.js';

export const documentSelect = `SELECT d.documentId, d.title, d.language, d.ownerId,
  u.name AS ownerName, e.name AS lastEditedByName, d.createdAt, d.updatedAt,
  CASE WHEN d.ownerId = ? THEN 'owner' ELSE m.role END AS role
  FROM documents d JOIN users u ON u.userId = d.ownerId
  LEFT JOIN users e ON e.userId = d.lastEditedBy
  LEFT JOIN document_members m ON m.documentId = d.documentId AND m.userId = ?`;

type ThreadRow = Omit<Thread, 'replies'> & { replies: string };
const parseThread = (row: ThreadRow): Thread => ({ ...row, replies: JSON.parse(row.replies) });
/** node:sqlite rows have a null prototype; callers get plain objects. */
const plain = <T>(row: unknown) => (row ? { ...(row as object) } : null) as T | null;
const plainAll = <T>(rows: unknown[]) => rows.map((row) => ({ ...(row as object) })) as T[];
/** Expired threads count as gone even before the purge runs (DynamoDB TTL deletes lazily too). */
const LIVE = '(expiresAt IS NULL OR expiresAt > ?)';

/** Local storage (node:sqlite). Synchronous underneath; async to match DynamoStore. */
export class SqliteStore implements Store {
  constructor(private db: DatabaseSync) {}

  async ensureUser({ userId, email, name }: User) {
    this.db.prepare('INSERT OR IGNORE INTO users (userId, email, name) VALUES (?, ?, ?)').run(userId, email, name);
  }

  async getUser(userId: string) {
    return plain<User>(this.db.prepare('SELECT userId, email, name FROM users WHERE userId = ? AND confirmed = 1').get(userId));
  }

  async findUserByEmail(email: string) {
    return plain<User>(this.db.prepare('SELECT userId, email, name FROM users WHERE email = ? AND confirmed = 1').get(email));
  }

  async listDocuments(userId: string) {
    return plainAll<DocumentSummary>(this.db.prepare(`${documentSelect} WHERE d.ownerId = ? OR m.userId IS NOT NULL
      ORDER BY d.updatedAt DESC, d.documentId ASC`).all(userId, userId, userId));
  }

  async getDocument(documentId: string, userId: string) {
    return plain<DocumentView>(this.db.prepare(`${documentSelect} WHERE d.documentId = ?`).get(userId, userId, documentId));
  }

  async createDocument({ documentId, title, language, ownerId, createdAt }: Parameters<Store['createDocument']>[0]) {
    this.db.prepare(`INSERT INTO documents (documentId, title, language, ownerId, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?)`).run(documentId, title, language, ownerId, createdAt, createdAt);
  }

  async deleteDocument(documentId: string) {
    // ON DELETE CASCADE removes members, versions, runs, threads and dev content in the same statement.
    this.db.prepare('DELETE FROM documents WHERE documentId = ?').run(documentId);
  }

  async collaborators(documentId: string) {
    return plainAll(this.db.prepare(`
      SELECT u.userId, u.email, u.name, 'owner' AS role FROM documents d
        JOIN users u ON u.userId = d.ownerId WHERE d.documentId = ?
      UNION ALL
      SELECT u.userId, u.email, u.name, m.role FROM document_members m
        JOIN users u ON u.userId = m.userId WHERE m.documentId = ?
      ORDER BY name, userId`).all(documentId, documentId)) as Collaborator[];
  }

  async setMember(documentId: string, userId: string, role: string) {
    this.db.prepare(`INSERT INTO document_members (documentId, userId, role) VALUES (?, ?, ?)
      ON CONFLICT(documentId, userId) DO UPDATE SET role = excluded.role`).run(documentId, userId, role);
  }

  async removeMember(documentId: string, userId: string) {
    this.db.prepare('DELETE FROM document_members WHERE documentId = ? AND userId = ?').run(documentId, userId);
  }

  async listVersions(documentId: string) {
    return plainAll(this.db.prepare(`SELECT versionId, documentId, label, createdByName, createdAt
      FROM versions WHERE documentId = ? ORDER BY createdAt DESC, versionId DESC`).all(documentId)) as VersionMeta[];
  }

  async versionContent(documentId: string, versionId: string) {
    const row = this.db.prepare('SELECT content FROM versions WHERE versionId = ? AND documentId = ?').get(versionId, documentId) as
      { content: string } | undefined;
    return row?.content ?? null;
  }

  async versionCreatedAt(documentId: string, versionId: string) {
    const row = this.db.prepare('SELECT createdAt FROM versions WHERE versionId = ? AND documentId = ?').get(versionId, documentId) as
      { createdAt: string } | undefined;
    return row?.createdAt ?? null;
  }

  async getRun(documentId: string, jobId: string) {
    return plain<RunView>(this.db.prepare(`SELECT jobId, status, COALESCE(stdout, '') AS stdout,
      COALESCE(stderr, '') AS stderr, exitCode, COALESCE(error, '') AS error, startedAt, finishedAt
      FROM runs WHERE jobId = ? AND documentId = ?`).get(jobId, documentId));
  }

  async getAccessRequest(documentId: string, userId: string) {
    return plain<AccessRequest>(this.db.prepare('SELECT * FROM access_requests WHERE documentId = ? AND userId = ?').get(documentId, userId));
  }

  async putAccessRequest(r: AccessRequest) {
    this.db.prepare(`INSERT INTO access_requests (documentId, userId, status, message, createdAt, decidedAt, expiresAt)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(documentId, userId) DO UPDATE SET status = excluded.status,
      message = excluded.message, createdAt = excluded.createdAt, decidedAt = excluded.decidedAt, expiresAt = excluded.expiresAt`)
      .run(r.documentId, r.userId, r.status, r.message, r.createdAt, r.decidedAt, r.expiresAt);
  }

  async deleteAccessRequest(documentId: string, userId: string) {
    this.db.prepare('DELETE FROM access_requests WHERE documentId = ? AND userId = ?').run(documentId, userId);
  }

  async listAccessRequests(documentId: string, nowSeconds: number) {
    return plainAll<PendingRequest>(this.db.prepare(`SELECT r.userId, u.email, u.name, r.message, r.createdAt
      FROM access_requests r JOIN users u ON u.userId = r.userId
      WHERE r.documentId = ? AND r.status = 'pending' AND r.expiresAt > ? ORDER BY r.createdAt, r.userId`).all(documentId, nowSeconds));
  }

  async listThreads(documentId: string, nowSeconds: number) {
    // ponytail: purge on read stands in for DynamoDB TTL locally.
    this.db.prepare('DELETE FROM comment_threads WHERE documentId = ? AND expiresAt <= ?').run(documentId, nowSeconds);
    return (this.db.prepare(`SELECT * FROM comment_threads WHERE documentId = ? AND ${LIVE} ORDER BY createdAt, threadId`)
      .all(documentId, nowSeconds) as unknown as ThreadRow[]).map(parseThread);
  }

  async getThread(documentId: string, threadId: string, nowSeconds: number) {
    const row = this.db.prepare(`SELECT * FROM comment_threads WHERE threadId = ? AND documentId = ? AND ${LIVE}`)
      .get(threadId, documentId, nowSeconds) as ThreadRow | undefined;
    return row ? parseThread(row) : null;
  }

  async createThread(t: Thread) {
    this.db.prepare(`INSERT INTO comment_threads (threadId, documentId, anchor, quotedText, authorId, authorName, body, createdAt,
      editedAt, replies, resolvedAt, resolvedBy, resolvedByName, expiresAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(t.threadId, t.documentId, t.anchor, t.quotedText, t.authorId, t.authorName, t.body, t.createdAt,
        t.editedAt, JSON.stringify(t.replies), t.resolvedAt, t.resolvedBy, t.resolvedByName, t.expiresAt);
  }

  /** One transaction; SQLite serializes writers, so concurrent replies cannot be lost. */
  async updateThread(documentId: string, threadId: string, nowSeconds: number, change: (thread: Thread) => void) {
    return transaction(this.db, () => {
      const row = this.db.prepare(`SELECT * FROM comment_threads WHERE threadId = ? AND documentId = ? AND ${LIVE}`)
        .get(threadId, documentId, nowSeconds) as ThreadRow | undefined;
      if (!row) return null;
      const thread = parseThread(row);
      change(thread);
      this.db.prepare(`UPDATE comment_threads SET body = ?, editedAt = ?, replies = ?, resolvedAt = ?, resolvedBy = ?,
        resolvedByName = ?, expiresAt = ? WHERE threadId = ?`)
        .run(thread.body, thread.editedAt, JSON.stringify(thread.replies), thread.resolvedAt, thread.resolvedBy,
          thread.resolvedByName, thread.expiresAt, threadId);
      return thread;
    });
  }
}
