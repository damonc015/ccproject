import { createCollabServer, type Backend } from './server.js';
import { LocalBackend } from './local.js';

const env = process.env;
const int = (name: string, fallback: number) => {
  const value = Number(env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer.`);
  return value;
};
const required = (name: string) => {
  const value = env[name];
  if (!value) throw new Error(`${name} is required when BACKEND=aws.`);
  return value;
};

const aws = env.BACKEND === 'aws';
if (aws && env.DEMO_TOOLS === 'true') throw new Error('DEMO_TOOLS must never be enabled in AWS.');

let backend: Backend;
let startPolling: ((onChange: (documentId: string, deleted: boolean) => Promise<void>) => void) | undefined;
if (aws) {
  const [{ AwsBackend, pollAccessChanges }, { CognitoJwtVerifier }, { DynamoDBClient }, { DynamoDBDocumentClient }, { S3Client }, { SQSClient }] =
    await Promise.all([import('./aws.js'), import('aws-jwt-verify'), import('@aws-sdk/client-dynamodb'),
      import('@aws-sdk/lib-dynamodb'), import('@aws-sdk/client-s3'), import('@aws-sdk/client-sqs')]);
  const sqs = new SQSClient({});
  backend = new AwsBackend({
    verifier: CognitoJwtVerifier.create({ userPoolId: required('COGNITO_USER_POOL_ID'), clientId: required('COGNITO_CLIENT_ID'), tokenUse: 'id' }),
    db: DynamoDBDocumentClient.from(new DynamoDBClient({})),
    s3: new S3Client({}),
    sqs,
    tables: {
      documents: required('DOCUMENTS_TABLE'),
      members: required('MEMBERS_TABLE'),
      versions: required('VERSIONS_TABLE'),
      runs: required('RUN_STATUS_TABLE'),
    },
    bucket: required('DOCUMENTS_BUCKET'),
    runQueueUrl: required('RUN_QUEUE_URL'),
  });
  const queueUrl = required('ACCESS_CHANGE_QUEUE_URL');
  startPolling = (onChange) => {
    const controller = new AbortController();
    process.once('SIGTERM', () => controller.abort());
    void pollAccessChanges({ sqs, queueUrl, onChange, signal: controller.signal });
  };
} else {
  backend = new LocalBackend({
    apiBaseUrl: env.API_BASE_URL ?? 'http://127.0.0.1:3001',
    dataDir: env.DATA_DIR ?? '.data',
  });
}

const server = await createCollabServer({
  backend,
  port: int('PORT', 1234),
  address: env.HOST ?? '127.0.0.1',
  debounce: int('DEBOUNCE_MS', 2000),
  maxDebounce: int('MAX_DEBOUNCE_MS', 10000),
  recheckMs: int('RECHECK_MS', 300_000),
  // In AWS, access changes arrive through the queue (D-30); the HTTP endpoint stays off.
  internalSecret: aws ? undefined : env.COLLAB_NOTIFY_SECRET || undefined,
  demoTools: env.DEMO_TOOLS === 'true',
});
startPolling?.((documentId, deleted) => server.accessChanged(documentId, deleted));
console.log(`Collaboration server: ws://${server.address.address}:${server.address.port} (${aws ? 'AWS' : 'local'} backend)`);
