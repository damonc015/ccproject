import { Router } from 'express';
import { z } from 'zod';
import { caller } from '../auth/local.js';
import { HttpError } from '../errors.js';
import { requireRole } from '../permissions.js';
import type { Store } from '../storage/store.js';
import type { AccessChanged } from './notify.js';

const requestBody = z.object({ message: z.string().trim().max(300).optional() }).strict();
const approveBody = z.object({ role: z.enum(['editor', 'commenter', 'viewer']) }).strict();
const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRY_SECONDS = 30 * 24 * 60 * 60;

/**
 * D-46: someone without access asks from the shared link; only the owner sees and decides. A request always
 * answers 202, whether or not the document exists, so it reveals nothing (missing and forbidden stay one 404).
 */
export function accessRequestRoutes(store: Store, onAccessChanged: AccessChanged = () => {}) {
  const router = Router();
  const pending = async (documentId: string, userId: string) => {
    const request = await store.getAccessRequest(documentId, userId);
    if (request?.status !== 'pending') throw new HttpError(404, 'REQUEST_NOT_FOUND', 'No pending request from this person.');
    return request;
  };

  router.post('/:documentId/access-requests', async (req, res) => {
    const { message = '' } = requestBody.parse(req.body ?? {});
    const { documentId } = req.params;
    const user = caller(res);
    const doc = await store.getDocument(documentId, user.userId);
    const existing = doc && !doc.role ? await store.getAccessRequest(documentId, user.userId) : null;
    const now = Date.now();
    const blocked = existing?.status === 'pending'
      || (existing?.status === 'denied' && now - Date.parse(existing.decidedAt ?? '') < DAY_MS);
    if (doc && !doc.role && !blocked) {
      await store.putAccessRequest({
        documentId, userId: user.userId, status: 'pending', message, createdAt: new Date(now).toISOString(),
        decidedAt: null, expiresAt: Math.floor(now / 1000) + EXPIRY_SECONDS,
      });
    }
    res.status(202).json({ status: 'requested' });
  });

  router.get('/:documentId/access-requests', async (req, res) => {
    await requireRole(store, req.params.documentId, caller(res).userId, 'owner');
    res.json(await store.listAccessRequests(req.params.documentId, Math.floor(Date.now() / 1000)));
  });

  router.post('/:documentId/access-requests/:userId/approve', async (req, res) => {
    const { role } = approveBody.parse(req.body);
    const { documentId, userId } = req.params;
    await requireRole(store, documentId, caller(res).userId, 'owner');
    await pending(documentId, userId);
    await store.setMember(documentId, userId, role);
    await store.deleteAccessRequest(documentId, userId);
    await onAccessChanged(documentId, { deleted: false });
    res.json(await store.collaborators(documentId));
  });

  router.post('/:documentId/access-requests/:userId/deny', async (req, res) => {
    const { documentId, userId } = req.params;
    await requireRole(store, documentId, caller(res).userId, 'owner');
    const request = await pending(documentId, userId);
    await store.putAccessRequest({ ...request, status: 'denied', decidedAt: new Date().toISOString() });
    res.sendStatus(204);
  });
  return router;
}
