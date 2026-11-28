import test from 'node:test';
import assert from 'node:assert/strict';
import { afterDispatch, needsAutoAccount, turnsFor } from '../src/dispatch-hooks.mjs';

test('Given dispatch inputs, when testing auto selection, then only unpinned artifacts creates and variants qualify', () => {
  assert.equal(needsAutoAccount('design_create', {}, 'artifacts'), true);
  assert.equal(needsAutoAccount('design_variants', {}, 'artifacts'), true);
  for (const [name, args, backend] of [['design_create', { account: 'main' }, 'artifacts'], ['design_create', { projectId: 'id' }, 'artifacts'],
    ['design_iterate', {}, 'artifacts'], ['design_check', {}, 'artifacts'], ['design_edit', {}, 'artifacts'], ['design_create', {}, 'standalone']]) {
    assert.equal(needsAutoAccount(name, args, backend), false);
  }
});
test('Given variant counts, when normalized for quota, then the generator clamp applies', () => {
  assert.deepEqual([undefined, 0, -2, 2, 20].map((count) => turnsFor('design_variants', { count })), [3, 3, 1, 2, 4]);
  assert.equal(turnsFor('design_create', { count: 4 }), 1);
});
for (const name of ['design_create', 'design_iterate', 'design_edit', 'design_variants', 'design_system_sync']) {
  test(`Given ${name} success, when post-dispatched, then usage becomes dirty`, () => {
    const dirty = [], recount = [];
    afterDispatch(name, { wait: false }, {}, 'sub', { markUsageDirty: (a) => dirty.push(a), scheduleRecount: (a) => recount.push(a) });
    assert.deepEqual(dirty, ['sub']);
    assert.deepEqual(recount, []);
  });
}
for (const status of ['done', 'no_output', 'interrupted', 'stalled', 'generating', 'awaiting_input']) {
  test(`Given check ${status}, when post-dispatched, then only terminal checks recount`, () => {
    const calls = [];
    afterDispatch('design_check', {}, { status }, 'main', { markUsageDirty: () => assert.fail(), scheduleRecount: (a) => calls.push(a) });
    assert.equal(calls.length, ['done', 'no_output', 'interrupted', 'stalled'].includes(status) ? 1 : 0);
  });
}
for (const name of ['design_create', 'design_iterate']) test(`Given waited ${name}, when post-dispatched, then recount is scheduled`, () => {
  const calls = [];
  afterDispatch(name, {}, {}, 'main', { markUsageDirty: () => {}, scheduleRecount: (a) => calls.push(a) });
  assert.deepEqual(calls, ['main']);
});
