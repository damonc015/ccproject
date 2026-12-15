// Local-only routes the local collaboration server uses (document text, versions, a run stub). Never in AWS.
// Nothing here executes source code or implements real-time collaboration.
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { caller } from '../auth/local.js';
import { requireRoleSqlite as requireRole } from '../permissions.js';
import { transaction } from '../storage/database.js';

const contentBody = z.object({ content: z.string().max(100000) }).strict();
const versionBody = z.object({ content: z.string().max(100000), label: z.string().trim().max(200) }).strict();
const SIMULATED = ['NONZERO_EXIT', 'TIMEOUT', 'CODE_TOO_LARGE', 'DISPATCH_FAILED'] as const;
const runBody = z.object({ code: z.string().max(64000), simulate: z.enum(SIMULATED).optional() }).strict();

/** Demo-only failed results, shaped like the real sandbox's (see schemas/SCHEMAS.md). */
const SIMULATED_RESULT: Record<(typeof SIMULATED)[number], { exitCode: number | null; stderr: string }> = {
  NONZERO_EXIT: { exitCode: 1, stderr: 'Traceback (most recent call last):\n  File "main.py", line 1\nRuntimeError: simulated error\n' },
  TIMEOUT: { exitCode: 124, stderr: '' },
  CODE_TOO_LARGE: { exitCode: null, stderr: '' },
  DISPATCH_FAILED: { exitCode: null, stderr: '' },
};

export function devRoutes(db: DatabaseSync) {
  const router = Router();
  router.get('/documents/:documentId/content', (req, res) => {
    requireRole(db, req.params.documentId, caller(res).userId);
    res.json(db.prepare('SELECT content FROM dev_content WHERE documentId = ?').get(req.params.documentId) ?? { content: '' });
  });
  router.put('/documents/:documentId/content', (req, res) => {
    const { content } = contentBody.parse(req.body);
    transaction(db, () => {
      requireRole(db, req.params.documentId, caller(res).userId, 'editor');
      db.prepare(`INSERT INTO dev_content VALUES (?, ?)
        ON CONFLICT(documentId) DO UPDATE SET content = excluded.content`).run(req.params.documentId, content);
      db.prepare('UPDATE documents SET updatedAt = ?, lastEditedBy = ? WHERE documentId = ?')
        .run(new Date().toISOString(), caller(res).userId, req.params.documentId);
    });
    res.sendStatus(204);
  });
  router.post('/documents/:documentId/versions', (req, res) => {
    const { content, label } = versionBody.parse(req.body);
    const user = caller(res);
    requireRole(db, req.params.documentId, user.userId, 'editor');
    const version = { versionId: `version_${randomUUID()}`, documentId: req.params.documentId,
      label: label || 'Untitled version', createdByName: user.name, createdAt: new Date().toISOString() };
    db.prepare('INSERT INTO versions VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      version.versionId, version.documentId, version.label, user.userId, user.name, version.createdAt, content);
    res.status(201).json(version);
  });
  router.post('/documents/:documentId/runs', (req, res) => {
    const { simulate } = runBody.parse(req.body);
    const user = caller(res);
    const doc = requireRole(db, req.params.documentId, user.userId, 'editor');
    const jobId = randomUUID();
    const now = new Date().toISOString();
    if (simulate) {
      const { exitCode, stderr } = SIMULATED_RESULT[simulate];
      db.prepare(`INSERT INTO runs
        (jobId, documentId, requestedBy, language, status, stdout, stderr, exitCode, error, createdAt, startedAt, finishedAt)
        VALUES (?, ?, ?, ?, 'failed', '', ?, ?, ?, ?, ?, ?)`).run(
        jobId, req.params.documentId, user.userId, doc.language, stderr, exitCode, simulate, now, now, now);
    } else {
      db.prepare(`INSERT INTO runs
        (jobId, documentId, requestedBy, language, status, stdout, stderr, exitCode, error, createdAt, startedAt, finishedAt)
        VALUES (?, ?, ?, ?, 'completed', ?, '', 0, '', ?, ?, ?)`).run(
        jobId, req.params.documentId, user.userId, doc.language, '[Local fixture] No code was executed.\n', now, now, now);
    }
    res.status(201).json({ jobId });
  });
  return router;
}
