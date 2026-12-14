// Shapes the frontend expects from the backend.
// Run fields mirror schemas/SCHEMAS.md.

export type Language = 'python' | 'javascript';

/** Demo-only run outcomes (local run stub). */
export type SimulatedRun = 'NONZERO_EXIT' | 'TIMEOUT' | 'CODE_TOO_LARGE' | 'DISPATCH_FAILED';

export type Role = 'owner' | 'editor' | 'commenter' | 'viewer';

/** Owner and editors change the code; commenters and viewers only read it. */
export const canEditCode = (role: Role) => role === 'owner' || role === 'editor';

export interface User {
  userId: string; // Cognito sub in production
  email: string;
  name: string;
}

export interface DocumentSummary {
  documentId: string;
  title: string;
  language: Language;
  ownerId: string;
  ownerName: string;
  /** Who saved the latest edit; null until the first edit. */
  lastEditedByName: string | null;
  role: Role; // the caller's role on this document
  createdAt: string;
  updatedAt: string;
}

/** D-46: a pending request to join a document, seen only by its owner. */
export interface AccessRequest {
  userId: string;
  email: string;
  name: string;
  message: string;
  createdAt: string;
}

export interface Collaborator {
  userId: string;
  email: string;
  name: string;
  role: Role;
}

export interface VersionMeta {
  versionId: string;
  documentId: string;
  label: string;
  createdByName: string;
  createdAt: string;
}

export type RunState = 'queued' | 'running' | 'completed' | 'failed';

export interface RunStatus {
  jobId: string;
  status: RunState;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  error: string; // '', NONZERO_EXIT, TIMEOUT, BAD_LANGUAGE, CODE_TOO_LARGE, DISPATCH_FAILED
  startedAt: string | null;
  finishedAt: string | null;
}

export interface CommentReply {
  replyId: string;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: string;
  editedAt: string | null;
}

/** One thread with its replies inline (one DynamoDB item per thread in production). */
export interface CommentThread {
  threadId: string;
  documentId: string;
  /** JSON of two Yjs relative positions; see collab/anchors.ts. */
  anchor: string;
  quotedText: string;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: string;
  editedAt: string | null;
  replies: CommentReply[];
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolvedByName: string | null;
  /** Epoch seconds when a resolved thread is deleted. */
  expiresAt: number | null;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface Api {
  // LF1: documents + sharing
  listDocuments(): Promise<DocumentSummary[]>;
  createDocument(title: string, language?: Language): Promise<DocumentSummary>;
  getDocument(documentId: string): Promise<DocumentSummary>;
  deleteDocument(documentId: string): Promise<void>;
  listCollaborators(documentId: string): Promise<Collaborator[]>;
  shareDocument(documentId: string, email: string, role: Role): Promise<Collaborator[]>;
  unshareDocument(documentId: string, userId: string): Promise<Collaborator[]>;
  /** Always succeeds, whether or not the document exists (D-46). */
  requestAccess(documentId: string, message: string): Promise<void>;
  listAccessRequests(documentId: string): Promise<AccessRequest[]>;
  approveAccessRequest(documentId: string, userId: string, role: Role): Promise<Collaborator[]>;
  denyAccessRequest(documentId: string, userId: string): Promise<void>;

  // LF2: versions (list + preview). Create/restore go through the collab server in production.
  listVersions(documentId: string): Promise<VersionMeta[]>;
  getVersionContent(documentId: string, versionId: string): Promise<string>;
  createVersion(documentId: string, label: string, content: string): Promise<VersionMeta>;

  // Collab server stand-ins (document state lives in S3 behind Hocuspocus in production)
  loadContent(documentId: string): Promise<string>;
  saveContent(documentId: string, content: string): Promise<void>;
  /** `simulate`: demo-only fixed outcome, recorded by the local run stub. */
  startRun(documentId: string, code: string, simulate?: SimulatedRun): Promise<{ jobId: string }>;

  // LF3: run status, polled until completed/failed
  getRun(documentId: string, jobId: string): Promise<RunStatus>;

  // Comments (HTTP API only). versionId lists the threads and replies that existed when that version was saved.
  listComments(documentId: string, versionId?: string): Promise<CommentThread[]>;
  createComment(documentId: string, input: { anchor: string; quotedText: string; body: string }): Promise<CommentThread>;
  editComment(documentId: string, threadId: string, body: string): Promise<CommentThread>;
  replyToComment(documentId: string, threadId: string, body: string): Promise<CommentThread>;
  editReply(documentId: string, threadId: string, replyId: string, body: string): Promise<CommentThread>;
  resolveComment(documentId: string, threadId: string): Promise<CommentThread>;
  reopenComment(documentId: string, threadId: string): Promise<CommentThread>;
}
