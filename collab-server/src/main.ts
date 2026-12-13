import { createCollabServer } from './server.js';
import { LocalBackend } from './local.js';

const env = process.env;
const int = (name: string, fallback: number) => {
  const value = Number(env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer.`);
  return value;
};

const server = await createCollabServer({
  backend: new LocalBackend({
    apiBaseUrl: env.API_BASE_URL ?? 'http://127.0.0.1:3001',
    dataDir: env.DATA_DIR ?? '.data',
  }),
  port: int('PORT', 1234),
  address: env.HOST ?? '127.0.0.1',
  debounce: int('DEBOUNCE_MS', 2000),
  maxDebounce: int('MAX_DEBOUNCE_MS', 10000),
  recheckMs: int('RECHECK_MS', 300_000),
  internalSecret: env.COLLAB_NOTIFY_SECRET || undefined,
  demoTools: env.DEMO_TOOLS === 'true',
});
console.log(`Collaboration server: ws://${server.address.address}:${server.address.port} (local backend)`);
