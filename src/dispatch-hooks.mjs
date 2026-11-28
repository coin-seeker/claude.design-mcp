import { VARIANTS_MAX_COUNT } from './variants.mjs';
import { markUsageDirty, scheduleRecount } from './artifacts/usage.mjs';

const MUTATIONS = new Set(['design_create', 'design_iterate', 'design_edit', 'design_variants', 'design_system_sync']);
const TERMINAL = new Set(['done', 'no_output', 'interrupted', 'stalled']);

export function needsAutoAccount(name, args, backend) {
  return backend === 'artifacts' && ['design_create', 'design_variants'].includes(name) && args.account === undefined && !args.projectId;
}

export function turnsFor(name, args) {
  return name === 'design_variants' ? Math.max(1, Math.min(VARIANTS_MAX_COUNT, Number(args.count) || 3)) : 1;
}

export function afterDispatch(name, args, result, account, overrides = {}) {
  const deps = { markUsageDirty, scheduleRecount, ...overrides };
  if (MUTATIONS.has(name)) deps.markUsageDirty(account);
  if ((name === 'design_check' && TERMINAL.has(result?.status))
    || (['design_create', 'design_iterate'].includes(name) && args.wait !== false)) deps.scheduleRecount(account);
}
