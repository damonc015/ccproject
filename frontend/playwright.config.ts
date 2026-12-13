import { defineConfig } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A new database and collaboration data directory per invocation; never touch the developer's data.
const databasePath = process.env.CCPROJECT_E2E_DATABASE ?? join(mkdtempSync(join(tmpdir(), 'ccproject-e2e-')), 'api.sqlite');
process.env.CCPROJECT_E2E_DATABASE = databasePath;
const collabDataDir = process.env.CCPROJECT_E2E_COLLAB_DIR ?? mkdtempSync(join(tmpdir(), 'ccproject-e2e-collab-'));
process.env.CCPROJECT_E2E_COLLAB_DIR = collabDataDir;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60000,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:5174',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
  },
  webServer: [
    {
      command: 'npm --prefix ../backend run build && npm --prefix ../backend run db:seed && npm --prefix ../backend start',
      url: 'http://127.0.0.1:3002/health',
      timeout: 60000,
      reuseExistingServer: false,
      env: { NODE_ENV: 'test', PORT: '3002', DB_PATH: databasePath, ENABLE_COLLAB_STUB: 'true', FRONTEND_ORIGINS: 'http://127.0.0.1:5174',
        COLLAB_NOTIFY_URL: 'http://127.0.0.1:3003/internal/access-changed', COLLAB_NOTIFY_SECRET: 'e2e-internal-secret' },
    },
    {
      command: 'npm --prefix ../collab-server run build && npm --prefix ../collab-server start',
      url: 'http://127.0.0.1:3003/health',
      timeout: 60000,
      reuseExistingServer: false,
      env: { PORT: '3003', API_BASE_URL: 'http://127.0.0.1:3002', DATA_DIR: collabDataDir, DEBOUNCE_MS: '300', MAX_DEBOUNCE_MS: '1000',
        COLLAB_NOTIFY_SECRET: 'e2e-internal-secret', DEMO_TOOLS: 'true' },
    },
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 5174',
      url: 'http://127.0.0.1:5174',
      timeout: 60000,
      reuseExistingServer: false,
      env: { VITE_API_MODE: 'local', VITE_API_BASE_URL: 'http://127.0.0.1:3002', VITE_AUTH_MODE: 'mock', VITE_COLLAB_URL: 'ws://127.0.0.1:3003' },
    },
  ],
});
