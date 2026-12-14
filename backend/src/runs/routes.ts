import { Router } from 'express';
import { caller } from '../auth/local.js';
import { RunService } from './service.js';
import type { Store } from '../storage/store.js';

export function runRoutes(store: Store) {
  const router = Router();
  const runs = new RunService(store);
  router.get('/:documentId/runs/:jobId', async (req, res) => {
    res.json(await runs.get(req.params.documentId, req.params.jobId, caller(res).userId));
  });
  return router;
}
