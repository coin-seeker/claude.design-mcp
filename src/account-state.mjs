import { mkdirSync, chmodSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { expandHome } from './helpers.mjs';

const memory = new Map();
const fields = ['loggedIn', 'expiresAt', 'emailMasked', 'session', 'checkedAt'];
const filePath = (deps) => path.join(expandHome((deps.env ?? process.env).CLAUDE_DESIGN_STATE_DIR || '~/.cache/claude-design-mcp'), 'account-status.json');

export function maskEmail(email) {
  if (typeof email !== 'string') return null;
  const match = /^([^@]+)@([^@\s]+)$/.exec(email);
  return match ? `${match[1].replace(/•/g, '').slice(0, 3)}•••@${match[2]}` : null;
}

function clean(patch) {
  const result = Object.fromEntries(fields.filter((key) => Object.hasOwn(patch, key)).map((key) => [key, patch[key]]));
  if (Object.hasOwn(result, 'emailMasked')) result.emailMasked = maskEmail(result.emailMasked);
  return result;
}

export function allAccountStates(deps = {}) {
  const file = filePath(deps);
  if (memory.has(file)) return structuredClone(memory.get(file));
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed?.v !== 1 || !parsed.accounts || typeof parsed.accounts !== 'object' || Array.isArray(parsed.accounts)) return {};
    const accounts = Object.fromEntries(Object.entries(parsed.accounts)
      .filter(([, value]) => value && typeof value === 'object').map(([name, value]) => [name, clean(value)]));
    memory.set(file, accounts);
    return structuredClone(accounts);
  } catch (error) {
    if (error instanceof SyntaxError || error?.code === 'ENOENT') return {};
    throw error;
  }
}

export function readAccountState(account, deps = {}) {
  return allAccountStates(deps)[account] ?? null;
}

export function writeAccountState(account, patch, deps = {}) {
  const file = filePath(deps);
  const accounts = allAccountStates(deps);
  accounts[account] = { ...accounts[account], ...clean(patch) };
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  chmodSync(path.dirname(file), 0o700);
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify({ v: 1, accounts }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, file);
    memory.set(file, accounts);
  } finally {
    rmSync(temporary, { force: true });
  }
}
