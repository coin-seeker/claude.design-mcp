import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactsSystemSync } from '../src/artifacts/sync.mjs';

test('Given invalid package input, when the compatibility export is called, then it refuses before browser access', async () => {
  const result = await artifactsSystemSync({}, { ensureSession: async () => assert.fail('browser access') });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'dir is required');
});
