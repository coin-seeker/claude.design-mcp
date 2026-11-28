import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactsAccounts, probeAccount } from '../src/artifacts/account-status.mjs';
import { readCookieMetadata } from '../src/artifacts/account-cookies.mjs';
import { NotLoggedInError } from '../src/session.mjs';

const now = Date.parse('2026-11-28T00:00:00Z');
const thresholds = { publishPct: 95, fiveHourPct: 95, weeklyPct: 95, fableWeeklyPct: 95 };
function deps(patch = {}) {
  const calls = [];
  return { calls, now: () => now, listAccounts: () => ['main', 'sub'],
    accountConfig: () => ({ port: 1, profile: '/fake' }), withAccount: async (_a, fn) => fn(),
    beginActivity: (a) => calls.push(['begin', a]), endActivity: (a) => calls.push(['end', a]),
    fetchImpl: async () => ({ ok: true }), readChromeMode: async () => 'headless',
    readCookieMetadata: async () => ({ loggedIn: true, expiresAt: '2026-12-01T00:00:00.000Z' }),
    readAccountState: () => null, writeAccountState: (a, s) => calls.push(['write', a, s]),
    ensureSession: async () => { calls.push(['ensure']); return { org: 'org' }; },
    withRpcPage: async (_s, fn) => fn({}), readSessionQuota: async () => ({ weeklyPct: 32, tier: 'max', checkedAt: new Date(now).toISOString() }),
    designApiRequest: async () => ({ account: { email_address: 'abcdef@example.com' } }),
    artifactsUsage: async (args) => { calls.push(['usage', args]); return { limit: 200, resetsAt: '2026-11-29T00:00:00Z', accounts: [{ account: args.account, publishes: 1, remaining: 199, limitHit: false, checkedAt: null, stale: true }] }; },
    readSelectionConfig: () => ({ autoSelect: true, thresholds }), ...patch };
}
test('Given CDP down without refresh, when probing, then cached stale state is returned without launch', async () => {
  const d = deps({ fetchImpl: async () => { throw new Error('down'); }, readAccountState: () => ({ loggedIn: true, emailMasked: 'abc•••@example.com', checkedAt: '2026-11-27T00:00:00Z' }) });
  const out = await probeAccount('main', {}, d);
  assert.deepEqual([out.chromeRunning, out.stale, out.loggedIn, out.checkedAt], [false, true, true, '2026-11-27T00:00:00Z']);
  assert.equal(d.calls.filter(([name]) => name === 'ensure').length, 0);
  assert.deepEqual(d.calls.find(([name]) => name === 'usage')[1], { account: 'main', cacheOnly: true });
});
test('Given visible login Chrome even with refresh, when probing, then no session or usage launch occurs', async () => {
  const d = deps({ readChromeMode: async () => 'visible' });
  const out = await probeAccount('main', { refresh: true }, d);
  assert.equal(out.loginWindowOpen, true);
  assert.equal(d.calls.filter(([name]) => name === 'ensure').length, 0);
  assert.deepEqual(d.calls.find(([name]) => name === 'usage')[1], { account: 'main', cacheOnly: true });
});
test('Given signed-in Chrome, when refreshing, then email is masked and activity is paired', async () => {
  const d = deps();
  const out = await probeAccount('main', { refresh: true }, d);
  assert.equal(out.emailMasked, 'abc•••@example.com');
  assert.equal(out.tier, 'max');
  assert.ok(!JSON.stringify([out, d.calls]).includes('abcdef@'));
  assert.deepEqual(d.calls.filter(([n]) => n === 'begin' || n === 'end'), [['begin', 'main'], ['end', 'main']]);
});
test('Given blocked main, when listing accounts, then recommendation is sub in configured order', async () => {
  const d = deps({ probeAccount: async (account) => ({ account, blocked: account === 'main' ? ['weekly 100%'] : [] }) });
  const out = await artifactsAccounts({}, d);
  assert.equal(out.recommended, 'sub');
  assert.equal(out.model, 'opus-5.5');
  assert.deepEqual(out.thresholds, { autoSelect: true, ...thresholds });
});
test('Given stale cookie rejected by API, when probing, then logged out blocks selection', async () => {
  const d = deps({ ensureSession: async () => { throw new NotLoggedInError('expired'); } });
  const out = await probeAccount('main', { refresh: true }, d);
  assert.equal(out.loggedIn, false);
  assert.ok(out.blocked.includes('not logged in'));
});
test('Given quota API rejects authentication, when probing, then it is logged out rather than quota unknown', async () => {
  const d = deps({ readSessionQuota: async () => { throw new NotLoggedInError('expired'); } });
  const out = await probeAccount('main', { refresh: true }, d);
  assert.equal(out.loggedIn, false);
  assert.ok(out.blocked.includes('not logged in'));
});
test('Given CDP down with explicit refresh, when probing, then headless launches and cached email avoids bootstrap', async () => {
  const d = deps({ fetchImpl: async () => ({ ok: false }), readAccountState: () => ({ emailMasked: 'abc•••@example.com' }),
    designApiRequest: async () => { throw new Error('must not fetch'); } });
  const out = await probeAccount('main', { explicit: true, refresh: true }, d);
  assert.deepEqual([out.chromeRunning, out.loggedIn, out.stale], [true, true, false]);
});
test('Given browser cookies, when metadata is read, then cookie values never leave the boundary', async () => {
  class Socket {
    constructor() { queueMicrotask(() => this.onopen()); }
    send(raw) {
      assert.equal(JSON.parse(raw).method, 'Storage.getCookies');
      queueMicrotask(() => this.onmessage({ data: JSON.stringify({ id: 1, result: { cookies: [
        { domain: '.claude.ai', name: 'sessionKey.0', value: 'SECRET', expires: now / 1000 + 60 },
      ] } }) }));
    }
    close() {}
  }
  const out = await readCookieMetadata(1, { WebSocketImpl: Socket, fetchImpl: async () => ({ json: async () => ({ webSocketDebuggerUrl: 'ws://fake' }) }) });
  assert.deepEqual(out, { loggedIn: true, expiresAt: new Date(now + 60_000).toISOString() });
  assert.ok(!JSON.stringify(out).includes('SECRET'));
});
