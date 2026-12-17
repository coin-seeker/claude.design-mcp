import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { artifactsAccounts, probeAccount } from '../src/artifacts/account-status.mjs';
import { readCookieMetadata } from '../src/artifacts/account-cookies.mjs';
import { NotLoggedInError } from '../src/session.mjs';

process.env.CLAUDE_DESIGN_SETTINGS_CONFIG = path.join(tmpdir(), randomUUID(), 'dashboard-settings.json');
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
  assert.deepEqual(d.calls.filter(([name]) => name === 'begin' || name === 'end'), []);
});
for (const options of [{}, { refresh: false, explicit: false }, { refresh: 1, explicit: 'yes' }]) {
  test(`Given signed-in Chrome and passive ${JSON.stringify(options)}, when polling, then cached quota survives without activity or API work`, async () => {
    const session = { weeklyPct: 77, tier: 'cached', checkedAt: '2026-11-27T00:00:00Z' };
    const requests = [];
    const d = deps({ readAccountState: () => ({ session, emailMasked: 'xyz•••@cache.test' }),
      readSessionQuota: async () => { requests.push('quota'); return { weeklyPct: 32 }; },
      designApiRequest: async () => { requests.push('bootstrap'); return {}; } });
    const out = await probeAccount('main', options, d);
    assert.deepEqual([out.session, out.emailMasked, out.stale, out.loggedIn], [session, 'xyz•••@cache.test', false, true]);
    assert.deepEqual(d.calls.filter(([name]) => ['begin', 'end', 'ensure'].includes(name)), []);
    assert.deepEqual(requests, []);
    assert.deepEqual(d.calls.find(([name]) => name === 'usage')[1], { account: 'main', cacheOnly: true });
  });
}
for (const options of [{}, { refresh: true }]) {
  test(`Given Chrome with no session cookie ${JSON.stringify(options)}, when probing, then logged out is a fresh observation`, async () => {
    const d = deps({ readAccountState: () => ({ session: { weeklyPct: 100 } }),
      readCookieMetadata: async () => ({ loggedIn: false, expiresAt: null }) });
    const out = await probeAccount('main', options, d);
    assert.equal(out.session, null);
    assert.equal(out.blockedScope, 'all');
    assert.deepEqual([out.loggedIn, out.stale, out.checkedAt], [false, false, new Date(now).toISOString()]);
    assert.equal(d.calls.filter(([name]) => name === 'ensure').length, 0);
  });
}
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
test('refresh without usage verifies the login but uses cached publish counts and skips quota errors', async () => {
  const d = deps({ readSessionQuota: async () => { d.calls.push(['quota']); return null; } });
  const { accounts } = await artifactsAccounts({ refresh: true, includeUsage: false, account: 'main' }, d);
  assert.deepEqual(d.calls.filter(([name]) => ['ensure', 'quota', 'usage'].includes(name)), [
    ['ensure'], ['usage', { account: 'main', cacheOnly: true }],
  ]);
  assert.equal(accounts[0].emailMasked, 'abc•••@example.com');
  assert.equal(Object.hasOwn(accounts[0], 'error'), false);
});
test('refresh with default usage still reports unknown quota and requests fresh counts', async () => {
  const d = deps({ readSessionQuota: async () => null });
  const { accounts } = await artifactsAccounts({ refresh: true, account: 'main' }, d);
  assert.equal(accounts[0].error, 'quota unknown');
  assert.deepEqual(d.calls.find(([name]) => name === 'usage')[1], { account: 'main' });
});
test('Given only main exceeds Fable quota, when listing accounts without a model, then sub is recommended', async () => {
  const d = deps({ readAccountState: (account) => ({ session: { fableWeeklyPct: account === 'main' ? 96 : 20 } }) });
  const out = await artifactsAccounts({}, d);
  assert.equal(out.recommended, 'sub');
  assert.equal(out.serverVersion, '0.25.2');
  assert.deepEqual(out.accounts.map((item) => item.blockedScope), ['fable', 'none']);
  assert.equal(out.model, 'fable-5.2');
  assert.match(out.accounts[0].blocked[0], /Fable weekly/);
  assert.deepEqual(out.thresholds, { autoSelect: true, ...thresholds });
});
test('Given auto-select switched off, when listing accounts, then recommendation is main like design_create', async () => {
  const d = deps({ readSelectionConfig: () => ({ autoSelect: false, thresholds }),
    probeAccount: async (account) => ({ account, blocked: account === 'main' ? ['weekly 100%'] : [] }) });
  const out = await artifactsAccounts({}, d);
  assert.equal(out.recommended, 'main');
  assert.deepEqual(out.accounts.find((item) => item.account === 'main').blocked, ['weekly 100%']);
});
test('Given stale cookie rejected by API, when probing, then logged out blocks selection', async () => {
  const d = deps({ ensureSession: async () => { throw new NotLoggedInError('expired'); } });
  const out = await probeAccount('main', { refresh: true }, d);
  assert.equal(out.expiresAt, null);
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
test('Given explicit account without refresh, when probing signed-in Chrome, then verification and activity remain active', async () => {
  const d = deps();
  const out = await probeAccount('main', { explicit: true }, d);
  assert.equal(out.session.weeklyPct, 32);
  assert.equal(out.emailMasked, 'abc•••@example.com');
  assert.deepEqual(d.calls.filter(([name]) => ['begin', 'end', 'ensure'].includes(name)), [['begin', 'main'], ['ensure'], ['end', 'main']]);
});
test('Given cookie read failure on a passive poll, when probing, then state remains stale without activity', async () => {
  const d = deps({ readCookieMetadata: async () => { throw new Error('busy'); } });
  const out = await probeAccount('main', {}, d);
  assert.equal(out.stale, true);
  assert.deepEqual(d.calls.filter(([name]) => ['begin', 'end', 'ensure'].includes(name)), []);
});
async function metadata(expiries) {
  class Socket {
    constructor() { queueMicrotask(() => this.onopen()); }
    send(raw) {
      assert.equal(JSON.parse(raw).method, 'Storage.getCookies');
      queueMicrotask(() => this.onmessage({ data: JSON.stringify({ id: 1, result: { cookies: [
        ...expiries.map((expires) => ({ domain: '.claude.ai', name: 'sessionKey.0', value: 'SECRET', expires })),
        { domain: 'notclaude.ai', name: 'sessionKey', expires: -1 },
      ] } }) }));
    }
    close() {}
  }
  return readCookieMetadata(1, { now: () => now, WebSocketImpl: Socket, fetchImpl: async () => ({ json: async () => ({ webSocketDebuggerUrl: 'ws://fake' }) }) });
}
test('Given mixed browser cookies, only the earliest future expiry leaves the boundary', async () => {
  const out = await metadata([0, now / 1000 - 1, now / 1000 + 120, now / 1000 + 60]);
  assert.deepEqual(out, { loggedIn: true, expiresAt: new Date(now + 60_000).toISOString() });
  assert.ok(!JSON.stringify(out).includes('SECRET'));
});
for (const expires of [-1, 0, now / 1000 - 1, now / 1000, undefined]) {
  test(`cookie metadata handles expires=${expires}`, async () => {
    assert.deepEqual(await metadata([expires]), { loggedIn: expires === -1 || expires === 0, expiresAt: null });
  });
}
test('Given busy Chrome responding after 1.5 seconds, when reading cookies, then the default timeout permits the response', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const opened = Promise.withResolvers();
  let socket;
  class Socket {
    constructor() { socket = this; queueMicrotask(() => this.onopen()); }
    send() { opened.resolve(); }
    close() {}
  }
  const pending = readCookieMetadata(1, { WebSocketImpl: Socket,
    fetchImpl: async () => ({ json: async () => ({ webSocketDebuggerUrl: 'ws://fake' }) }) });
  pending.catch(() => {});
  await opened.promise;
  t.mock.timers.tick(1_500);
  socket.onmessage({ data: JSON.stringify({ id: 1, result: { cookies: [] } }) });
  assert.deepEqual(await pending, { loggedIn: false, expiresAt: null });
});
