import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { caller } from '../auth/local.js';
import { DocumentService } from './service.js';
import { LANGUAGES } from '../storage/database.js';
import type { AccessChange } from '../access/notify.js';

const createBody = z.object({ title: z.string().trim().max(200).optional(), language: z.enum(LANGUAGES).optional() }).strict();
const shareBody = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  role: z.enum(['editor', 'commenter', 'viewer']),
}).strict();

export function documentRoutes(db: DatabaseSync, onAccessChanged: (documentId: string, change: AccessChange) => void = () => {}) {
  const router = Router();
  const docs = new DocumentService(db);
  router.get('/', (_req, res) => res.json(docs.list(caller(res).userId)));
  router.post('/', (req, res) => {
    const { title, language = 'python' } = createBody.parse(req.body);
    res.status(201).json(docs.create(title || `untitled.${language === 'javascript' ? 'js' : 'py'}`, caller(res).userId, language));
  });
  router.get('/:documentId', (req, res) => res.json(docs.get(req.params.documentId, caller(res).userId)));
  router.delete('/:documentId', (req, res) => {
    docs.delete(req.params.documentId, caller(res).userId);
    res.sendStatus(204);
    onAccessChanged(req.params.documentId, { deleted: true });
  });
  router.get('/:documentId/collaborators', (req, res) => {
    res.json(docs.collaborators(req.params.documentId, caller(res).userId));
  });
  router.post('/:documentId/collaborators', (req, res) => {
    const { email, role } = shareBody.parse(req.body);
    res.json(docs.share(req.params.documentId, caller(res).userId, email, role));
    onAccessChanged(req.params.documentId, { deleted: false });
  });
  router.delete('/:documentId/collaborators/:userId', (req, res) => {
    res.json(docs.unshare(req.params.documentId, caller(res).userId, req.params.userId));
    onAccessChanged(req.params.documentId, { deleted: false });
  });
  return router;
}
