import { Router } from 'express';
import { z } from 'zod';
import { caller } from '../auth/local.js';
import { DocumentService } from './service.js';
import { LANGUAGES } from '../storage/database.js';
import type { Store } from '../storage/store.js';
import type { AccessChanged } from '../access/notify.js';

const createBody = z.object({ title: z.string().trim().max(200).optional(), language: z.enum(LANGUAGES).optional() }).strict();
const shareBody = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  role: z.enum(['editor', 'commenter', 'viewer']),
}).strict();

/** Access changes are announced before responding: in Lambda, work left after the response may never run. */
export function documentRoutes(store: Store, onAccessChanged: AccessChanged = () => {}) {
  const router = Router();
  const docs = new DocumentService(store);
  router.get('/', async (_req, res) => { res.json(await docs.list(caller(res).userId)); });
  router.post('/', async (req, res) => {
    const { title, language = 'python' } = createBody.parse(req.body);
    res.status(201).json(await docs.create(title || `untitled.${language === 'javascript' ? 'js' : 'py'}`, caller(res).userId, language));
  });
  router.get('/:documentId', async (req, res) => { res.json(await docs.get(req.params.documentId, caller(res).userId)); });
  router.delete('/:documentId', async (req, res) => {
    await docs.delete(req.params.documentId, caller(res).userId);
    await onAccessChanged(req.params.documentId, { deleted: true });
    res.sendStatus(204);
  });
  router.get('/:documentId/collaborators', async (req, res) => {
    res.json(await docs.collaborators(req.params.documentId, caller(res).userId));
  });
  router.post('/:documentId/collaborators', async (req, res) => {
    const { email, role } = shareBody.parse(req.body);
    const collaborators = await docs.share(req.params.documentId, caller(res).userId, email, role);
    await onAccessChanged(req.params.documentId, { deleted: false });
    res.json(collaborators);
  });
  router.delete('/:documentId/collaborators/:userId', async (req, res) => {
    const collaborators = await docs.unshare(req.params.documentId, caller(res).userId, req.params.userId);
    await onAccessChanged(req.params.documentId, { deleted: false });
    res.json(collaborators);
  });
  return router;
}
