import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fixture } from './helpers.js';
import { createAccessNotifier } from '../src/access/notify.js';
import { readConfig } from '../src/config.js';

test('every committed access change notifies the collaboration server; refused or failed changes do not', async t => {
  const events: { documentId: string; deleted: boolean }[] = [];
  const { as } = fixture(t, false, (documentId, change) => events.push({ documentId, ...change }));
  const members = '/documents/doc_demo/collaborators';

  await as('grace').post(members).send({ email: 'outsider@example.com', role: 'viewer' }).expect(403);
  await as().post(members).send({ email: 'nobody@example.com', role: 'viewer' }).expect(404);
  assert.deepEqual(events, []);

  await as().post(members).send({ email: 'outsider@example.com', role: 'viewer' }).expect(200); // added
  await as().post(members).send({ email: 'outsider@example.com', role: 'editor' }).expect(200); // role changed
  await as().delete(`${members}/u_outsider@example.com`).expect(200); // removed
  await as().delete('/documents/doc_demo').expect(204); // deleted
  const access = { documentId: 'doc_demo', deleted: false };
  assert.deepEqual(events, [access, access, access, { documentId: 'doc_demo', deleted: true }]);
});

test('the notifier posts the document id with the shared secret, retrying until the collab server accepts', async t => {
  const seen: { secret?: string; body: string }[] = [];
  let failuresLeft = 2;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ secret: req.headers['x-internal-secret'] as string | undefined, body });
      res.statusCode = failuresLeft-- > 0 ? 500 : 204;
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/internal/access-changed`;

  const notify = createAccessNotifier(url, 's3cret', { retryDelaysMs: [1, 1] });
  await notify('doc_1', { deleted: true });
  assert.equal(seen.length, 3);
  assert.deepEqual(seen.at(-1), { secret: 's3cret', body: JSON.stringify({ documentId: 'doc_1', deleted: true }) });
});

test('the notifier gives up loudly after its retries', async t => {
  const errors: unknown[] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => errors.push(args));
  const notify = createAccessNotifier('http://127.0.0.1:9/internal/access-changed', 'x', { retryDelaysMs: [1, 1] });
  await notify('doc_2', { deleted: false });
  assert.equal(errors.length, 1);
  assert.match(String((errors[0] as unknown[])[0]), /doc_2/);
});

test('collab notification settings come as a pair', () => {
  assert.throws(() => readConfig({ COLLAB_NOTIFY_URL: 'http://collab:1234/internal/access-changed' }), /COLLAB_NOTIFY_SECRET/);
  assert.throws(() => readConfig({ COLLAB_NOTIFY_SECRET: 'x' }), /COLLAB_NOTIFY_URL/);
  const config = readConfig({ COLLAB_NOTIFY_URL: 'http://c/internal/access-changed', COLLAB_NOTIFY_SECRET: 'x' });
  assert.equal(config.collabNotifyUrl, 'http://c/internal/access-changed');
  assert.equal(readConfig({}).collabNotifyUrl, undefined);
});
