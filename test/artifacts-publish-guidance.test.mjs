import test from 'node:test';
import assert from 'node:assert/strict';
import { PUBLISH_GUIDANCE, withPublishGuidance } from '../src/artifacts/publish-guidance.mjs';
import { artifactsCreate, artifactsIterate } from '../src/artifacts/generate.mjs';
import { fixture } from './artifacts-create.test.mjs';

test('Given a prompt, when guidance is on, then the batch-publish note is appended after the prompt', () => {
  assert.equal(withPublishGuidance('card', {}), `card\n\n${PUBLISH_GUIDANCE}`);
  assert.match(PUBLISH_GUIDANCE, /200회/);
});

test('Given CLAUDE_DESIGN_BATCH_PUBLISH=0, when wrapping, then the prompt is sent unchanged', () => {
  assert.equal(withPublishGuidance('card', { CLAUDE_DESIGN_BATCH_PUBLISH: '0' }), 'card');
});

test('Given design_create, when submitting, then the composer receives the prompt with the publish note', async () => {
  let sent;
  const { deps } = fixture({ sendPrompt: async (_page, text) => { sent = text; } });
  await artifactsCreate({ prompt: 'card', withoutDesignSystem: true, wait: false }, deps);
  assert.equal(sent, withPublishGuidance('card'));
});

test('Given design_iterate on a Cowork session, when submitting, then the composer receives the prompt with the publish note', async () => {
  let sent;
  const deps = {
    ensureSession: async () => ({ org: 'org' }), readIndex: () => ({ byArtifact: {} }),
    withRpcPage: async (_session, fn) => fn({}), withOperationPage: async (_session, fn) => fn({}),
    resolveSessionId: async () => 'cse_x', ccrRequest: async () => ({ worker_status: 'idle' }),
    openDesignSession: async () => {}, applyModelArtifacts: async () => ({ apiId: 'claude-opus-5-5' }),
    applyEffortArtifacts: async () => 'extra', getManifest: async () => ({ files: [] }), readAllEvents: async () => [],
    sendPrompt: async (_page, text) => { sent = text; }, confirmSubmitted: async () => {}, ensureBypassMode: async () => false,
    updateEntry: () => {}, monitorUntilSettled: () => {},
  };
  await artifactsIterate({ projectId: 'id', prompt: 'change', wait: false }, deps);
  assert.equal(sent, withPublishGuidance('change'));
});
