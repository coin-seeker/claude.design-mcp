import test from 'node:test';
import assert from 'node:assert/strict';
import { blockedReasons, blockScope, familyOf, readSelectionConfig, selectAccount } from '../src/artifacts/account-select.mjs';

const thresholds = { publishPct: 95, fiveHourPct: 95, weeklyPct: 95, fableWeeklyPct: 95 };
const reset = '2026-12-01T00:00:00Z';
const status = (patch = {}) => ({ loggedIn: true, publish: { publishes: 10, limit: 200, remaining: 190, limitHit: false, resetsAt: reset }, session: null, ...patch });
const request = { family: 'opus', turns: 1 };

test('Given missing config, when read, then defaults and the XDG path apply', () => {
  let path;
  const config = readSelectionConfig({ env: { XDG_DATA_HOME: '/data' }, readFile: (file) => { path = file; throw new Error('missing'); } });
  assert.deepEqual(config, { autoSelect: true, thresholds });
  assert.equal(path, '/data/opencode-dashboard/auto-switch.json');
});
test('Given invalid partial config, when read, then each field falls back separately', () => {
  const config = readSelectionConfig({ env: { CLAUDE_DESIGN_SELECTION_CONFIG: '/config' }, readFile: (file) => {
    assert.equal(file, '/config');
    return JSON.stringify({ claudeDesign: { autoSelect: false, thresholds: { publishPct: 81, fiveHourPct: 0, weeklyPct: 95.5, fableWeeklyPct: 100 } } });
  } });
  assert.deepEqual(config, { autoSelect: false, thresholds: { publishPct: 81, fiveHourPct: 95, weeklyPct: 95, fableWeeklyPct: 100 } });
});
test('Given exhausted weekly quota, when blocked, then reason includes measurement threshold reset', () => {
  const reasons = blockedReasons(status({ session: { weeklyPct: 100, weeklyResetsAt: reset, fiveHourPct: null } }), request, thresholds);
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /weekly.*100.*95.*2026-12-01/);
});
test('Given Fable quota, when model changes, then only Fable blocks', () => {
  const input = status({ session: { fableWeeklyPct: 96, fableWeeklyResetsAt: reset, weeklyPct: 32, fiveHourPct: null } });
  assert.deepEqual(blockedReasons(input, request, thresholds), []);
  assert.match(blockedReasons(input, { family: 'fable', turns: 1 }, thresholds)[0], /Fable weekly.*96.*95/);
});
for (const [scope, session] of [['none', null], ['fable', { fableWeeklyPct: 100 }], ['all', { weeklyPct: 100, fableWeeklyPct: 100 }]]) {
  test(`Given quota ${JSON.stringify(session)}, when classifying blocks, then scope is ${scope}`, () => {
    assert.equal(blockScope(status({ session }), {}, thresholds), scope);
  });
}
test('Given insufficient publish headroom, when variants requested, then publish blocks', () => {
  assert.match(blockedReasons(status({ publish: { publishes: 180, limit: 200, remaining: 20, resetsAt: reset } }), { family: 'opus', turns: 3 }, thresholds)[0], /publish.*180.*95.*30.*2026-12-01/);
});
test('Given unknown quota, when logged in, then no quota block is invented', () => {
  assert.deepEqual(blockedReasons(status(), request, thresholds), []);
  assert.deepEqual(blockedReasons(status({ session: { fiveHourPct: null } }), request, thresholds), []);
});
test('Given logged out status, when evaluated, then not logged in is reported', () => {
  assert.ok(blockedReasons(status({ loggedIn: false }), request, thresholds).includes('not logged in'));
});
test('Given model inputs, when resolving family, then default and validation match model parser', () => {
  assert.equal(familyOf(), 'fable');
  assert.equal(familyOf('fable'), 'fable');
  assert.throws(() => familyOf('bogus'), /Unknown model/);
});

function selectionDeps(sessions = {}) {
  const probed = [];
  return { probed, readSelectionConfig: () => ({ autoSelect: true, thresholds }), listAccounts: () => ['main', 'sub', 'sub2'],
    probeAccount: async (account, options) => { probed.push(account); assert.equal(options.refresh, true); return status({ session: sessions[account] ?? null }); },
    artifactsUsage: async ({ account }) => ({ limit: 200, resetsAt: reset, accounts: [{ account, ...status().publish }] }),
    now: () => Date.parse('2026-11-28T00:00:00Z') };
}
test('Given eligible main, when selecting, then later accounts are never probed', async () => {
  const d = selectionDeps();
  assert.deepEqual(await selectAccount({}, d), { auto: true, account: 'main', skipped: [] });
  assert.deepEqual(d.probed, ['main']);
});
test('Given main weekly exhausted, when selecting, then sub wins with skipped reasons', async () => {
  const d = selectionDeps({ main: { weeklyPct: 100, weeklyResetsAt: reset } });
  const out = await selectAccount({}, d);
  assert.equal(out.account, 'sub');
  assert.equal(out.skipped[0].account, 'main');
  assert.match(out.skipped[0].blocked[0], /100.*95/);
  assert.deepEqual(d.probed, ['main', 'sub']);
});
test('Given main Fable exhausted only, when selecting Fable versus opus, then only Fable skips main', async () => {
  const d = selectionDeps({ main: { weeklyPct: 32, fableWeeklyPct: 96, fableWeeklyResetsAt: reset } });
  assert.equal((await selectAccount({}, d)).account, 'sub');
  assert.equal((await selectAccount({ model: 'fable' }, d)).account, 'sub');
  assert.equal((await selectAccount({ model: 'opus' }, d)).account, 'main');
});
test('Given every account exhausted, when selecting, then the exact error template includes every account', async () => {
  const exhausted = { weeklyPct: 100, weeklyResetsAt: reset };
  const d = selectionDeps({ main: exhausted, sub: exhausted, sub2: exhausted });
  await assert.rejects(selectAccount({ model: 'fable' }, d), /^Error: No Claude Design account is available for fable: main — .*; sub — .*; sub2 — .*\. Publish limits reset at 2026-11-29T00:00:00.000Z \(09:00 KST\); thresholds are set in the dashboard auto-switch settings\.$/);
});
test('Given auto selection disabled, when selecting, then no quota probes occur', async () => {
  const d = selectionDeps();
  d.readSelectionConfig = () => ({ autoSelect: false, thresholds });
  assert.deepEqual(await selectAccount({}, d), { auto: true, account: 'main', skipped: [] });
  assert.deepEqual(d.probed, []);
});
test('Given visible login window, when selecting, then usage must remain cache-only', async () => {
  const d = selectionDeps();
  d.probeAccount = async () => ({ ...status(), loginWindowOpen: true });
  const usage = d.artifactsUsage;
  d.artifactsUsage = async (args) => { assert.equal(args.cacheOnly, true); return usage(args); };
  assert.equal((await selectAccount({}, d)).account, 'main');
});
