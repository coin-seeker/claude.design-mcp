import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, afterEach, beforeEach } from 'node:test';
import { artifactsAccounts } from '../src/artifacts/account-status.mjs';
import { projectEffort, readClaudeDesignDefaults, rememberProjectEffort, resolveEffort, resolveOptionalModel } from '../src/model.mjs';
import { design_create, design_variants } from '../src/standalone-tools.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'design-defaults-'));
const file = path.join(dir, 'dashboard-settings.json');
// `node --test test/` may share one process across test files, and every file points the
// override at its own path on import. Re-point it before each test here and drop the file
// afterwards, so no other file's test ever reads these settings.
beforeEach(() => {
  process.env.CLAUDE_DESIGN_SETTINGS_CONFIG = file;
  rmSync(file, { force: true });
});
afterEach(() => rmSync(file, { force: true }));
after(() => rmSync(dir, { recursive: true }));

const opus = 'anthropic/claude-opus-5-5';
function save(model = opus, effort = 'high') {
  writeFileSync(file, JSON.stringify({ claudeDesignDefaultModel: model, claudeDesignDefaultEffort: effort }));
}

test('without a config override, XDG settings supply the canonical model and normalized effort', () => {
  const defaults = readClaudeDesignDefaults({ env: { XDG_DATA_HOME: dir }, readFile: (filename) => {
    assert.equal(filename, path.join(dir, 'opencode-dashboard/dashboard-settings.json'));
    return JSON.stringify({ claudeDesignDefaultModel: opus, claudeDesignDefaultEffort: 'Maximum' });
  } });
  assert.deepEqual(defaults, { model: opus, effort: 'max' });
});

test('dashboard changes take effect on the next request without reloading the module', () => {
  save();
  const request = resolveOptionalModel();
  assert.deepEqual(request, { family: 'opus', version: '5.5' });
  assert.equal(resolveEffort(request), 'high');
  save('anthropic/claude-haiku-4', 'low');
  assert.deepEqual(resolveOptionalModel(), { family: 'haiku', version: '4' });
  assert.equal(resolveEffort(request), 'low');
});

for (const contents of [undefined, '{', '{}', 'null']) {
  test(`missing or corrupt settings (${contents}) fall back to Fable 5.2 and extra`, () => {
    if (contents !== undefined) writeFileSync(file, contents);
    const request = resolveOptionalModel();
    assert.deepEqual(request, { family: 'fable', version: '5.2' });
    assert.equal(resolveEffort(request), 'extra');
  });
}

for (const model of ['opus', 'anthropic/claude-opus', 'anthropic/claude-opus-5.5', `${opus}-1`, 'anthropic/claude-other-4', [opus]]) {
  test(`invalid stored model ${JSON.stringify(model)} does not discard valid effort`, () => {
    save(model);
    const request = resolveOptionalModel();
    assert.deepEqual(request, { family: 'fable', version: '5.2' });
    assert.equal(resolveEffort(request), 'high');
  });
}

for (const effort of ['turbo', ['high'], null]) {
  test(`invalid stored effort ${JSON.stringify(effort)} does not discard valid model`, () => {
    save(opus, effort);
    const request = resolveOptionalModel();
    assert.deepEqual(request, { family: 'opus', version: '5.5' });
    assert.equal(resolveEffort(request), 'extra');
  });
}

test('explicit inputs and remembered effort take precedence over dashboard defaults', () => {
  save();
  rememberProjectEffort('known', 'max');
  const request = resolveOptionalModel('sonnet');
  assert.deepEqual(request, { family: 'sonnet', version: null });
  assert.equal(resolveEffort(request, 'medium'), 'medium');
  assert.equal(projectEffort('known'), 'max');
  assert.equal(projectEffort('new'), 'high');
});

test('account probes use the reported model family without passing effort', async () => {
  save();
  const result = await artifactsAccounts({}, {
    listAccounts: () => ['main'], readSelectionConfig: () => ({ autoSelect: true, thresholds: {} }),
    probeAccount: async (account, options) => ({ account, options, blocked: [] }),
  });
  assert.equal(result.model, opus);
  assert.equal(result.accounts[0].options.family, 'opus');
  assert.equal(Object.hasOwn(result.accounts[0].options, 'effort'), false);
});

test('variants omit effort and the create flow applies the dashboard effort', async () => {
  save();
  const result = await design_variants({ prompt: 'card', count: 1, withoutDesignSystem: true, preview: false }, {
    create: (args) => {
      assert.equal(Object.hasOwn(args, 'effort'), false);
      return design_create({ ...args, wait: false }, {
        ensureSession: async () => ({}), withOperationPage: async (_session, fn) => fn({}),
        findOrCreateProject: async () => ({ projectId: 'variant' }),
        runGenerateTurn: async (scoped, _id, _prompt, options) => { await options.beforeSubmit(scoped.page); return {}; },
        applyModelToPage: async () => null, applyEffortToPage: async (_page, effort) => effort,
      });
    },
  });
  assert.equal(result.variants[0].effort, 'high', result.variants[0].error);
});
