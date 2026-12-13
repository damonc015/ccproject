import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { caller } from '../auth/local.js';
import { CommentService } from './service.js';

const body = z.string().trim().min(1).max(1000);
const textBody = z.object({ body }).strict();
const threadBody = z.object({
  anchor: z.string().min(2).max(2000),
  quotedText: z.string().max(2000),
  body,
}).strict();
const listQuery = z.object({ versionId: z.string().optional() });

export function commentRoutes(db: DatabaseSync) {
  const router = Router();
  const comments = new CommentService(db);
  router.get('/:documentId/comments', (req, res) => {
    const { versionId } = listQuery.parse(req.query);
    res.json(comments.list(req.params.documentId, caller(res).userId, versionId));
  });
  router.post('/:documentId/comments', (req, res) => {
    res.status(201).json(comments.create(req.params.documentId, caller(res), threadBody.parse(req.body)));
  });
  router.put('/:documentId/comments/:threadId', (req, res) => {
    res.json(comments.editThread(req.params.documentId, req.params.threadId, caller(res).userId, textBody.parse(req.body).body));
  });
  router.post('/:documentId/comments/:threadId/replies', (req, res) => {
    res.status(201).json(comments.reply(req.params.documentId, req.params.threadId, caller(res), textBody.parse(req.body).body));
  });
  router.put('/:documentId/comments/:threadId/replies/:replyId', (req, res) => {
    const { documentId, threadId, replyId } = req.params;
    res.json(comments.editReply(documentId, threadId, replyId, caller(res).userId, textBody.parse(req.body).body));
  });
  router.post('/:documentId/comments/:threadId/resolve', (req, res) => {
    res.json(comments.resolve(req.params.documentId, req.params.threadId, caller(res)));
  });
  router.post('/:documentId/comments/:threadId/reopen', (req, res) => {
    res.json(comments.reopen(req.params.documentId, req.params.threadId, caller(res).userId));
  });
  return router;
}
