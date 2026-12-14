import { HttpError } from '../errors.js';
import { requireRole } from '../permissions.js';
import type { Store } from '../storage/store.js';

export class RunService {
  constructor(private store: Store) {}

  async get(documentId: string, jobId: string, userId: string) {
    await requireRole(this.store, documentId, userId);
    const run = await this.store.getRun(documentId, jobId);
    if (!run) throw new HttpError(404, 'RUN_NOT_FOUND', 'Run not found.');
    return run;
  }
}
