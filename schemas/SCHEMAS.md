# Data contract

Shared names and shapes used by more than one part. The first half covers code runs: the collaboration
server creates the job and sends the message, a sandbox container runs it and updates the record,
the API returns it, and the frontend displays it.

# Code runs

## Resources

| Resource | Name |
|---|---|
| SQS queue | `RunQueue` |
| Dead-letter queue | `RunQueueDLQ` |
| DynamoDB table | `RunStatus` |
| Partition key | `jobId` (string) |
| ECS service | `SandboxPool` (warm containers, one job each) |
| ECS cluster | `SandboxCluster` |
| Task definition | `SandboxPython` |
| ECR repository | `sandbox-python` |
| Container name | `sandbox` |
| Language | `python` or `javascript` (one image with Python 3.12 and Node 22) |

## SQS message

The collaboration server sends this as the message body after writing the `RunStatus` item. For a
manual test, put the item first. The message carries no code or stdin: they are in the item, because ECS
caps the environment values passed to `RunTask` at 8 KB.

```json
{
  "jobId": "8f3c2a10-6b4e-4d2a-9c11-0a7e5b1d44c2",
  "documentId": "doc_123",
  "requestedBy": "cognito-user-sub",
  "language": "python",
  "timeoutSec": 10
}
```

| Field | Required | Rule |
|---|---|---|
| `jobId` | yes | UUID. Primary key of the `RunStatus` item. |
| `documentId` | yes in production | The API uses it to check who may see the run. Manual tests may omit it. |
| `requestedBy` | yes in production | Cognito user sub. Manual tests may omit it. |
| `language` | yes | `python` or `javascript`. Any other value is stored as `failed` with `error` `BAD_LANGUAGE`. |
| `timeoutSec` | no | Clamped to a maximum of 10 seconds. |

## RunStatus item

| Attribute | Type | Written by | Meaning |
|---|---|---|---|
| `jobId` | S | Collaboration server | Partition key |
| `documentId` | S | Collaboration server | Used by the API for the access check |
| `requestedBy` | S | Collaboration server | Cognito sub |
| `language` | S | Collaboration server | `python` or `javascript` (the document's language) |
| `code` | S | Collaboration server | Full source, at most 64,000 characters; `runner.py` reads it. Missing: `failed` with `DISPATCH_FAILED`; longer: `CODE_TOO_LARGE` |
| `stdin` | S | Collaboration server | Optional program input (future work); empty or missing means none |
| `status` | S | Collaboration server, then the sandbox | `queued`, `running`, `completed`, or `failed` |
| `stdout` | S | Sandbox | Program output, cut at 20,000 characters |
| `stderr` | S | Sandbox | Error output, cut at 20,000 characters |
| `exitCode` | N | Sandbox | Process exit code. A timeout uses `124`. |
| `error` | S | Sandbox | Empty on success. Otherwise `TIMEOUT`, `BAD_LANGUAGE`, `CODE_TOO_LARGE`, or `DISPATCH_FAILED`. |
| `createdAt` | S | Collaboration server | ISO-8601 time when the job was queued |
| `startedAt` | S | Sandbox | ISO-8601 time when status becomes `running` |
| `finishedAt` | S | Sandbox | ISO-8601 time when status becomes `completed` or `failed` |
| `taskArn` | S | (none) | No longer written since the warm pool |
| `ttl` | N | Collaboration server | Optional Unix epoch expiry |

The collaboration server writes the item with `status` set to `queued` before sending the SQS message. A sandbox container changes `queued` to `running` only if the item is still `queued`. A second delivery of the same message does not start another task.

A timeout stays `status` `failed` with `error` `TIMEOUT` and `exitCode` `124`.

## Status API

The API returns these fields for one `jobId`: `status`, `stdout`, `stderr`, `exitCode`, `error`, `startedAt`, `finishedAt`. The frontend polls until `status` is `completed` or `failed`.

---

# Application data (DynamoDB and S3)

The API (LF1 to LF3, LF5) and the collaboration server read and write the same items, so these names
and keys are shared. Table names are plain
CDK-set names passed to every function and task as environment variables.

## Tables

| Table | Partition key | Sort key | Indexes | Written by | Notes |
|---|---|---|---|---|---|
| `Users` | `userId` (Cognito `sub`) | | GSI `email-index` (PK `email`) | API, on first call | `email` lowercase and trimmed; `name` |
| `Documents` | `documentId` | | | API (create, rename, delete); collaboration server (`updatedAt`, `lastEditedBy` on save) | `title`, `language` (`python` or `javascript`), `ownerId`, `createdAt`, `updatedAt`, `lastEditedBy`. Stream `KEYS_ONLY` triggers the purge Lambda LF5 |
| `Members` | `documentId` | `userId` | GSI `user-index` (PK `userId`, SK `documentId`) for the gallery | API | `role`: `owner`, `editor`, `commenter` or `viewer`. **The owner has a member item too** (unlike SQLite, where the owner is only `documents.ownerId`), so one `GetItem` answers every role check |
| `Versions` | `documentId` | `versionId` | | Collaboration server | `label`, `createdBy`, `createdByName`, `createdAt`. Text is in S3, not the item. Listed newest first by sorting on `createdAt` in code (versions per document are few) |
| `CommentThreads` | `documentId` | `threadId` | | API | Fields as in SQLite `comment_threads`; `replies` is a list attribute (`list_append`). TTL on `expiresAt` (resolved threads expire after 30 days) |
| `AccessRequests` | `documentId` | `userId` | | API | Requests to join a document from its shared link: `status` (`pending` or `denied`), `message`, `createdAt`, `decidedAt`. Only the owner lists them; approving writes a `Members` item and removes the request. TTL on `expiresAt` (30 days) |
| `RunStatus` | `jobId` | | GSI `document-index` (PK `documentId`) for the purge | Collaboration server, then the sandbox | See "RunStatus item" above |

Deleting a document: LF1 deletes the `Documents` item and every `Members` item of the document
in one transaction; LF5 then deletes the document's `Versions`, `CommentThreads`, `RunStatus` and `AccessRequests`
items.

## S3 (one bucket, name passed as `DOCUMENTS_BUCKET`)

| Key | Written by | Content |
|---|---|---|
| `documents/<documentId>/state.bin` | Collaboration server | Yjs binary, the source of truth |
| `documents/<documentId>/content.txt` | Collaboration server | Plain text, for previews and downloads |
| `documents/<documentId>/versions/<versionId>.txt` | Collaboration server | Text of one saved version (LF2 reads it for previews) |

Everything for one document sits under `documents/<documentId>/`, so deletion removes one prefix.
A missing `state.bin` means an empty document.

## Access-change queue

SQS queue `AccessChangeQueue`. LF1 sends `{ "documentId": "...", "deleted": false }` after
every committed share, role change or removal, and `"deleted": true` after a deletion. The
collaboration server long-polls it.
