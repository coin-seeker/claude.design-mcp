import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSessionQuota, readSessionQuota } from '../src/artifacts/quota.mjs';

const now = Date.parse('2026-11-28T00:00:00Z');
const reset = '2026-12-01T00:00:00Z';
const usage = (weekly, fable) => ({ five_hour: null, seven_day: { utilization: weekly, resets_at: reset },
  limits: [{ kind: 'weekly_scoped', percent: fable, resets_at: reset, scope: { model: { display_name: 'Fable' } } }] });

for (const [weekly, fable] of [[32, 17], [100, 100]]) {
  test(`Given measured ${weekly}/${fable}, when parsed, then all quota fields match`, () => {
    const out = parseSessionQuota(usage(weekly, fable), { rate_limit_tier: 'default_claude_max_20x' }, now);
    assert.deepEqual(out, { fiveHourPct: null, fiveHourResetsAt: null, weeklyPct: weekly, weeklyResetsAt: reset,
      fableWeeklyPct: fable, fableWeeklyResetsAt: reset, tier: 'default_claude_max_20x', checkedAt: new Date(now).toISOString() });
  });
}
test('Given missing seven_day, when parsed, then weekly_all and five_hour are used', () => {
  const out = parseSessionQuota({ five_hour: { utilization: 42, resets_at: reset }, limits: [{ kind: 'weekly_all', percent: 71, resets_at: reset }] }, null, now);
  assert.deepEqual([out.weeklyPct, out.weeklyResetsAt, out.fiveHourPct, out.fableWeeklyPct], [71, reset, 42, null]);
});
test('Given rate_limits failure, when reading, then quota survives with null tier', async () => {
  const paths = [];
  const out = await readSessionQuota({ org: 'org' }, { now: () => now, designApiRequest: async (_s, method, path) => {
    paths.push([method, path]);
    if (path.endsWith('/rate_limits')) throw new Error('unavailable');
    return usage(32, 17);
  } });
  assert.equal(out.tier, null);
  assert.deepEqual(paths, [['GET', '/api/organizations/org/usage'], ['GET', '/api/organizations/org/rate_limits']]);
});
test('Given usage failure, when reading, then the failure propagates', async () => {
  await assert.rejects(readSessionQuota({ org: 'org' }, { designApiRequest: async () => { throw new Error('usage unavailable'); } }), /usage unavailable/);
});
