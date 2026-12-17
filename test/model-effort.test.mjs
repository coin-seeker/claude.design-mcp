import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { applyEffortToPage, matchEffortOption, normalizeEffort, parseModelRequest, resolveEffort, resolveOptionalModel } from '../src/model.mjs';

process.env.CLAUDE_DESIGN_SETTINGS_CONFIG = path.join(tmpdir(), randomUUID(), 'dashboard-settings.json');
const LABELS = ['Low', 'MediumRecommended', 'High', 'Extra', 'Max'];

test('Given the API-style xhigh, when matching the composer labels, then it selects Extra', () => {
  assert.deepEqual(matchEffortOption(LABELS, 'xhigh'), { index: 3, effort: 'extra' });
  assert.deepEqual(matchEffortOption(LABELS, 'Extra-High'), { index: 3, effort: 'extra' });
});

test('Given a label glued to its badge, when matching medium, then the badge is ignored', () => {
  assert.deepEqual(matchEffortOption(LABELS, 'medium'), { index: 1, effort: 'medium' });
});

test('Given an effort the composer does not offer, when matching, then there is no match', () => {
  assert.equal(matchEffortOption(LABELS, 'turbo'), null);
  assert.equal(normalizeEffort('maximum'), 'max');
});

test('Given no explicit effort, when resolving for any family, then it defaults to extra', () => {
  assert.equal(resolveEffort(parseModelRequest('opus-5.5'), undefined), 'extra');
  assert.equal(resolveEffort(parseModelRequest('sonnet'), undefined), 'extra');
  assert.equal(resolveEffort(parseModelRequest('opus'), 'high'), 'high');
});

test('Given no explicit model, when resolving, then it defaults to Fable 5.2 with extra effort', () => {
  const request = resolveOptionalModel();
  assert.deepEqual(request, { family: 'fable', version: '5.2' });
  assert.equal(resolveEffort(request), 'extra');
});

test('Given an explicit Opus version, when resolving, then it overrides the default', () => {
  assert.deepEqual(resolveOptionalModel('opus-5.5'), { family: 'opus', version: '5.5' });
});

function pageWithoutModelButton() {
  const locator = { first: () => locator, waitFor: async () => { throw new Error('no composer'); } };
  return { locator: () => locator, keyboard: { press: async () => {} } };
}

test('Given the effort menu is missing, when effort is required, then the error propagates', async () => {
  await assert.rejects(applyEffortToPage(pageWithoutModelButton(), 'extra', { required: true }), /no composer/);
  assert.equal(await applyEffortToPage(pageWithoutModelButton(), 'extra'), 'unavailable');
});
