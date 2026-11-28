import test from 'node:test';
import assert from 'node:assert/strict';
import * as rpc from '../src/check-rpc.mjs';
import * as helpers from '../src/helpers.mjs';
import * as check from '../src/check.mjs';
import { readdir, readFile } from 'node:fs/promises';
import { STANDALONE_IMPL as IMPL } from '../src/tools.mjs';
import { dispatchDeps } from './support/dispatch-deps.mjs';

test('Given question and interruption messages, when classifying UI need, then only unfinished assistant turns require it', () => {
  const cases = [
    [{ kind: 'question-record' }, true],
    [{ contentBlocks: [{ type: 'tool_call', toolCall: { name: 'ask_user' } }] }, true],
    [{ contentBlocks: [{ type: 'tool_call', toolCall: { name: 'questions_v2' } }] }, true],
    [{ turnEnd: 'quota_paused' }, true],
    [{ contentBlocks: [{ type: 'error' }] }, true],
    [{ contentBlocks: [{ type: 'text' }] }, false],
    [{ role: 'user', kind: 'question-record' }, false],
  ];
  for (const [message, expected] of cases) {
    assert.equal(rpc.rpcNeedsUi({ chats: { a: { messages: [{ role: 'assistant', ...message }] } } }), expected);
  }
});

test('Given base64 project data, when decoded, then last message order stays consistent', () => {
  const raw = { data: Buffer.from(JSON.stringify({ chats: { a: { messages: [{ role: 'user' }] }, b: { messages: [{ role: 'assistant' }] } } })).toString('base64') };
  assert.equal(helpers.lastMessageOf(helpers.decodeProjectData(raw)).role, 'assistant');
  assert.equal(helpers.lastMessageRoleOf(raw), 'assistant');
});

test('Given every stability/files/role/held combination, when classifying, then legacy truth table holds', () => {
  for (const stable of [false, true]) for (const fileCount of [0, 1]) for (const role of ['assistant', 'user', null]) for (const isHeld of [false, true]) {
    const expected = !stable ? 'generating' : fileCount === 0 ? role === 'user' ? isHeld ? 'generating' : 'stalled' : 'no_output' : role === 'assistant' ? 'done' : 'generating';
    const history = stable ? ['x', 'x', 'x'] : ['x', 'y', 'z'];
    assert.equal(check.classifyPollStatus({ history, files: Array(fileCount).fill({}), lastMessageRole: role, isHeld }), expected);
  }
});

test('Given captured account fixtures, when classifying, then only done avoids the UI', async () => {
  const directory = new URL('./fixtures/project-data/', import.meta.url);
  const names = (await readdir(directory)).filter((name) => name.endsWith('.json'));
  assert.ok(names.includes('done.json'));
  for (const name of names) {
    const data = JSON.parse(await readFile(new URL(name, directory), 'utf8'));
    assert.equal(rpc.rpcNeedsUi(data), name !== 'done.json', name);
  }
});

function checkDeps(message, entries) {
  const session = { org: 'org', page: {} };
  let rpcCalls = 0;
  let uiCalls = 0;
  const deps = {
    ...dispatchDeps,
    ensureSession: async () => session,
    hasHeldProjectPage: () => false,
    withRpcPage: async (_session, fn) => { rpcCalls++; return fn(session.page); },
    withProjectOperationPage: async (_session, _id, fn) => { uiCalls++; return fn({}); },
    checkDesign: async () => ({ status: 'generating', files: [], lastMessageRole: 'assistant' }),
    checkDesignRpc: async () => rpc.checkDesignRpc(session, 'id', {
      callOmelette: async (_page, method) => method === 'GetProjectData' ? { chats: { a: { messages: [message] } } } : { entries },
      sleep: async () => {},
    }),
  };
  return { deps, counts: () => ({ rpcCalls, uiCalls }) };
}

test('Given completed assistant output, when checking, then RPC returns done without UI', async () => {
  const { deps, counts } = checkDeps({ role: 'assistant', contentBlocks: [{ type: 'text' }] }, [{ path: 'index.html', type: 'file', version: '1' }]);
  const result = await IMPL.design_check({ projectId: 'id' }, deps);
  assert.equal(result.status, 'done');
  assert.equal(result.checkPath, 'rpc');
  assert.deepEqual(counts(), { rpcCalls: 1, uiCalls: 0 });
});

test('Given a question or no output, when checking, then UI fallback executes once', async () => {
  for (const [message, files] of [[{ role: 'assistant', kind: 'question-record' }, [{ path: 'index.html', type: 'file' }]], [{ role: 'assistant' }, []]]) {
    const { deps, counts } = checkDeps(message, files);
    const result = await IMPL.design_check({ projectId: 'id' }, deps);
    assert.equal(result.checkPath, 'ui');
    assert.deepEqual(counts(), { rpcCalls: 1, uiCalls: 1 });
  }
});

test('Given held page, when checking, then held path skips RPC', async () => {
  const { deps, counts } = checkDeps({ role: 'assistant' }, []);
  deps.hasHeldProjectPage = () => true;
  assert.equal((await IMPL.design_check({ projectId: 'id' }, deps)).checkPath, 'held');
  assert.deepEqual(counts(), { rpcCalls: 0, uiCalls: 1 });
});
