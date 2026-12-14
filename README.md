# CollabCode

A real-time collaborative code editor for Python and JavaScript: accounts and roles (owner, editor,
commenter, viewer), live editing with presence, comments, versions, and sandboxed code runs.

## On AWS

The app is live at **https://d2ig6nkcm9ss05.cloudfront.net**. Register with a real email address
(Cognito sends a confirmation code). How each part runs on AWS is described in its README below, and
deployment is in [infra/README.md](infra/README.md).

## Run locally

Requirements: Docker Desktop.

```bash
docker compose up -d --build
```

Open http://localhost:5180 and sign in with any test account and any password of 8 or more characters:

| Account | Role on the sample `hello.py` |
|---|---|
| `demo@example.com` | Owner |
| `grace@example.com` | Editor |
| `linus@example.com` | Viewer |
| `outsider@example.com` | No access |

Locally nothing uses AWS: sign-in is a mock, data is in SQLite, documents are saved to disk, and Run
returns a fixed result without executing code. After a dependency change, rebuild with
`docker compose up -d --build -V`. Stop with `docker compose down`.

## Parts

| Folder | What it is |
|---|---|
| [frontend](frontend/README.md) | React editor, gallery and sign-in |
| [backend](backend/README.md) | REST API: documents, sharing, comments, versions, run status |
| [collab-server](collab-server/README.md) | WebSocket server for live editing, saving, versions and runs |
| [sandbox](sandbox/README.md) | Container that runs one program and records the result |
| [infra](infra/README.md) | AWS CDK stacks for everything above |
| [schemas/SCHEMAS.md](schemas/SCHEMAS.md) | Shared data contract: DynamoDB tables, S3 keys, run messages |

## Tests

```bash
cd backend && npm test
cd collab-server && npm test
cd infra && npm test
cd frontend && npx playwright test
python3 -m unittest sandbox/test_runner.py
```
