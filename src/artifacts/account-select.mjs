import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { resolveOptionalModel } from '../model.mjs';
import { listAccounts } from '../accounts.mjs';
import { probeAccount } from './account-status.mjs';
import { artifactsUsage, utcDay } from './usage.mjs';

const DEFAULT_THRESHOLDS = { publishPct: 95, fiveHourPct: 95, weeklyPct: 95, fableWeeklyPct: 95 };

export function readSelectionConfig(overrides = {}) {
  const { env = process.env, readFile = readFileSync } = overrides;
  const file = env.CLAUDE_DESIGN_SELECTION_CONFIG || path.join(env.XDG_DATA_HOME || path.join(homedir(), '.local/share'), 'opencode-dashboard/auto-switch.json');
  let config;
  try { config = JSON.parse(readFile(file, 'utf8'))?.claudeDesign; } catch { /* Missing or invalid settings use per-field defaults. */ }
  const thresholds = Object.fromEntries(Object.entries(DEFAULT_THRESHOLDS).map(([key, fallback]) => {
    const value = config?.thresholds?.[key];
    return [key, Number.isInteger(value) && value >= 1 && value <= 100 ? value : fallback];
  }));
  return { autoSelect: typeof config?.autoSelect === 'boolean' ? config.autoSelect : true, thresholds };
}

export const familyOf = (model) => resolveOptionalModel(model).family;

export function blockedReasons(status, { family = familyOf(), turns }, thresholds) {
  const reasons = [];
  if (status.loggedIn === false) reasons.push('not logged in');
  const publish = status.publish;
  const pct = publish.publishes / publish.limit * 100;
  if (publish.limitHit || pct >= thresholds.publishPct || publish.remaining < turns * 10) {
    reasons.push(`publish ${publish.publishes}/${publish.limit} (${pct}%, threshold ${thresholds.publishPct}%); remaining ${publish.remaining}, required ${turns * 10}; resets at ${publish.resetsAt ?? 'unknown'}`);
  }
  const session = status.session;
  for (const [label, value, threshold, reset] of [
    ['weekly', session?.weeklyPct, thresholds.weeklyPct, session?.weeklyResetsAt],
    ['5-hour', session?.fiveHourPct, thresholds.fiveHourPct, session?.fiveHourResetsAt],
    ...(family === 'fable' ? [['Fable weekly', session?.fableWeeklyPct, thresholds.fableWeeklyPct, session?.fableWeeklyResetsAt]] : []),
  ]) {
    if (typeof value === 'number' && value >= threshold) reasons.push(`${label} ${value}% (threshold ${threshold}%); resets at ${reset ?? 'unknown'}`);
  }
  return reasons;
}

export function blockScope(status, { turns = 1 } = {}, thresholds) {
  if (blockedReasons(status, { family: null, turns }, thresholds).length) return 'all';
  if (blockedReasons(status, { family: 'fable', turns }, thresholds).length) return 'fable';
  return 'none';
}

export async function selectAccount({ model, turns = 1 } = {}, overrides = {}) {
  const deps = { readSelectionConfig, listAccounts, probeAccount, artifactsUsage, now: Date.now, ...overrides };
  const config = deps.readSelectionConfig();
  if (!config.autoSelect) return { auto: true, account: 'main', skipped: [] };
  const family = familyOf(model);
  const skipped = [];
  for (const account of deps.listAccounts()) {
    const status = await deps.probeAccount(account, { refresh: true, explicit: true, family }, deps);
    const usage = await deps.artifactsUsage({ account,
      ...(status.loginWindowOpen || status.loggedIn === false ? { cacheOnly: true } : {}) });
    const publish = usage.accounts.find((item) => item.account === account);
    const blocked = blockedReasons({ ...status, publish: { ...publish, limit: usage.limit, resetsAt: usage.resetsAt } }, { family, turns }, config.thresholds);
    if (!blocked.length) return { auto: true, account, skipped };
    skipped.push({ account, blocked });
  }
  const reasons = skipped.map(({ account, blocked }) => `${account} — ${blocked.join('; ')}`).join('; ');
  throw new Error(`No Claude Design account is available for ${family}: ${reasons}. Publish limits reset at ${utcDay(deps.now()).resetsAt} (09:00 KST); thresholds are set in the dashboard auto-switch settings.`);
}
