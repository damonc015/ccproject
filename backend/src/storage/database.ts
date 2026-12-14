import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const SCHEMA_VERSION = 5;

/** Languages a document can be created in (fixed per document). Keep in sync with the v3 CHECKs below. */
export const LANGUAGES = ['python', 'javascript'] as const;
export type Language = (typeof LANGUAGES)[number];

export function openDatabase(filename = ':memory:'): DatabaseSync {
  if (filename !== ':memory:') mkdirSync(dirname(resolve(filename)), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (filename !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  if (version > SCHEMA_VERSION) {
    db.close();
    throw new Error('Database schema is newer than this application.');
  }
  if (version === 0) transaction(db, () => {
    db.exec(`
      CREATE TABLE users (
        userId TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE CHECK (email = lower(trim(email))),
        name TEXT NOT NULL,
        confirmed INTEGER NOT NULL DEFAULT 1 CHECK (confirmed IN (0, 1))
      ) STRICT;
      CREATE TABLE documents (
        documentId TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        language TEXT NOT NULL DEFAULT 'python' CHECK (language = 'python'),
        ownerId TEXT NOT NULL REFERENCES users(userId),
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      ) STRICT;
      CREATE INDEX documents_owner ON documents(ownerId);
      CREATE TABLE document_members (
        documentId TEXT NOT NULL REFERENCES documents(documentId) ON DELETE CASCADE,
        userId TEXT NOT NULL REFERENCES users(userId),
        role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
        PRIMARY KEY (documentId, userId)
      ) STRICT;
      CREATE INDEX members_user ON document_members(userId, documentId);
      CREATE TABLE versions (
        versionId TEXT PRIMARY KEY,
        documentId TEXT NOT NULL REFERENCES documents(documentId) ON DELETE CASCADE,
        label TEXT NOT NULL,
        createdBy TEXT NOT NULL REFERENCES users(userId),
        createdByName TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        content TEXT NOT NULL
      ) STRICT;
      CREATE INDEX versions_document ON versions(documentId, createdAt DESC, versionId);
      CREATE TABLE runs (
        jobId TEXT PRIMARY KEY,
        documentId TEXT NOT NULL REFERENCES documents(documentId) ON DELETE CASCADE,
        requestedBy TEXT NOT NULL REFERENCES users(userId),
        language TEXT NOT NULL DEFAULT 'python' CHECK (language = 'python'),
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
        stdout TEXT,
        stderr TEXT,
        exitCode INTEGER,
        error TEXT,
        createdAt TEXT NOT NULL,
        startedAt TEXT,
        finishedAt TEXT,
        taskArn TEXT,
        ttl INTEGER
      ) STRICT;
      CREATE INDEX runs_document ON runs(documentId);
      CREATE TABLE dev_content (
        documentId TEXT PRIMARY KEY REFERENCES documents(documentId) ON DELETE CASCADE,
        content TEXT NOT NULL
      ) STRICT;
      PRAGMA user_version = 1;
    `);
  });
  if (version < 2) transaction(db, () => {
    // v2: commenter role (SQLite cannot alter a CHECK, so the table is rebuilt) and comment threads.
    db.exec(`
      CREATE TABLE document_members_v2 (
        documentId TEXT NOT NULL REFERENCES documents(documentId) ON DELETE CASCADE,
        userId TEXT NOT NULL REFERENCES users(userId),
        role TEXT NOT NULL CHECK (role IN ('editor', 'commenter', 'viewer')),
        PRIMARY KEY (documentId, userId)
      ) STRICT;
      INSERT INTO document_members_v2 SELECT documentId, userId, role FROM document_members;
      DROP TABLE document_members;
      ALTER TABLE document_members_v2 RENAME TO document_members;
      CREATE INDEX members_user ON document_members(userId, documentId);

      -- One row per thread, replies inline as JSON: mirrors the planned one-item-per-thread DynamoDB design.
      CREATE TABLE comment_threads (
        threadId TEXT PRIMARY KEY,
        documentId TEXT NOT NULL REFERENCES documents(documentId) ON DELETE CASCADE,
        anchor TEXT NOT NULL,
        quotedText TEXT NOT NULL,
        authorId TEXT NOT NULL REFERENCES users(userId),
        authorName TEXT NOT NULL,
        body TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        editedAt TEXT,
        replies TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(replies) AND json_type(replies) = 'array'),
        resolvedAt TEXT,
        resolvedBy TEXT REFERENCES users(userId),
        resolvedByName TEXT,
        expiresAt INTEGER
      ) STRICT;
      CREATE INDEX comment_threads_document ON comment_threads(documentId, createdAt);
      PRAGMA user_version = 2;
    `);
  });
  if (version < 3) {
    // v3: JavaScript alongside Python. Rebuilding `documents` would cascade-delete every child row,
    // so foreign keys are off for the rebuild (SQLite's documented ALTER TABLE procedure) and checked after.
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      transaction(db, () => {
        db.exec(`
          CREATE TABLE documents_v3 (
            documentId TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            language TEXT NOT NULL DEFAULT 'python' CHECK (language IN ('python', 'javascript')),
            ownerId TEXT NOT NULL REFERENCES users(userId),
            createdAt TEXT NOT NULL,
            updatedAt TEXT NOT NULL
          ) STRICT;
          INSERT INTO documents_v3 SELECT documentId, title, language, ownerId, createdAt, updatedAt FROM documents;
          DROP TABLE documents;
          ALTER TABLE documents_v3 RENAME TO documents;
          CREATE INDEX documents_owner ON documents(ownerId);

          CREATE TABLE runs_v3 (
            jobId TEXT PRIMARY KEY,
            documentId TEXT NOT NULL REFERENCES documents(documentId) ON DELETE CASCADE,
            requestedBy TEXT NOT NULL REFERENCES users(userId),
            language TEXT NOT NULL DEFAULT 'python' CHECK (language IN ('python', 'javascript')),
            status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
            stdout TEXT, stderr TEXT, exitCode INTEGER, error TEXT,
            createdAt TEXT NOT NULL, startedAt TEXT, finishedAt TEXT, taskArn TEXT, ttl INTEGER
          ) STRICT;
          INSERT INTO runs_v3 SELECT jobId, documentId, requestedBy, language, status, stdout, stderr, exitCode, error,
            createdAt, startedAt, finishedAt, taskArn, ttl FROM runs;
          DROP TABLE runs;
          ALTER TABLE runs_v3 RENAME TO runs;
          CREATE INDEX runs_document ON runs(documentId);
          PRAGMA user_version = 3;
        `);
        const broken = db.prepare('PRAGMA foreign_key_check').all();
        if (broken.length) throw new Error(`Schema v3 migration broke ${broken.length} foreign keys.`);
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }
  if (version < 4) transaction(db, () => {
    // v4: who saved the latest edit (shown on gallery cards). Null until someone edits.
    db.exec(`
      ALTER TABLE documents ADD COLUMN lastEditedBy TEXT REFERENCES users(userId);
      PRAGMA user_version = 4;
    `);
  });
  if (version < 5) transaction(db, () => {
    // v5 (D-46): requests to join a document from its shared link, one per person per document.
    db.exec(`
      CREATE TABLE IF NOT EXISTS access_requests (
        documentId TEXT NOT NULL REFERENCES documents(documentId) ON DELETE CASCADE,
        userId TEXT NOT NULL REFERENCES users(userId),
        status TEXT NOT NULL CHECK (status IN ('pending', 'denied')),
        message TEXT NOT NULL DEFAULT '',
        createdAt TEXT NOT NULL,
        decidedAt TEXT,
        expiresAt INTEGER NOT NULL,
        PRIMARY KEY (documentId, userId)
      ) STRICT;
      PRAGMA user_version = 5;
    `);
  });
  return db;
}

export function transaction<T>(db: DatabaseSync, action: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
