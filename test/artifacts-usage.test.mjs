import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactsUsage, countPublishes, isPublishInput, resetUsageMemory, utcDay } from '../src/artifacts/usage.mjs';
import { ARTIFACTS_IMPL, STANDALONE_IMPL, buildTools } from '../src/tools.mjs';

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
    withAccount: async (_account, fn) => fn(), listAccounts: () => ['main', 'sub'], accountConfig: (name) => ({ port: name === 'main' ? 9377 : 9378 }),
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
    ...patch,
  };
}

test('Given no account, when counting, then running Chromes are recounted and others return the stale cache', async () => {
  resetUsageMemory();
  const d = deps({ readCache: () => ({ sub: { day: '2026-10-20', publishes: 12, projects: [], unresolved: 0, checkedAt: '2026-10-20T00:30:00.000Z' } }) });
  const out = await artifactsUsage({}, d);
  assert.equal(out.limit, 200);
  assert.equal(out.resetsAt, '2026-10-21T00:00:00.000Z');
  const [main, sub] = out.accounts;
  assert.deepEqual({ ...main, checkedAt: undefined }, { account: 'main', publishes: 2, remaining: 198, limitHit: false, projects: [{ projectId: 'a1', name: 'today', publishes: 2 }], unresolved: 1, checkedAt: undefined, stale: false });
  assert.deepEqual([sub.account, sub.publishes, sub.remaining, sub.stale], ['sub', 12, 188, true]);
  assert.equal(d.requests.filter((url) => url.includes('/events')).length, 1, 'pages stop once an event predates midnight');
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
