# Infrastructure (AWS CDK)

CDK app (TypeScript) that deploys the whole project to one AWS account in `us-east-1`.

| Stack | Contains | Keep up? |
|---|---|---|
| `AuthStack` | Cognito user pool and web client | Yes |
| `DataStack` | DynamoDB tables, documents bucket, access-change queue (kept if the stack is deleted) | Yes |
| `ApiStack` | API Gateway HTTP API, API Lambdas, purge Lambda and its alarm | Yes |
| `BaseStack` | VPC in two zones, private endpoints for the sandbox | Destroy between sessions |
| `ExecStack` | Run queue, warm pool of sandbox containers | Destroy between sessions |
| `CollabStack` | Collaboration server on Fargate, internal load balancer | Destroy between sessions |
| `EdgeStack` | CloudFront, site bucket, built frontend | Destroy between sessions |
| `PipelineStack` | CodePipeline from GitHub `main`: unit tests, then deploys the stacks above that exist | Yes |

The first three cost almost nothing when idle. The last four cost about $0.16 an hour together.

## Requirements

- Node.js 24 and `npm ci` in this folder.
- Docker running (CDK builds the API bundle, the collaboration server and sandbox images, and the
  frontend).
- AWS CLI v2 signed in to the account (for example `aws sso login --profile <profile>`), with permission
  to create IAM roles.

## Deploy

```bash
npx cdk bootstrap --profile <profile>     # once per account
npx cdk deploy --all --profile <profile>
```

The CloudFront address is printed as `EdgeStack.SiteUrl`. Browsers send an `Origin` header on writes,
so that address must be in the API's allowed origins: it is the default in `bin/app.ts`, or pass
`-c frontendOrigins=https://<distribution>.cloudfront.net` when deploying `ApiStack`. A recreated
`EdgeStack` gets a new address.

## Continuous deployment

Every push to `main` runs CodePipeline (`lib/pipeline-stack.ts`): one ARM CodeBuild job runs the API,
collaboration server, infrastructure and sandbox tests, then `scripts/deploy-existing.sh`, which updates only
the stacks that already exist (destroyed compute stacks stay destroyed). `PipelineStack` itself is deployed by
hand. After its first deploy, approve the GitHub connection once in the AWS console (Developer Tools >
Settings > Connections > `collabcode-github` > Update pending connection).

## Tear down

```bash
npx cdk destroy EdgeStack CollabStack ExecStack BaseStack --profile <profile>
```

Do not run `npx cdk destroy --all`: it removes the Cognito pool (every account would have to register
again) and the API.

## Tests

```bash
npm test
```
