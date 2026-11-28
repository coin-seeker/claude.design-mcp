import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactsLogin } from '../src/artifacts/read-tools.mjs';

test('Given successful login, when returned and stored, then only a masked email survives', async () => {
  const writes = [];
  const result = await artifactsLogin({}, { now: () => 0, ensureSession: async () => ({ org: 'org' }),
    withRpcPage: async (_s, fn) => fn({ evaluate: async () => 'abcdef@example.com' }), writeAccountState: (...args) => writes.push(args) });
  assert.equal(result.email, 'abc•••@example.com');
  assert.deepEqual(writes, [['main', { loggedIn: true, emailMasked: 'abc•••@example.com', checkedAt: '1970-01-01T00:00:00.000Z' }]]);
});
for (const [input, seconds] of [[1, 30], [400, 290], [45, 45], [undefined, 180]]) {
  test(`Given timeout ${input}, when login never succeeds, then its clamped deadline is honored`, async () => {
    let now = 0;
    let attempts = 0;
    await assert.rejects(artifactsLogin({ timeoutSec: input }, { now: () => now, delay: async () => { now += 1000; },
      ensureSession: async () => { attempts++; throw new Error('not yet'); } }), /not yet/);
    assert.equal(attempts, seconds);
  });
}
