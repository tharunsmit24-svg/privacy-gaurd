import assert from 'node:assert/strict';
import test from 'node:test';
import { ALLOWED_TRANSITIONS, REMOVAL_STATUSES, canTransition, draftHash } from '../services/removals.js';

test('only documented removal transitions are allowed', () => {
  assert.equal(canTransition('draft', 'approved'), true);
  assert.equal(canTransition('draft', 'verified_removed'), false);
  assert.equal(canTransition('approved', 'queued'), true);
  assert.equal(canTransition('queued', 'submitted'), true);
  assert.equal(canTransition('submitted', 'acknowledged'), true);
  assert.equal(canTransition('acknowledged', 'provider_reported_removed'), true);
  assert.equal(canTransition('provider_reported_removed', 'verified_removed'), true);
  assert.equal(canTransition('verified_removed', 'draft'), false);
  assert.equal(canTransition('cancelled', 'approved'), false);
  assert.equal(canTransition('failed', 'provider_reported_removed'), false);
  assert.equal(canTransition('unknown', 'draft'), false);
});

test('every status is covered by the transition table', () => {
  for (const status of REMOVAL_STATUSES) {
    assert.ok(Array.isArray(ALLOWED_TRANSITIONS[status]), `missing transitions for ${status}`);
  }
});

test('draft hashes are stable and content-bound', () => {
  const text = 'Request for review and removal of exposed personal information.';
  assert.equal(draftHash(text), draftHash(text));
  assert.notEqual(draftHash(text), draftHash(`${text} `));
  assert.match(draftHash(text), /^[A-Za-z0-9_-]{43}$/);
});
