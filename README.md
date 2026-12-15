# CollabCode

A real-time collaborative code editor for Python and JavaScript: accounts and roles (owner, editor,
commenter, viewer), live editing with presence, comments, versions, and sandboxed code runs.

## On AWS

The app is live at **https://d2ig6nkcm9ss05.cloudfront.net**. Register with a real email address
(Cognito sends a confirmation code). How each part runs on AWS is described in its README below, and
deployment is in [infra/README.md](infra/README.md).

## Architecture

One CloudFront address serves the site, the API, and the live-editing WebSocket. The VPC has a public
subnet and an isolated private subnet in each of two Availability Zones, and no NAT gateway.

```mermaid
flowchart TB
  Browser --> Cognito[Cognito]
  Browser --> CF[CloudFront]
  CF --> Site[S3 static site]
  CF -->|/documents*| APIGW[API Gateway]
  CF -->|/ws*| ALB[Internal load balancer]
  APIGW --> Lambdas["LF1, LF2, LF3 outside the VPC"]
  Lambdas --> Cognito
  Lambdas --> DDB[(DynamoDB)]
  Lambdas --> Docs[S3 documents]
  Lambdas --> AccessQ[AccessChangeQueue]
  DDB -->|document deleted| LF5[LF5 purge]
  LF5 --> DDB
  ALB --> Collab[Collaboration server, public subnet]
  AccessQ --> Collab
  Collab --> Cognito
  Collab --> RunQ[RunQueue]
  Collab --> DDB
  Collab --> Docs
  RunQ --> Pool[Warm pool of 4, private subnet]
  Pool --> DDB
```

Sign-in is Cognito. The API and the collaboration server both check its tokens. The Lambdas are not in
the VPC. API Gateway invokes LF1 for documents, sharing, and comments, LF2 for versions, and LF3 for run
status. LF1 tells the collaboration server about role changes through `AccessChangeQueue`. Deleting a
document removes its DynamoDB item, and LF5 then deletes that document's versions, comments, runs, and
access requests. The collaboration server is the only task in the public subnet. It has a public IP so
it can reach SQS and Cognito, and the internal load balancer accepts traffic only from CloudFront.

The private subnets have no internet route. Four sandbox containers stay running there. Each pulls its
image through the ECR and S3 endpoints, waits on the SQS endpoint, runs one program for at most 10
seconds, writes the result through the DynamoDB endpoint, and exits. ECS starts a replacement, so two
runs never share a container. Further Runs wait on `RunQueue`. A job that fails three deliveries moves
to `RunQueueDLQ`. Names and record shapes are in [schemas/SCHEMAS.md](schemas/SCHEMAS.md).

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
