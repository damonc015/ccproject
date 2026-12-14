import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LANGUAGES, parseMessage, sandboxEnvironment } from '../lambda/message.mjs';

test('Python and JavaScript are the supported languages', () => {
  assert.deepEqual([...LANGUAGES], ['python', 'javascript']);
});

test('parseMessage accepts supported languages and rejects the rest with BAD_LANGUAGE', () => {
  for (const language of ['python', 'javascript']) {
    const parsed = parseMessage(JSON.stringify({ jobId: 'j1', code: 'x', language }));
    assert.equal(parsed.error, undefined, language);
    assert.equal(parsed.message.language, language);
  }
  for (const language of ['ruby', 'JavaScript', '', undefined]) {
    assert.equal(parseMessage(JSON.stringify({ jobId: 'j1', code: 'x', language })).error, 'BAD_LANGUAGE', String(language));
  }
});

test('parseMessage rejects malformed bodies and a missing jobId', () => {
  assert.equal(parseMessage('not json'), null);
  assert.equal(parseMessage(JSON.stringify({ language: 'python' })).error, 'DISPATCH_FAILED');
});

test('D-34: the message needs no code (it is in the RunStatus item), so its size is not checked here', () => {
  const parsed = parseMessage(JSON.stringify({ jobId: 'j1', language: 'python' }));
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.message.jobId, 'j1');
});

test('sandboxEnvironment passes only small values: never the code or stdin (8 KB override limit, D-34)', () => {
  const env = sandboxEnvironment({ jobId: 'j1', code: 'console.log(1)', stdin: 'in', language: 'javascript', timeoutSec: 99 }, 'Runs');
  const get = (name) => env.find((e) => e.name === name)?.value;
  assert.equal(get('LANGUAGE'), 'javascript');
  assert.equal(get('CODE'), undefined);
  assert.equal(get('STDIN'), undefined);
  assert.equal(get('JOB_ID'), 'j1');
  assert.equal(get('TABLE_NAME'), 'Runs');
  assert.equal(get('TIMEOUT_SEC'), '10');
  assert.equal(get('LOCAL_ONLY'), '0');
});
