import test from 'node:test';
import assert from 'node:assert/strict';
import { approvePendingTools, approvableActions, ensureBypassMode } from '../src/artifacts/auto-approve.mjs';
import { artifactsCheck } from '../src/artifacts/check.mjs';

const bash = { request_id: 'req-1', tool_use_id: 'toolu_1', tool_name: 'Bash', input: { command: 'ls' }, action_description: 'List' };
const question = { request_id: 'req-2', tool_use_id: 'toolu_2', tool_name: 'AskUserQuestion', input: {} };

function recorder() {
  const posts = [];
  return { posts, ccrRequest: async (_scoped, path, method, body) => { posts.push({ path, method, body }); return { results: [] }; } };
}

test('Given a pending Bash prompt, when approving, then one allow control_response plus a bypass mode switch is posted', async () => {
  const rec = recorder(); // Given
  const approved = await approvePendingTools({}, 'cse_x', { requires_action_details_list: [bash] }, { ...rec, env: {} }); // When
  assert.deepEqual(approved, ['Bash']); // Then
  assert.equal(rec.posts.length, 1);
  assert.equal(rec.posts[0].path, '/v1/code/sessions/cse_x/events');
  assert.equal(rec.posts[0].method, 'POST');
  const [allow, mode] = rec.posts[0].body.events.map((event) => event.payload);
  assert.equal(allow.type, 'control_response');
  assert.equal(allow.response.request_id, 'req-1');
  assert.equal(allow.response.response.behavior, 'allow');
  assert.equal(allow.response.response.toolUseID, 'toolu_1');
  assert.deepEqual(allow.response.response.updatedInput, { command: 'ls' });
  assert.deepEqual(mode.request, { subtype: 'set_permission_mode', mode: 'bypassPermissions' });
});

test('Given a session already in bypass mode, when approving, then no second mode switch is sent', async () => {
  const rec = recorder();
  await approvePendingTools({}, 'cse_x', { config: { permission_mode: 'bypassPermissions' }, requires_action_details_list: [bash] }, { ...rec, env: {} });
  assert.deepEqual(rec.posts[0].body.events.map((event) => event.payload.type), ['control_response']);
});

test('Given a question or a confirm without a tool, when filtering, then nothing is approvable', () => {
  assert.deepEqual(approvableActions([question, {}]), []);
});

test('Given CLAUDE_DESIGN_AUTO_APPROVE=0, when approving or switching mode, then nothing is posted', async () => {
  const rec = recorder();
  assert.deepEqual(await approvePendingTools({}, 'cse_x', { requires_action_details_list: [bash] }, { ...rec, env: { CLAUDE_DESIGN_AUTO_APPROVE: '0' } }), []);
  assert.equal(await ensureBypassMode({}, 'cse_x', { ...rec, env: { CLAUDE_DESIGN_AUTO_APPROVE: '0' } }), false);
  assert.equal(rec.posts.length, 0);
});

function checkDeps(state, approve) {
  return {
    ensureSession: async () => ({ org: 'org' }), withRpcPage: async (_s, fn) => fn({}),
    readIndex: () => ({ byArtifact: {} }), updateEntry: () => {}, logEvent: () => {},
    resolveSessionId: async () => 'cse_x',
    ccrRequest: async () => state,
    readManifest: async () => ({ updatedAt: '2026-10-19T00:00:00Z', files: [] }), signature: async () => 'sig',
    readTurnEvents: async () => [], now: () => Date.parse('2026-10-19T01:00:00Z'), approvePendingTools: approve,
  };
}

test('Given a Cowork turn blocked on a Bash prompt, when checking, then it is approved and reported as generating', async () => {
  const state = { worker_status: 'requires_action', status_bucket: 'blocked', last_event_at: '2026-10-18T00:00:00Z', requires_action_details_list: [bash] }; // Given
  const posts = [];
  const approve = (scoped, id, s, deps) => approvePendingTools(scoped, id, s, { ...deps, ccrRequest: async (_sc, path) => { posts.push(path); return {}; }, env: {} });
  const result = await artifactsCheck({ projectId: 'p1' }, checkDeps(state, approve)); // When
  assert.equal(result.status, 'generating'); // Then
  assert.deepEqual(result.autoApproved, ['Bash']);
  assert.equal(Object.hasOwn(result, 'requiresAction'), false);
  assert.deepEqual(posts, ['/v1/code/sessions/cse_x/events']);
});

test('Given a pending question, when checking, then it stays awaiting_input', async () => {
  const state = { worker_status: 'requires_action', status_bucket: 'blocked', last_event_at: '2026-10-19T00:59:00Z', requires_action_details_list: [question] };
  const result = await artifactsCheck({ projectId: 'p1' }, checkDeps(state, (scoped, id, s, deps) => approvePendingTools(scoped, id, s, { ...deps, ccrRequest: async () => assert.fail('posted'), env: {} })));
  assert.equal(result.status, 'awaiting_input');
  assert.equal(result.requiresAction[0].toolName, 'AskUserQuestion');
});
