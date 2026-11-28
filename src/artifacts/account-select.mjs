import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { resolveOptionalModel } from '../model.mjs';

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

export function blockedReasons(status, { family, turns }, thresholds) {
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
