# Backend (REST API)

Express API for documents, sharing and roles, comments, the version list and previews, and run status.
Missing and forbidden documents both answer 404, so document IDs cannot be probed.

## Run locally

Started by `docker compose up` from the repository root (http://127.0.0.1:3001). On its own, with
Node.js 24:

```bash
npm ci
npm run db:seed
ENABLE_COLLAB_STUB=true npm run dev
```

Locally the API stores data in SQLite (`.data/ccproject.sqlite`) and identifies the caller by the
`X-Dev-User-Id` header of a seeded test account. `ENABLE_COLLAB_STUB=true` adds local-only `/dev` routes
that the local collaboration server uses (document text, versions, a run stub that executes nothing).

## On AWS

The same Express app runs on Lambda through Lambda Web Adapter (`run.sh` starts `src/lambda.ts`),
deployed as three functions behind an API Gateway HTTP API (`infra/lib/api-stack.ts`):

| Function | Routes |
|---|---|
| `LF1Documents` | Everything else: documents, sharing, comments |
| `LF2Versions` | `GET /documents/{id}/versions`, `GET /documents/{id}/versions/{versionId}/content` |
| `LF3RunStatus` | `GET /documents/{id}/runs/{jobId}` |
| `LF5Purge` | Not an HTTP route: runs when a document is deleted and removes its versions, runs and comments |

- Data lives in DynamoDB and S3 (`src/storage/dynamo-store.ts`, layout in `schemas/SCHEMAS.md`).
- Callers send `Authorization: Bearer <Cognito ID token>`; a user's record is created on their first
  request.
- Sharing, role changes and deletions are announced to the collaboration server through an SQS queue.
- The `/dev` routes and the `X-Dev-User-Id` header do not exist in AWS.

## Tests

```bash
npm test             # SQLite
npm run test:dynamo  # also runs the storage tests on DynamoDB Local:
# docker run -d --rm -p 127.0.0.1:8765:8000 amazon/dynamodb-local -jar DynamoDBLocal.jar -inMemory
```
