import test from 'node:test';
import assert from 'node:assert/strict';
import { blockedReasons, familyOf, readSelectionConfig } from '../src/artifacts/account-select.mjs';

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
  assert.equal(familyOf(), 'opus');
  assert.equal(familyOf('fable'), 'fable');
  assert.throws(() => familyOf('bogus'), /Unknown model/);
});
