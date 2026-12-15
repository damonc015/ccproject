import express, { type RequestHandler } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { localAuth } from './auth/local.js';
import { errorHandler, HttpError } from './errors.js';
import { documentRoutes } from './documents/routes.js';
import { versionRoutes } from './versions/routes.js';
import { runRoutes } from './runs/routes.js';
import { commentRoutes } from './comments/routes.js';
import { accessRequestRoutes } from './access/requests.js';
import { devRoutes } from './dev/routes.js';
import { SqliteStore } from './storage/sqlite-store.js';
import type { Store } from './storage/store.js';
import type { AccessChanged } from './access/notify.js';

/** Local: `db` (SQLite store, X-Dev-User-Id identity, optional /dev routes). AWS: `store` and `authenticate`. */
export type AppOptions = ({ db: DatabaseSync } | { store: Store; authenticate: RequestHandler }) & {
  frontendOrigins?: string[];
  enableCollabStub?: boolean;
  /** Called after an access change commits (share, role change, removal, document deletion). */
  onAccessChanged?: AccessChanged;
};

export function createApp(options: AppOptions) {
  const { frontendOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173'], enableCollabStub = false, onAccessChanged = () => {} } = options;
  const local = 'db' in options;
  const store = local ? new SqliteStore(options.db) : options.store;
  const authenticate = local ? localAuth(store) : options.authenticate;

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.vary('Origin');
    const origin = req.get('Origin');
    if (origin) {
      if (!frontendOrigins.includes(origin)) throw new HttpError(403, 'ORIGIN_DENIED', 'Origin is not allowed.');
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.set('Access-Control-Allow-Headers', local ? 'Content-Type, X-Dev-User-Id' : 'Content-Type, Authorization');
    }
    if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
    next();
  });
  app.get('/health', (_req, res) => res.json({ status: 'ok', mode: local ? 'local' : 'aws' }));
  app.use(authenticate);
  app.use(express.json({ limit: '256kb' }));
  app.use('/documents', documentRoutes(store, onAccessChanged));
  app.use('/documents', versionRoutes(store));
  app.use('/documents', runRoutes(store));
  app.use('/documents', commentRoutes(store));
  app.use('/documents', accessRequestRoutes(store, onAccessChanged));
  if (local && enableCollabStub) app.use('/dev', devRoutes(options.db));
  app.use((_req, _res) => { throw new HttpError(404, 'NOT_FOUND', 'Route not found.'); });
  app.use(errorHandler);
  return app;
}
