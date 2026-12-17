import test from 'node:test';
import assert from 'node:assert/strict';
import { currentAccount, withAccount } from '../src/accounts.mjs';
import { artifactsUsage, countPublishes, isPublishInput, resetUsageMemory, utcDay } from '../src/artifacts/usage.mjs';
import { ARTIFACTS_IMPL, STANDALONE_IMPL, buildTools } from '../src/tools.mjs';
import { markUsageDirty, resetDirty, scheduleRecount } from '../src/artifacts/usage-dirty.mjs';

const NOW = Date.parse('2026-10-20T03:00:00Z');
const MIDNIGHT = Date.parse('2026-10-20T00:00:00Z');
const use = (id, input, at = '2026-10-20T01:00:00Z') => ({ created_at: at, payload: { message: { content: [{ type: 'tool_use', name: 'Artifact', id, input }] } } });
const result = (id, text, at = '2026-10-20T01:00:01Z') => ({ created_at: at, payload: { message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } } });

test('Given Artifact inputs, when classifying, then publish and action-less file writes count but read/list do not', () => {
  assert.equal(isPublishInput({ action: 'publish', edits: [] }), true);
  assert.equal(isPublishInput({ file_path: '/x/a.html', root: '/x', url: 'u' }), true);
  assert.equal(isPublishInput({ root: '/x', files: { 'project/a.html': 'project/a.html' } }), true);
  assert.equal(isPublishInput({ action: 'read', path: 'a' }), false);
  assert.equal(isPublishInput({ action: 'list' }), false);
});

test('Given session events, when counting, then 429-rejected and pre-midnight publishes are excluded', () => {
  const events = [
    result('t3', 'Error: publish 429: daily publish limit for your plan reached (200)'),
    use('t3', { action: 'publish', file_path: 'c' }),
    use('t2', { file_path: 'b' }),
    use('t1', { action: 'publish', file_path: 'a' }),
    use('t0', { action: 'publish', file_path: 'old' }, '2026-10-19T23:59:59Z'),
    use('r1', { action: 'read', path: 'a' }),
  ];
  assert.deepEqual(countPublishes(events, MIDNIGHT), { publishes: 2, rejections: 1 });
});

test('Given a time, when computing the UTC day, then reset is the next UTC midnight', () => {
  assert.deepEqual(utcDay(NOW), { day: '2026-10-20', start: MIDNIGHT, resetsAt: '2026-10-21T00:00:00.000Z' });
});

function deps(patch = {}) {
  const requests = [];
  return {
    requests,
    ensureSession: async () => ({ org: 'org' }), withRpcPage: async (_s, fn) => fn({}),
    withAccount: async (_account, fn) => fn(), listAccounts: () => ['main', 'sub'],
    accountConfig: (name) => ({ port: name === 'main' ? 9377 : 9378, profile: `/tmp/claude-design-test-${name}` }),
    readChromeMode: () => 'headless',
    resolveTypeSlugs: async () => ({ design: 'd', designSystem: 'ds' }),
    frameRequest: async (_s, _m, url) => {
      requests.push(url);
      return { artifacts: url.includes('type=d&') ? [
        { id: 'a1', title: 'today', updated_at: '2026-10-20T01:00:00Z', last_edit: { cowork: ['cse_1'] } },
        { id: 'a2', title: 'yesterday', updated_at: '2026-10-19T10:00:00Z', last_edit: { cowork: ['cse_2'] } },
        { id: 'a3', title: 'chat only', updated_at: '2026-10-20T02:00:00Z' },
      ] : [] };
    },
    ccrRequest: async (_s, url) => {
      requests.push(url);
      return { data: [use('p2', { file_path: 'b' }), use('p1', { action: 'publish' }), use('old', { action: 'publish' }, '2026-10-19T20:00:00Z')], next_cursor: 'more' };
    },
    fetchImpl: async (url) => ({ ok: url.includes(':9377/') }),
    readCache: () => ({}), writeCache: () => {}, now: () => NOW,
    readAccountState: () => null,
    readIndex: () => ({ byArtifact: {} }), readSessionQuota: async () => null, writeAccountState: () => {},
    readSelectionConfig: () => ({ thresholds: { publishPct: 95, fiveHourPct: 95, weeklyPct: 95, fableWeeklyPct: 95 } }),
    ...patch,
  };
}

test('Given a logged-out account, when reporting cached usage, then all models are blocked', async () => {
  resetUsageMemory();
  const d = deps({ readAccountState: () => ({ loggedIn: false }) });
  const [out] = (await artifactsUsage({ account: 'main', cacheOnly: true }, d)).accounts;
  assert.ok(out.blocked.includes('not logged in'));
  assert.equal(out.blockedScope, 'all');
});

test('Given stale logged-out state, when an explicit recount succeeds, then the account is not blocked as logged out', async () => {
  resetUsageMemory();
  const d = deps({ readAccountState: () => ({ loggedIn: false }) });
  const [out] = (await artifactsUsage({ account: 'main', refresh: true }, d)).accounts;
  assert.equal(out.stale, false);
  assert.ok(!out.blocked.includes('not logged in'));
  assert.equal(out.blockedScope, 'none');
});

