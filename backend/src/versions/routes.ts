import { Router } from 'express';
import { caller } from '../auth/local.js';
import { VersionService } from './service.js';
import type { Store } from '../storage/store.js';

export function versionRoutes(store: Store) {
  const router = Router();
  const versions = new VersionService(store);
  router.get('/:documentId/versions', async (req, res) => {
    res.json(await versions.list(req.params.documentId, caller(res).userId));
  });
  router.get('/:documentId/versions/:versionId/content', async (req, res) => {
    res.json(await versions.preview(req.params.documentId, req.params.versionId, caller(res).userId));
  });
  return router;
}
