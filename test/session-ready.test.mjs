import test from 'node:test';
import assert from 'node:assert/strict';
import { waitForReady } from '../src/session.mjs';

process.env.CLAUDE_DESIGN_BACKEND = 'artifacts';

function fakePage(status) {
  return {
    probes: 0,
    async evaluate(fn) {
      if (typeof fn !== 'string') return { status };
      this.probes += 1;
      return status ? 'org-1' : null;
    },
  };
}

test('missing organization and sessionKey cookies fail after two probes', async () => {
  const page = fakePage(null);
  const ready = waitForReady(page, 60_000, { signedIn: async () => false, pollMs: 1 });
  await assert.rejects(ready, { name: 'NotLoggedInError', message: /sessionKey/ });
  assert.equal(page.probes, 2);
});

test('two consecutive HTTP 401 responses fail without waiting for the deadline', async () => {
  const page = fakePage(401);
  const ready = waitForReady(page, 60_000, { pollMs: 1 });
  await assert.rejects(ready, { name: 'NotLoggedInError', message: /HTTP 401 on two consecutive probes/ });
  assert.equal(page.probes, 2);
});

test('HTTP 403 with a session cookie keeps polling until the deadline', async () => {
  const page = fakePage(403);
  const start = Date.now();
  const ready = waitForReady(page, 50, { signedIn: async () => true, pollMs: 1 });
  await assert.rejects(ready, { name: 'NotLoggedInError', message: /not cleared in time.*HTTP 403/ });
  assert.ok(Date.now() - start >= 50);
  assert.ok(page.probes > 2);
});

test('cookie lookup errors leave login status unknown until the deadline', async () => {
  const page = fakePage(null);
  const signedIn = async () => { throw new Error('CDP unavailable'); };
  const ready = waitForReady(page, 50, { signedIn, pollMs: 1 });
  await assert.rejects(ready, { name: 'NotLoggedInError', message: /not cleared in time/ });
  assert.ok(page.probes > 2);
});
