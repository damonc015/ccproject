import { HttpError } from '../errors.js';
import { requireRole } from '../permissions.js';
import type { Store } from '../storage/store.js';

export class VersionService {
  constructor(private store: Store) {}

  async list(documentId: string, userId: string) {
    await requireRole(this.store, documentId, userId);
    return this.store.listVersions(documentId);
  }

  async preview(documentId: string, versionId: string, userId: string) {
    await requireRole(this.store, documentId, userId);
    const content = await this.store.versionContent(documentId, versionId);
    if (content === null) throw new HttpError(404, 'VERSION_NOT_FOUND', 'Version not found.');
    return { content };
  }
}
