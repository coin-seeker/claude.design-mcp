import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { checkDesign } from '../src/check.mjs';
import { STANDALONE_IMPL as IMPL } from '../src/tools.mjs';
import { projectEffort, rememberProjectEffort } from '../src/model.mjs';
import { tryAnswerQuestions } from '../src/turn.mjs';
import { dispatchDeps } from './support/dispatch-deps.mjs';

process.env.CLAUDE_DESIGN_SETTINGS_CONFIG = path.join(tmpdir(), randomUUID(), 'dashboard-settings.json');
const CHAT_URL = 'https://claude.ai/api/omelette.v1.Omelette/Chat';

// A page whose clickable buttons fire the Chat request a real follow-up turn would send.
function fakePage(log) {
  const page = new EventEmitter();
  page.off = page.removeListener.bind(page);
  page.url = () => 'https://claude.ai/design/p/p1';
  page.keyboard = { press: async () => {} };
  const fireTurn = () => setImmediate(() => page.emit('request', { url: CHAT_URL, method: 'POST' }));
  page.button = (name) => ({ click: async () => { log.push(name); fireTurn(); } });
  page.locator = (selector) => {
    const isContinue = selector.includes('Continue');
    const locator = {
      first: () => locator,
      count: async () => (isContinue ? 1 : 0),
      isVisible: async () => isContinue,
      all: async () => [],
      click: async () => { log.push('continue'); fireTurn(); },
    };
    return locator;
  };
  return page;
}

test('Given a remembered project effort, when looking it up, then it wins over the extra default', () => {
  assert.equal(projectEffort('never-seen'), 'extra');
  rememberProjectEffort('p-max', 'max');
  assert.equal(projectEffort('p-max'), 'max');
});

test('Given the question form, when answering it, then the effort is re-applied before Continue', async () => {
  const log = [];
  const applyEffort = async (_page, effort, options) => { log.push(`effort:${effort}:${options.required}`); return effort; };
  const answered = await tryAnswerQuestions(fakePage(log), { effort: 'extra', applyEffort });
  assert.equal(answered, true);
  assert.deepEqual(log, ['effort:extra:true', 'continue']);
});

test('Given the effort cannot be set, when answering the form, then Continue is never clicked', async () => {
  const log = [];
  const applyEffort = async () => { throw new Error('Effort "extra" not available'); };
  const answered = await tryAnswerQuestions(fakePage(log), { effort: 'extra', applyEffort });
  assert.equal(answered, false);
  assert.deepEqual(log, []);
});

test('Given an interrupted turn, when design_check resumes it, then the effort is applied before Resume', async () => {
  const log = [];
  const page = fakePage(log);
  rememberProjectEffort('p-resume', 'max');
  const result = await checkDesign({ page, org: null }, 'p-resume', {
    awaitReady: async () => {},
    interruptionState: async () => ({ interrupted: true, resumeButton: page.button('resume') }),
    callOmelette: async () => ({}),
    isHeldPage: () => true,
    applyEffort: async (_page, effort, options) => { log.push(`effort:${effort}:${options.required}`); return effort; },
  });
  assert.equal(result.resumed, true);
  assert.deepEqual(log, ['effort:max:true', 'resume']);
});

test('Given no explicit effort, when creating and iterating, then the default extra is required and remembered', async () => {
  const applied = [];
  const deps = {
    ...dispatchDeps,
    ensureSession: async () => ({ org: 'org' }),
    withOperationPage: async (_session, fn) => fn({}),
    findOrCreateProject: async () => ({ projectId: 'p-default', reused: false }),
    runGenerateTurn: async (scoped, _projectId, _prompt, options) => { await options.beforeSubmit(scoped.page); return { submitted: true }; },
    applyModelToPage: async () => null,
    applyEffortToPage: async (_page, effort, options) => { applied.push([effort, options.required]); return effort; },
    applyDesignSystem: async () => null,
  };
  const created = await IMPL.design_create({ prompt: 'hello', wait: false, withoutDesignSystem: true }, deps);
  await IMPL.design_iterate({ projectId: 'p-iter', prompt: 'again', wait: false }, deps);
  assert.equal(created.effort, 'extra');
  assert.deepEqual(applied, [['extra', true], ['extra', true]]);
  assert.equal(projectEffort('p-default'), 'extra');
  assert.equal(projectEffort('p-iter'), 'extra');
});
