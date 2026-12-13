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

test('parseMessage keeps the existing checks: malformed, missing fields, oversized code', () => {
  assert.equal(parseMessage('not json'), null);
  assert.equal(parseMessage(JSON.stringify({ code: 'x', language: 'python' })).error, 'DISPATCH_FAILED');
  assert.equal(parseMessage(JSON.stringify({ jobId: 'j1', language: 'python' })).error, 'DISPATCH_FAILED');
  assert.equal(parseMessage(JSON.stringify({ jobId: 'j1', code: 'x'.repeat(7001), language: 'python' })).error, 'CODE_TOO_LARGE');
});

test('sandboxEnvironment tells the sandbox which language to run', () => {
  const env = sandboxEnvironment({ jobId: 'j1', code: 'console.log(1)', language: 'javascript', timeoutSec: 99 }, 'Runs');
  const get = (name) => env.find((e) => e.name === name)?.value;
  assert.equal(get('LANGUAGE'), 'javascript');
  assert.equal(get('CODE'), 'console.log(1)');
  assert.equal(get('JOB_ID'), 'j1');
  assert.equal(get('TABLE_NAME'), 'Runs');
  assert.equal(get('TIMEOUT_SEC'), '10');
  assert.equal(get('LOCAL_ONLY'), '0');
});
