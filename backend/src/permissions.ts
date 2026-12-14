import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from './errors.js';
import { documentSelect } from './storage/sqlite-store.js';
import type { DocumentSummary, DocumentView, Role, Store } from './storage/store.js';

export type { DocumentSummary, Role } from './storage/store.js';

const rank: Record<Role, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 };

/** Missing and forbidden documents answer the same 404, so document IDs cannot be probed. */
function check(doc: DocumentView | null | undefined, minimum: Role): DocumentSummary {
  if (!doc?.role) throw new HttpError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
  if (rank[doc.role] < rank[minimum]) throw new HttpError(403, 'FORBIDDEN', `This action requires ${minimum} access.`);
  return doc as DocumentSummary;
}

export async function requireRole(store: Store, documentId: string, userId: string, minimum: Role = 'viewer') {
  return check(await store.getDocument(documentId, userId), minimum);
}

/** Synchronous variant for the local-only /dev routes, which run inside SQLite transactions. */
export function requireRoleSqlite(db: DatabaseSync, documentId: string, userId: string, minimum: Role = 'viewer') {
  return check(db.prepare(`${documentSelect} WHERE d.documentId = ?`).get(userId, userId, documentId) as DocumentView | undefined, minimum);
}
