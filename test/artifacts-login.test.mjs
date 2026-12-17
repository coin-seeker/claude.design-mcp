import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactsLogin } from '../src/artifacts/read-tools.mjs';

test('Given successful login, when returned and stored, then only a masked email survives', async () => {
  const writes = [];
  const expiresAt = '2027-01-01T00:00:00.000Z';
  const result = await artifactsLogin({}, { now: () => 0, ensureSession: async () => ({ org: 'org' }),
    accountConfig: () => ({ port: 123 }), readCookieMetadata: async (port) => { assert.equal(port, 123); return { expiresAt }; },
    withRpcPage: async (_s, fn) => fn({ evaluate: async () => 'abcdef@example.com' }), writeAccountState: (...args) => writes.push(args) });
  assert.equal(result.email, 'abc•••@example.com');
  assert.deepEqual(writes, [['main', { loggedIn: true, emailMasked: 'abc•••@example.com', expiresAt, checkedAt: '1970-01-01T00:00:00.000Z' }]]);
});
test('login persists a null expiry when Chrome metadata is unavailable', async () => {
  const writes = [];
  await artifactsLogin({}, { ensureSession: async () => ({ org: 'org' }), withRpcPage: async () => null,
    readCookieMetadata: async () => { throw new Error('busy'); }, writeAccountState: (_, state) => writes.push(state) });
  assert.equal(writes[0].expiresAt, null);
});

for (const [mode, signedIn, closes] of [['visible', false, 1], ['visible', true, 0], ['headless', false, 0]]) {
  test(`cancelling a retry closes only unsigned visible Chrome (${mode}, signedIn=${signedIn})`, { timeout: 1000 }, async () => {
    const controller = new AbortController();
    const attempts = [], closed = [];
    const login = artifactsLogin({}, {
      signal: controller.signal, accountConfig: () => ({ port: 123, profile: '/fake' }),
      ensureSession: async ({ signal }) => { attempts.push(signal); setImmediate(() => controller.abort('cancelled')); throw new Error('waiting'); },
      chromeVersion: async () => ({}), readChromeMode: async () => mode, signedInCookie: async () => signedIn,
      closeChromeByCdp: async (port, { profile }) => closed.push([port, profile]),
    });
    await assert.rejects(login, { name: 'AbortError' });
    assert.deepEqual(attempts, [controller.signal]);
    assert.deepEqual(closed, closes ? [[123, '/fake']] : []);
  });
}
for (const [input, seconds] of [[1, 30], [400, 290], [45, 45], [undefined, 180]]) {
  test(`Given timeout ${input}, when login never succeeds, then its clamped deadline is honored`, async () => {
    let now = 0;
    let attempts = 0;
    await assert.rejects(artifactsLogin({ timeoutSec: input }, { now: () => now, delay: async () => { now += 1000; },
      ensureSession: async () => { attempts++; throw new Error('not yet'); } }), /not yet/);
    assert.equal(attempts, seconds);
  });
}