test('Given interleaved recounts, when sub finishes before main, then both accounts survive', async () => {
  resetUsageMemory();
  let store = {};
  const recount = (account) => {
    const gate = Promise.withResolvers();
    const d = deps({ readCache: () => ({ ...store }), writeCache: (accounts) => { store = accounts; },
      ensureSession: () => gate.promise });
    return { done: artifactsUsage({ account, refresh: true }, d), release: () => gate.resolve({ org: account }) };
  };
  const main = recount('main');
  const sub = recount('sub');
  sub.release();
  await sub.done;
  main.release();
  await main.done;
  assert.deepEqual(Object.keys(store).sort(), ['main', 'sub']);
});

test('Given no account, when counting, then running Chromes are recounted and others return the stale cache', async () => {
  resetUsageMemory();
  const d = deps({ readCache: () => ({ sub: { day: '2026-10-20', publishes: 12, projects: [], unresolved: 0, checkedAt: '2026-10-20T00:30:00.000Z' } }) });
  const out = await artifactsUsage({}, d);
  assert.equal(out.limit, 200);
  assert.equal(out.resetsAt, '2026-10-21T00:00:00.000Z');
  const [main, sub] = out.accounts;
  assert.deepEqual({ ...main, checkedAt: undefined }, { account: 'main', publishes: 2, remaining: 198, limitHit: false, projects: [{ projectId: 'a1', name: 'today', publishes: 2 }], unresolved: 1, checkedAt: undefined, stale: false, session: null, blocked: [], blockedScope: 'none' });
  assert.deepEqual([sub.account, sub.publishes, sub.remaining, sub.stale], ['sub', 12, 188, true]);
  assert.equal(d.requests.filter((url) => url.includes('/events')).length, 1, 'pages stop once an event predates midnight');
});

test('Given a visible login window, when polling, then cached usage is stale and no session is opened', async () => {
  resetUsageMemory();
  let sessions = 0;
  const d = deps({
    readCache: () => ({ main: { day: '2026-10-20', publishes: 17, checkedAt: '2026-10-20T01:00:00Z' } }),
    readChromeMode: async (profile) => profile === '/tmp/claude-design-test-main' ? 'visible' : 'headless',
    ensureSession: async () => { sessions++; return {}; },
  });
  const [main] = (await artifactsUsage({}, d)).accounts;
  assert.equal(sessions, 0);
  assert.deepEqual([main.publishes, main.stale], [17, true]);
});

test('Given two running accounts, when polling, then both enter the listing barrier before either finishes', async () => {
  resetUsageMemory();
  const entered = new Set();
  const barrier = Promise.withResolvers();
  const d = deps({ withAccount, fetchImpl: async () => ({ ok: true }), frameRequest: async () => {
    entered.add(currentAccount());
    if (entered.size === 2) barrier.resolve();
    await barrier.promise;
    return { artifacts: [] };
  } });
  const release = setImmediate(() => barrier.reject(new Error('Accounts did not enter together')));
  const out = await artifactsUsage({}, d);
  clearImmediate(release);
  assert.deepEqual(out.accounts.map(({ account, stale }) => [account, stale]), [['main', false], ['sub', false]]);
});

test('Given simultaneous polls, when recounting, then each account opens one session and lists each type once', async () => {
  resetUsageMemory();
  const sessions = [];
  const listings = [];
  const d = deps({ withAccount, fetchImpl: async () => ({ ok: true }),
    ensureSession: async () => { sessions.push(currentAccount()); return {}; },
    frameRequest: async (_s, _m, url) => {
      listings.push(`${currentAccount()}:${new URL(url, 'https://example.org').searchParams.get('type')}`);
      return { artifacts: [] };
    },
  });
  const [first, second] = await Promise.all([artifactsUsage({}, d), artifactsUsage({}, d)]);
  assert.deepEqual(sessions.sort(), ['main', 'sub']);
  assert.deepEqual(listings.sort(), ['main:d', 'main:ds', 'sub:d', 'sub:ds']);
  assert.deepEqual(first, second);
});

test('Given a fresh count, when asked again within 5 minutes, then the cache answers without browser calls', async () => {
  resetUsageMemory();
  let now = NOW;
  const d = deps({ now: () => now, fetchImpl: async () => ({ ok: true }) });
  await artifactsUsage({ account: 'main' }, d);
  const before = d.requests.length;
  now += 60_000;
  const again = await artifactsUsage({ account: 'main' }, d);
  assert.equal(d.requests.length, before);
  assert.equal(again.accounts[0].publishes, 2);
  await artifactsUsage({ account: 'main', refresh: true }, d);
  assert.ok(d.requests.length > before);
});

