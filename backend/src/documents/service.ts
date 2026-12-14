import { randomUUID } from 'node:crypto';
import { HttpError } from '../errors.js';
import { requireRole, type Role } from '../permissions.js';
import type { Language } from '../storage/database.js';
import type { Store } from '../storage/store.js';

export class DocumentService {
  constructor(private store: Store) {}

  list(userId: string) {
    return this.store.listDocuments(userId);
  }

  get(documentId: string, userId: string) {
    return requireRole(this.store, documentId, userId);
  }

  async create(title: string, userId: string, language: Language = 'python') {
    const documentId = `doc_${randomUUID()}`;
    await this.store.createDocument({ documentId, title, language, ownerId: userId, createdAt: new Date().toISOString() });
    return this.get(documentId, userId);
  }

  /** Database first, then stored files (in the store): a failure leaves unreachable files, never a document without state. */
  async delete(documentId: string, userId: string) {
    await requireRole(this.store, documentId, userId, 'owner');
    await this.store.deleteDocument(documentId);
  }

  async collaborators(documentId: string, userId: string) {
    await requireRole(this.store, documentId, userId);
    return this.store.collaborators(documentId);
  }

  async share(documentId: string, userId: string, email: string, role: Exclude<Role, 'owner'>) {
    const doc = await requireRole(this.store, documentId, userId, 'owner');
    const target = await this.store.findUserByEmail(email);
    if (!target) throw new HttpError(404, 'USER_NOT_FOUND', 'No registered user has this email address.');
    if (target.userId === doc.ownerId) throw new HttpError(400, 'OWNER_IMMUTABLE', 'The owner already has full access.');
    await this.store.setMember(documentId, target.userId, role);
    return this.store.collaborators(documentId);
  }

  async unshare(documentId: string, userId: string, targetId: string) {
    const doc = await requireRole(this.store, documentId, userId, 'owner');
    if (targetId === doc.ownerId) throw new HttpError(400, 'OWNER_IMMUTABLE', 'The owner cannot be removed.');
    await this.store.removeMember(documentId, targetId);
    return this.store.collaborators(documentId);
  }
}
