import { designApiRequest } from './api.mjs';

const percent = (value) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const iso = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;

export function parseSessionQuota(usageJson, rateLimitsJson, now) {
  const limits = Array.isArray(usageJson?.limits) ? usageJson.limits : [];
  const weekly = limits.find((item) => item.kind === 'weekly_all');
  const fable = limits.find((item) => item.kind === 'weekly_scoped' && /fable/i.test(item.scope?.model?.display_name ?? ''));
  return {
    fiveHourPct: percent(usageJson?.five_hour?.utilization),
    fiveHourResetsAt: iso(usageJson?.five_hour?.resets_at),
    weeklyPct: percent(usageJson?.seven_day?.utilization) ?? percent(weekly?.percent),
    weeklyResetsAt: iso(usageJson?.seven_day?.resets_at) ?? iso(weekly?.resets_at),
    fableWeeklyPct: percent(fable?.percent),
    fableWeeklyResetsAt: iso(fable?.resets_at),
    tier: typeof rateLimitsJson?.rate_limit_tier === 'string' ? rateLimitsJson.rate_limit_tier : null,
    checkedAt: new Date(now).toISOString(),
  };
}

export async function readSessionQuota(scoped, overrides = {}) {
  const deps = { designApiRequest, now: Date.now, ...overrides };
  const root = `/api/organizations/${encodeURIComponent(scoped.org)}`;
  const usage = await deps.designApiRequest(scoped, 'GET', `${root}/usage`);
  const tier = await deps.designApiRequest(scoped, 'GET', `${root}/rate_limits`).catch(() => null);
  return parseSessionQuota(usage, tier, deps.now());
}
