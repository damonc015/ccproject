# Frontend

React app: sign-in, the document gallery, and the editor (CodeMirror 6 bound to Yjs, presence, comments,
versions, run output). Built with Vite, Tailwind and Radix UI.

## Run locally

Started by `docker compose up` from the repository root (http://localhost:5180). On its own, with
Node.js 24:

```bash
npm ci
cp .env.example .env.local
npm run dev
```

| Variable | Local value | AWS value |
|---|---|---|
| `VITE_AUTH_MODE` | `mock` | `cognito` |
| `VITE_API_MODE` | `local` | `remote` |
| `VITE_API_BASE_URL` | `http://127.0.0.1:3001` | `/` (same host) |
| `VITE_COLLAB_URL` | `ws://127.0.0.1:1234` | `/ws` (same host, becomes `wss://`) |

Without `VITE_COLLAB_URL` the editor uses an in-browser mock collaborator. All `VITE_*` values end up in
the public bundle, so only public values belong there.

## On AWS

CDK builds the app with the AWS values above and uploads it to a private S3 bucket behind CloudFront
(`infra/lib/edge-stack.ts`). The same CloudFront address serves the app, the API (`/documents*`) and the
live-editing WebSocket (`/ws`). Sign-in uses the Cognito user pool from `AuthStack`; the pool and client
IDs are the defaults in `src/config.ts`. The browser fetches a fresh Cognito token on every reconnect.

## Tests

```bash
npx playwright test
```

The tests start their own API, collaboration server and frontend on spare ports. To use an installed
Chrome, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`.
