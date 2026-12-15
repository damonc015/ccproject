import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { cognitoAuth } from '../src/auth/cognito.js';
import { sqsNotifier } from '../src/access/sqs.js';
import { readAwsConfig } from '../src/aws-config.js';
import { openDatabase } from '../src/storage/database.js';
import { SqliteStore } from '../src/storage/sqlite-store.js';

const verifier = {
  async verify(token: string) {
    if (token === 'tok-new') return { sub: 'u-new', email: ' New@Example.com ', name: 'Nia New' };
    if (token === 'tok-ada') return { sub: 'u-ada', email: 'ada@example.com', name: 'Renamed In Cognito' };
    throw new Error('JwtInvalidSignatureError');
  },
};

function awsApp(t: { after(fn: () => void): void }) {
  const db = openDatabase();
  t.after(() => db.close());
  const store = new SqliteStore(db);
  const app = createApp({ store, authenticate: cognitoAuth({ verifier, store }), frontendOrigins: ['https://d123.cloudfront.net'] });
  return { app, store };
}

test('AWS auth: a missing or invalid ID token is 401', async (t) => {
  const { app } = awsApp(t);
  await request(app).get('/documents').expect(401);
  await request(app).get('/documents').set('Authorization', 'Bearer forged').expect(401);
  await request(app).get('/documents').set('Authorization', 'tok-new').expect(401);
  await request(app).get('/documents').set('X-Dev-User-Id', 'u-new').expect(401);
});

test('D-37: the first call creates the user row from the token; later calls never overwrite it', async (t) => {
  const { app, store } = awsApp(t);
  await store.ensureUser({ userId: 'u-ada', email: 'ada@example.com', name: 'Ada' });
  await request(app).get('/documents').set('Authorization', 'Bearer tok-new').expect(200, []);
  assert.deepEqual(await store.getUser('u-new'), { userId: 'u-new', email: 'new@example.com', name: 'Nia New' });
  const created = await request(app).post('/documents').set('Authorization', 'Bearer tok-ada').send({}).expect(201);
  assert.equal(created.body.ownerName, 'Ada');
  await request(app).post(`/documents/${created.body.documentId}/collaborators`).set('Authorization', 'Bearer tok-ada')
    .send({ email: 'new@example.com', role: 'viewer' }).expect(200);
});

test('AWS mode: health says aws, CORS allows Authorization and not the dev header', async (t) => {
  const { app } = awsApp(t);
  await request(app).get('/health').expect(200, { status: 'ok', mode: 'aws' });
  const preflight = await request(app).options('/documents').set('Origin', 'https://d123.cloudfront.net').expect(204);
  assert.equal(preflight.headers['access-control-allow-headers'], 'Content-Type, Authorization');
  await request(app).get('/health').set('Origin', 'http://localhost:5173').expect(403);
});

test('D-30: access changes go to the queue as { documentId, deleted }; a failed send is logged, not thrown', async () => {
  const sent: any[] = [];
  const notify = sqsNotifier({ send: async (command: any) => { sent.push(command.input); return {}; } }, 'https://sqs.example/q');
  await notify('doc_1', { deleted: true });
  assert.deepEqual(sent, [{ QueueUrl: 'https://sqs.example/q', MessageBody: JSON.stringify({ documentId: 'doc_1', deleted: true }) }]);

  const failing = sqsNotifier({ send: async () => { throw new Error('SQS down'); } }, 'https://sqs.example/q');
  await failing('doc_1', { deleted: false });
});

test('AWS config: every table, the bucket, the queue and the pool are required; dev-only switches are refused', () => {
  const env = {
    USERS_TABLE: 'U', DOCUMENTS_TABLE: 'D', MEMBERS_TABLE: 'M', VERSIONS_TABLE: 'V', COMMENT_THREADS_TABLE: 'C', RUN_STATUS_TABLE: 'R', ACCESS_REQUESTS_TABLE: 'A',
    DOCUMENTS_BUCKET: 'b', ACCESS_CHANGE_QUEUE_URL: 'https://q', COGNITO_USER_POOL_ID: 'us-east-1_x', COGNITO_CLIENT_ID: 'c',
    FRONTEND_ORIGINS: 'https://d123.cloudfront.net, https://other.example',
  };
  const config = readAwsConfig(env);
  assert.deepEqual(config.tables, { users: 'U', documents: 'D', members: 'M', versions: 'V', commentThreads: 'C', runs: 'R', accessRequests: 'A' });
  assert.deepEqual(config.frontendOrigins, ['https://d123.cloudfront.net', 'https://other.example']);
  assert.equal(config.port, 8080);
  for (const name of Object.keys(env)) {
    assert.throws(() => readAwsConfig({ ...env, [name]: '' }), new RegExp(name));
  }
  assert.throws(() => readAwsConfig({ ...env, ENABLE_COLLAB_STUB: 'true' }), /ENABLE_COLLAB_STUB/);
});
