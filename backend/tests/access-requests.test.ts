import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.js';

// D-46: someone without access asks from the shared link; only the owner sees and decides.
const requests = '/documents/doc_demo/access-requests';

test('a request always answers 202, so it never reveals whether a document exists', async t => {
  const { as } = fixture(t);
  const sent = await as('outsider').post(requests).send({ message: 'Please add me' }).expect(202);
  assert.deepEqual(sent.body, { status: 'requested' });
  await as('outsider').post('/documents/doc_missing/access-requests').send({}).expect(202, { status: 'requested' });
  await as('grace').post(requests).send({}).expect(202); // already an editor: nothing to request
  const list = await as().get(requests).expect(200);
  assert.deepEqual(list.body.map((r: any) => [r.userId, r.email, r.name, r.message]),
    [['u_outsider@example.com', 'outsider@example.com', 'Outsider', 'Please add me']]);
  assert.ok(list.body[0].createdAt);
});

test('only the owner sees requests; others get the usual 403 or 404', async t => {
  const { as } = fixture(t);
  await as('outsider').post(requests).send({}).expect(202);
  await as('grace').get(requests).expect(403);
  await as('outsider').get(requests).expect(404);
});

test('one pending request per person; asking again keeps the first', async t => {
  const { as } = fixture(t);
  await as('outsider').post(requests).send({ message: 'first' }).expect(202);
  await as('outsider').post(requests).send({ message: 'second' }).expect(202);
  const list = await as().get(requests).expect(200);
  assert.deepEqual(list.body.map((r: any) => r.message), ['first']);
});

test('approving with a role grants access, removes the request and announces the change', async t => {
  const events: string[] = [];
  const { as } = fixture(t, false, (documentId) => events.push(documentId));
  await as('outsider').post(requests).send({}).expect(202);
  await as('outsider').get('/documents/doc_demo').expect(404);
  const approved = await as().post(`${requests}/u_outsider@example.com/approve`).send({ role: 'commenter' }).expect(200);
  assert.ok(approved.body.some((c: any) => c.userId === 'u_outsider@example.com' && c.role === 'commenter'));
  assert.equal((await as('outsider').get('/documents/doc_demo').expect(200)).body.role, 'commenter');
  assert.deepEqual((await as().get(requests).expect(200)).body, []);
  assert.deepEqual(events, ['doc_demo']);
});

test('approve and deny need the owner, a pending request and a valid role', async t => {
  const { as } = fixture(t);
  await as('outsider').post(requests).send({}).expect(202);
  await as('grace').post(`${requests}/u_outsider@example.com/approve`).send({ role: 'viewer' }).expect(403);
  await as().post(`${requests}/u_outsider@example.com/approve`).send({ role: 'owner' }).expect(400);
  await as().post(`${requests}/u_linus@example.com/approve`).send({ role: 'viewer' }).expect(404);
  await as().post(`${requests}/u_linus@example.com/deny`).expect(404);
});

test('denying hides the request, and the same person cannot ask again for a day', async t => {
  const { as, db } = fixture(t);
  await as('outsider').post(requests).send({}).expect(202);
  await as().post(`${requests}/u_outsider@example.com/deny`).expect(204);
  assert.deepEqual((await as().get(requests).expect(200)).body, []);
  await as('outsider').post(requests).send({ message: 'again' }).expect(202);
  assert.deepEqual((await as().get(requests).expect(200)).body, []);
  const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
  db.prepare('UPDATE access_requests SET decidedAt = ?').run(dayAgo);
  await as('outsider').post(requests).send({ message: 'again' }).expect(202);
  assert.deepEqual((await as().get(requests).expect(200)).body.map((r: any) => r.message), ['again']);
});

test('messages are optional and short; deleting the document removes its requests', async t => {
  const { as, db } = fixture(t);
  await as('outsider').post(requests).send({ message: 'x'.repeat(301) }).expect(400);
  await as('outsider').post(requests).send({ extra: true }).expect(400);
  await as('outsider').post(requests).send({}).expect(202);
  await as().delete('/documents/doc_demo').expect(204);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM access_requests').get()!.n, 0);
});
