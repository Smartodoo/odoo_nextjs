import assert from 'node:assert/strict';
import test from 'node:test';

import { signPayload, verifySignature } from './signature';

const SECRET = 'whsec_test';

test('a payload signed with the secret verifies', () => {
  const body = '{"id":"evt_1"}';
  const header = signPayload(body, SECRET, 1_700_000_000);
  assert.equal(verifySignature(body, header, SECRET, 1_700_000_000), true);
});

test('a tampered body does not verify', () => {
  const header = signPayload('{"amount":100}', SECRET, 1_700_000_000);
  assert.equal(verifySignature('{"amount":999}', header, SECRET, 1_700_000_000), false);
});

test('a wrong secret does not verify', () => {
  const body = '{"id":"evt_1"}';
  const header = signPayload(body, SECRET, 1_700_000_000);
  assert.equal(verifySignature(body, header, 'whsec_other', 1_700_000_000), false);
});

test('a stale timestamp does not verify', () => {
  const body = '{"id":"evt_1"}';
  const header = signPayload(body, SECRET, 1_700_000_000);
  // 10 minutes later, tolerance is 5.
  assert.equal(verifySignature(body, header, SECRET, 1_700_000_600), false);
});

test('a malformed header does not verify', () => {
  for (const header of ['', 'garbage', 't=abc,v1=', 'v1=deadbeef']) {
    assert.equal(verifySignature('{}', header, SECRET, 1_700_000_000), false, header);
  }
});
