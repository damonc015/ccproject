# Collaboration server (Person 2)

Hocuspocus (Yjs) WebSocket server: live editing, persistence, versions and run requests.

```bash
docker compose up collab          # from the repo root, with api running
# or
cd collab-server && npm ci && npm run dev
npm test                          # unit and integration tests
npm run typecheck
```

`ws://127.0.0.1:1234`, health check `GET /health`.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `PORT` / `HOST` | `1234` / `127.0.0.1` | Listen address (Compose sets `0.0.0.0`) |
| `API_BASE_URL` | `http://127.0.0.1:3001` | Person 3's local API |
| `DATA_DIR` | `.data` | Yjs state per document (`{id}/state.bin`, `{id}/content.txt`) |
| `DEBOUNCE_MS` / `MAX_DEBOUNCE_MS` | `2000` / `10000` | Save delay after the last edit / maximum wait |
| `RECHECK_MS` | `30000` | Role re-check for open connections |

## Client contract (Person 1)

Connect with `HocuspocusProvider` from `@hocuspocus/provider`:

```ts
new HocuspocusProvider({ url: 'ws://127.0.0.1:1234', name: documentId, token, document: ydoc });
```

- `name` is the document ID. The code lives in `ydoc.getText('code')`.
- `token` is the local dev identity (`u_demo@example.com`) now, the Cognito ID token in AWS.
- Viewers connect read-only: their edits are ignored by the server.
- Access revoked while connected: the socket closes with code `4403`.

Requests are stateless messages with a `requestId`; the server replies to the sender only:

```ts
provider.sendStateless(JSON.stringify({ type: 'saveVersion', requestId, label }));
provider.sendStateless(JSON.stringify({ type: 'restoreVersion', requestId, versionId }));
provider.sendStateless(JSON.stringify({ type: 'run', requestId }));
// reply, via onStateless:
// { type: 'result', requestId, ok: true, data } | { type: 'result', requestId, ok: false, error: { code, message } }
```

| Request | `data` on success | Error codes |
|---|---|---|
| `saveVersion` | version metadata (`versionId`, `label`, `createdByName`, `createdAt`) | `FORBIDDEN`, `FAILED` |
| `restoreVersion` | `{ backup }`: the automatic "Before restore" version | `FORBIDDEN`, `BAD_REQUEST`, `FAILED` |
| `run` | `{ jobId }`, then poll run status through the REST API | `FORBIDDEN`, `CODE_TOO_LARGE`, `FAILED` |
| `saveNow` | `null` (retry after a failed save) | `FORBIDDEN`, `FAILED` |

- Run uses the server's copy of the shared text, not text sent by the client.
- Restore applies only the changed part as one edit, so all clients converge and concurrent edits elsewhere survive.
- `{ type: 'commentsChanged' }` (no reply) is relayed to every other client on the document, so they re-fetch comments.

Server notices (no request), sent to every client on the document:

- `{ type: 'saved' }` after each successful save, `{ type: 'saveFailed' }` after a failed one. The frontend's save status uses these.

The frontend client is `frontend/src/collab/serverProvider.ts`, used when `VITE_COLLAB_URL` is set.

## Backends

`src/server.ts` defines the `Backend` interface. `src/local.ts` implements it against the local API and the filesystem. On first open it seeds the Yjs state from the API's stored text, then always loads its own state. Each save also copies the text to the local API's content route (best effort), so its content and "last edited" time stay current. An AWS backend (S3, DynamoDB, SQS, Cognito) is the next step.
