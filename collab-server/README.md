# Collaboration server

Hocuspocus (Yjs) WebSocket server. It holds each open document in memory, merges everyone's edits
without conflicts, saves the document, creates and restores versions, checks roles (viewers and
commenters are read-only), and starts code runs.

## Run locally

Started by `docker compose up` from the repository root (`ws://127.0.0.1:1234`, health check
`GET /health`). On its own, with Node.js 24 and the backend running:

```bash
npm ci
npm run dev
```

Locally it saves documents to `.data/<documentId>/` and asks the local API for roles, versions and runs.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` / `HOST` | `1234` / `127.0.0.1` | Listen address (Compose sets `0.0.0.0`) |
| `API_BASE_URL` | `http://127.0.0.1:3001` | Local API |
| `DATA_DIR` | `.data` | Saved documents |
| `DEBOUNCE_MS` / `MAX_DEBOUNCE_MS` | `2000` / `10000` | Save delay after the last edit / maximum wait |
| `RECHECK_MS` | `300000` | Safety re-check of every open connection's role |
| `COLLAB_NOTIFY_SECRET` | unset | Enables the local access-change endpoint the API calls |
| `DEMO_TOOLS` | unset | Local demo tools (fail the next save, simulated run results) |

## On AWS

`BACKEND=aws` (set in `Dockerfile.prod`) switches to the AWS adapter (`src/aws.ts`). One Fargate task runs
behind an internal load balancer that only CloudFront can reach (`infra/lib/collab-stack.ts`).

- Verifies the Cognito token once at connect, then reads roles from DynamoDB.
- Saves document state and text to S3 under `documents/<documentId>/`, versions to S3 and DynamoDB.
- Starts a run by writing a `RunStatus` record with the code, then sending the job ID to the run queue.
- Receives sharing, role changes and deletions from an SQS queue.

Required settings in AWS: `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `DOCUMENTS_TABLE`, `MEMBERS_TABLE`,
`VERSIONS_TABLE`, `RUN_STATUS_TABLE`, `DOCUMENTS_BUCKET`, `RUN_QUEUE_URL`, `ACCESS_CHANGE_QUEUE_URL`
(CDK sets them). It refuses to start if one is missing or `DEMO_TOOLS=true`.

## Tests

```bash
npm test
npm run typecheck
```
