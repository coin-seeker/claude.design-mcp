import test from 'node:test';
import assert from 'node:assert/strict';
import * as operationPages from '../src/operation-pages.mjs';
import * as sessionModule from '../src/session.mjs';
import { homeUrl } from '../src/backend.mjs';
const { withRpcPage, pickRpcPage } = operationPages;
const { createBackgroundDesignPage, pageFromBrowser } = sessionModule;

function fakePage(url, targetId = '') {
  return { url: () => url, isClosed: () => false, targetId, goto: () => { throw Error('visible navigation'); } };
}

test('Given existing claude pages, when selecting RPC page, then design home wins without navigation', async () => {
  const project = fakePage('https://claude.ai/design/p/x');
  const home = fakePage('https://claude.ai/design');
  const browser = { contexts: () => [{ pages: () => [project, home], newPage: () => { throw Error('visible tab'); } }] };
  const session = { browser, page: project };
  assert.equal(pickRpcPage([project, fakePage('https://other.test'), home]), home);
  assert.equal(await withRpcPage(session, async (page) => page), home);
});

test('Given no claude page, when reading twice, then one background page is adopted', async () => {
  const background = fakePage('https://claude.ai/design');
  let creates = 0;
  const session = { browser: { contexts: () => [{ pages: () => [] }] }, page: fakePage('https://example.com') };
  const deps = { createPage: async () => { creates++; return background; } };
  assert.equal(await withRpcPage(session, (page) => page, deps), background);
  assert.equal(await withRpcPage(session, (page) => page, deps), background);
  assert.equal(creates, 1);
  assert.equal(session.page, background);
});

test('Given simultaneous RPC reads with no claude tab, when acquiring, then only one background target is created', async () => {
  const background = fakePage('https://claude.ai/design');
  const session = { browser: { contexts: () => [{ pages: () => [] }] }, page: fakePage('https://example.com') };
  let creates = 0;
  const deps = { createPage: async () => { creates++; await Promise.resolve(); return background; } };
  const selected = await Promise.all(Array.from({ length: 8 }, () => withRpcPage(session, (page) => page, deps)));
  assert.ok(selected.every((page) => page === background));
  assert.equal(creates, 1);
});

test('Given a destroyed page, when RPC fails, then re-resolve once and propagate second error', async () => {
  const first = fakePage('https://claude.ai/design');
  const second = fakePage('https://claude.ai/chat');
  const session = { page: first, browser: { contexts: () => [{ pages: () => [first, second] }] } };
  let calls = 0;
  assert.equal(await withRpcPage(session, async (page) => {
    calls++;
    if (page === first) throw Error('Execution context was destroyed');
    return page;
  }), second);
  assert.equal(calls, 2);
  await assert.rejects(withRpcPage(session, async () => { throw Error('Target closed'); }), /Target closed/);
});

test('Given existing claude chat tab, when opening session, then it remains untouched', async () => {
  const chat = fakePage('https://claude.ai/chat');
  const browser = { contexts: () => [{ pages: () => [chat] }] };
  assert.equal(await pageFromBrowser(browser), chat);
});

test('Given no claude tab, when creating background page, then CDP target is matched', async () => {
  const target = fakePage('https://claude.ai/design', 'target-1');
  target.waitForLoadState = async () => {};
  const sent = [];
  let detached = 0;
  const browser = {
    newBrowserCDPSession: async () => ({ send: async (method, args) => { sent.push({ method, args }); return { targetId: 'target-1' }; }, detach: async () => { detached++; } }),
    contexts: () => [{ pages: () => [target], newCDPSession: async (page) => ({ send: async () => ({ targetInfo: { targetId: page.targetId } }), detach: async () => { detached++; } }) }],
  };
  target.context = () => browser.contexts()[0];
  assert.equal(await createBackgroundDesignPage(browser), target);
  assert.deepEqual(sent, [{ method: 'Target.createTarget', args: { url: homeUrl(), background: true } }]);
  assert.equal(detached, 2);
});