test('Given a cache from yesterday, when the Chrome is down, then today shows zero publishes', async () => {
  resetUsageMemory();
  const d = deps({ listAccounts: () => ['sub'], readCache: () => ({ sub: { day: '2026-10-19', publishes: 200, projects: [], checkedAt: '2026-10-19T23:00:00.000Z' } }) });
  const [sub] = (await artifactsUsage({}, d)).accounts;
  assert.deepEqual([sub.publishes, sub.remaining, sub.limitHit, sub.checkedAt, sub.stale], [0, 200, false, null, true]);
});

test('Given a 429 rejection today, when presenting, then the account is exhausted even if counts fall short', async () => {
  resetUsageMemory();
  const d = deps({ listAccounts: () => ['main'], ccrRequest: async () => ({ data: [result('x', 'publish 429: daily publish limit'), use('x', { action: 'publish' }), use('y', { file_path: 'a' })], next_cursor: null }) });
  const [main] = (await artifactsUsage({}, d)).accounts;
  assert.deepEqual([main.publishes, main.remaining, main.limitHit], [1, 0, true]);
});

test('Given the tool registry, when listing, then design_usage is exposed for artifacts and rejected on standalone', async () => {
  assert.equal(ARTIFACTS_IMPL.design_usage, artifactsUsage);
  assert.ok(buildTools('artifacts').find((tool) => tool.name === 'design_usage')?.inputSchema.properties.refresh);
  await assert.rejects(STANDALONE_IMPL.design_usage({}), /requires the artifacts backend/);
});

test('Given chat tools, when counting, then only publish_files and copy_file consume publishes', () => {
  const events = ['publish_files', 'copy_file', 'upload_asset', 'read_file', 'list_files'].map((name) => ({
    created_at: '2026-10-20T01:00:00Z', payload: { message: { content: [{ type: 'tool_use', id: name, name: `mcp__claude-artifacts__${name}`, input: {} }] } },
  }));
  assert.deepEqual(countPublishes(events, MIDNIGHT), { publishes: 2, rejections: 0 });
});
test('Given indexed chat-only artifacts sharing a session, when counted, then they resolve once and quota persists', async () => {
  resetUsageMemory();
  const saved = [];
  const session = { weeklyPct: 100, weeklyResetsAt: 'next', fiveHourPct: null };
  const d = deps({ frameRequest: async () => ({ artifacts: [] }),
    readIndex: () => ({ byArtifact: {
      a: { workspaceSessionId: 'chat', submittedAt: '2026-10-20T01:00:00Z' },
      b: { workspaceSessionId: 'chat', submittedAt: '2026-10-20T01:00:00Z', account: 'main' },
      other: { workspaceSessionId: 'excluded', submittedAt: '2026-10-20T01:00:00Z', account: 'sub' },
    } }), readSessionQuota: async () => session, writeAccountState: (...args) => saved.push(args) });
  const [out] = (await artifactsUsage({ account: 'main' }, d)).accounts;
  assert.deepEqual([out.publishes, out.unresolved, d.requests.length], [2, 0, 1]);
  assert.deepEqual(out.session, session);
  assert.match(out.blocked[0], /weekly.*100.*95/);
  assert.deepEqual(saved, [['main', { session }]]);
});
test('Given only Fable quota is exhausted, when reporting usage, then it blocks the default model', async () => {
  resetUsageMemory();
  const d = deps({ readSessionQuota: async () => ({ weeklyPct: 69, fableWeeklyPct: 100 }) });
  const [out] = (await artifactsUsage({ account: 'main' }, d)).accounts;
  assert.match(out.blocked[0], /Fable weekly.*100.*95/);
  assert.equal(out.blockedScope, 'fable');
});
test('Given transient quota failure, when recounting publishes, then account-state retains its last known quota', async () => {
  resetUsageMemory();
  const session = { weeklyPct: 77, checkedAt: '2026-10-20T02:00:00Z' };
  let state = { session };
  const saved = [];
  const d = deps({ readSessionQuota: async () => { throw new Error('temporary quota failure'); },
    writeAccountState: (account, patch) => { saved.push([account, patch]); state = { ...state, ...patch }; } });
  const [out] = (await artifactsUsage({ account: 'main' }, d)).accounts;
  assert.equal(out.publishes, 2);
  assert.deepEqual(state.session, session);
  assert.deepEqual(saved, []);
});
test('Given a dirty one-minute cache, when requested, then usage is recounted', async () => {
  resetUsageMemory(); resetDirty();
  let now = NOW;
  const d = deps({ now: () => now });
  await artifactsUsage({ account: 'main' }, d);
  const before = d.requests.length;
  now += 60_000;
  markUsageDirty('main', { now: () => now - 1 });
  await artifactsUsage({ account: 'main' }, d);
  assert.ok(d.requests.length > before);
  resetDirty();
});
test('Given three recount requests in flight, when released, then only one queued recount runs', async () => {
  resetDirty();
  let release;
  let finish;
  let calls = 0;
  const first = new Promise((resolve) => { release = resolve; });
  const done = new Promise((resolve) => { finish = resolve; });
  const run = async () => { calls++; if (calls === 1) await first; else finish(); };
  scheduleRecount('main', run); scheduleRecount('main', run); scheduleRecount('main', run);
  release(); await done;
  assert.equal(calls, 2);
});
