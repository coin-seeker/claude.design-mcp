import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allAccountStates, maskEmail, readAccountState, writeAccountState } from '../src/account-state.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'design-state-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { env: { CLAUDE_DESIGN_STATE_DIR: dir }, file: join(dir, 'account-status.json') };
}
test('Given a new state, when patched twice, then merged state persists privately', (t) => {
  const deps = fixture(t);
  writeAccountState('main', { loggedIn: true, emailMasked: 'abcdef@example.com' }, deps);
  writeAccountState('main', { expiresAt: '2026-12-01T00:00:00Z' }, deps);
  assert.deepEqual(readAccountState('main', deps), { loggedIn: true, emailMasked: 'abc•••@example.com', expiresAt: '2026-12-01T00:00:00Z' });
  assert.equal(statSync(deps.file).mode & 0o777, 0o600);
  assert.ok(!readFileSync(deps.file, 'utf8').includes('abcdef@'));
  assert.deepEqual(allAccountStates(deps).main, readAccountState('main', deps));
});
test('Given corrupt disk state, when read, then it is empty', (t) => {
  const deps = fixture(t);
  writeFileSync(deps.file, '{broken');
  assert.deepEqual(allAccountStates(deps), {});
  assert.equal(readAccountState('main', deps), null);
});
test('Given emails, when masked, then only three local chars survive and masking is idempotent', () => {
  assert.equal(maskEmail('ab@example.com'), 'ab•••@example.com');
  assert.equal(maskEmail('abc•••@example.com'), 'abc•••@example.com');
  assert.equal(maskEmail('invalid'), null);
});
