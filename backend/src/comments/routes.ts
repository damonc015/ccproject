import { Router } from 'express';
import { z } from 'zod';
import { caller } from '../auth/local.js';
import { CommentService } from './service.js';
import type { Store } from '../storage/store.js';

const body = z.string().trim().min(1).max(1000);
const textBody = z.object({ body }).strict();
const threadBody = z.object({
  anchor: z.string().min(2).max(2000),
  quotedText: z.string().max(2000),
  body,
}).strict();
const listQuery = z.object({ versionId: z.string().optional() });

export function commentRoutes(store: Store) {
  const router = Router();
  const comments = new CommentService(store);
  router.get('/:documentId/comments', async (req, res) => {
    const { versionId } = listQuery.parse(req.query);
    res.json(await comments.list(req.params.documentId, caller(res).userId, versionId));
  });
  router.post('/:documentId/comments', async (req, res) => {
    res.status(201).json(await comments.create(req.params.documentId, caller(res), threadBody.parse(req.body)));
  });
  router.put('/:documentId/comments/:threadId', async (req, res) => {
    res.json(await comments.editThread(req.params.documentId, req.params.threadId, caller(res).userId, textBody.parse(req.body).body));
  });
  router.post('/:documentId/comments/:threadId/replies', async (req, res) => {
    res.status(201).json(await comments.reply(req.params.documentId, req.params.threadId, caller(res), textBody.parse(req.body).body));
  });
  router.put('/:documentId/comments/:threadId/replies/:replyId', async (req, res) => {
    const { documentId, threadId, replyId } = req.params;
    res.json(await comments.editReply(documentId, threadId, replyId, caller(res).userId, textBody.parse(req.body).body));
  });
  router.post('/:documentId/comments/:threadId/resolve', async (req, res) => {
    res.json(await comments.resolve(req.params.documentId, req.params.threadId, caller(res)));
  });
  router.post('/:documentId/comments/:threadId/reopen', async (req, res) => {
    res.json(await comments.reopen(req.params.documentId, req.params.threadId, caller(res).userId));
  });
  return router;
}
