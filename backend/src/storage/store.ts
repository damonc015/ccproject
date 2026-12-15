// Data access used by the services. SqliteStore (local) and DynamoStore (AWS) implement it; routes, role checks
// and validation are shared. Contract for AWS: "Application data contract" in schemas/SCHEMAS.md (D-39).
import type { Language } from './database.js';

export type Role = 'owner' | 'editor' | 'commenter' | 'viewer';
export interface User { userId: string; email: string; name: string }

export interface DocumentSummary {
  documentId: string;
  title: string;
  language: Language;
  ownerId: string;
  ownerName: string;
  /** Display name of whoever saved the latest edit; null until the first edit. */
  lastEditedByName: string | null;
  role: Role;
  createdAt: string;
  updatedAt: string;
}
/** A document as one user sees it: `role` is null when they have no access. */
export type DocumentView = Omit<DocumentSummary, 'role'> & { role: Role | null };

export interface Collaborator { userId: string; email: string; name: string; role: Role }
export interface VersionMeta { versionId: string; documentId: string; label: string; createdByName: string; createdAt: string }
export interface RunView {
  jobId: string; status: string; stdout: string; stderr: string;
  exitCode: number | null; error: string; startedAt: string | null; finishedAt: string | null;
}

export interface Reply { replyId: string; authorId: string; authorName: string; body: string; createdAt: string; editedAt: string | null }
export interface Thread {
  threadId: string; documentId: string; anchor: string; quotedText: string;
  authorId: string; authorName: string; body: string; createdAt: string; editedAt: string | null;
  replies: Reply[];
  resolvedAt: string | null; resolvedBy: string | null; resolvedByName: string | null;
  /** Epoch seconds, like a DynamoDB TTL attribute. Set on resolve, cleared on reopen. */
  expiresAt: number | null;
}

/** D-46: a request to join a document from its shared link. `expiresAt` is epoch seconds (DynamoDB TTL). */
export interface AccessRequest {
  documentId: string; userId: string; status: 'pending' | 'denied'; message: string;
  createdAt: string; decidedAt: string | null; expiresAt: number;
}
export interface PendingRequest { userId: string; email: string; name: string; message: string; createdAt: string }

export interface Store {
  /** Creates the user's row if missing (D-37: on first API call); never overwrites an existing one. */
  ensureUser(user: User): Promise<void>;
  getUser(userId: string): Promise<User | null>;
  findUserByEmail(email: string): Promise<User | null>;

  /** Documents the user owns or is a member of, most recently updated first. */
  listDocuments(userId: string): Promise<DocumentSummary[]>;
  /** Null when the document does not exist. */
  getDocument(documentId: string, userId: string): Promise<DocumentView | null>;
  /** Creates the document with `ownerId` as its owner. */
  createDocument(doc: { documentId: string; title: string; language: Language; ownerId: string; createdAt: string }): Promise<void>;
  /** Removes the document and everything stored for it (members at once; the rest may follow asynchronously). */
  deleteDocument(documentId: string): Promise<void>;

  /** Owner first is not guaranteed: sorted by name, then user id. */
  collaborators(documentId: string): Promise<Collaborator[]>;
  setMember(documentId: string, userId: string, role: Exclude<Role, 'owner'>): Promise<void>;
  removeMember(documentId: string, userId: string): Promise<void>;

  /** Newest first. */
  listVersions(documentId: string): Promise<VersionMeta[]>;
  versionContent(documentId: string, versionId: string): Promise<string | null>;
  versionCreatedAt(documentId: string, versionId: string): Promise<string | null>;

  getRun(documentId: string, jobId: string): Promise<RunView | null>;

  getAccessRequest(documentId: string, userId: string): Promise<AccessRequest | null>;
  /** Creates or replaces the person's request for the document. */
  putAccessRequest(request: AccessRequest): Promise<void>;
  deleteAccessRequest(documentId: string, userId: string): Promise<void>;
  /** Pending, unexpired requests with the requester's name and email, oldest first. */
  listAccessRequests(documentId: string, nowSeconds: number): Promise<PendingRequest[]>;

  /** Threads not yet expired at `nowSeconds`, oldest first. */
  listThreads(documentId: string, nowSeconds: number): Promise<Thread[]>;
  getThread(documentId: string, threadId: string, nowSeconds: number): Promise<Thread | null>;
  createThread(thread: Thread): Promise<void>;
  /**
   * Atomic read-modify-write of one live thread, so concurrent replies are never lost. `change` may throw to
   * abort. Returns the updated thread, or null when the thread does not exist or has expired.
   */
  updateThread(documentId: string, threadId: string, nowSeconds: number, change: (thread: Thread) => void): Promise<Thread | null>;
}
