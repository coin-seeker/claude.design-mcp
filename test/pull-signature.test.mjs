import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pullProject } from '../src/pull.mjs';
import { fileSignature } from '../src/signature.mjs';
import { buildToolEvent } from '../src/history.mjs';

test('Given remote files, when pulling, then result signature reflects listed entries', async () => {
  const entries = [{ path: 'index.html', version: '2', updatedAt: '2026-02-01T00:00:00Z', type: 'file' }];
  const directory = await mkdtemp(path.join(tmpdir(), 'claude-pull-test-'));
  const page = { evaluate: async (expression) => expression.includes('ListFiles') ? { entries, total: 1 } : { content: Buffer.from('ok').toString('base64') } };
  try {
    const result = await pullProject({ page, org: 'org' }, { projectId: 'id', name: 'Project' }, directory);
    assert.equal(result.signature, fileSignature(entries));
    assert.equal(result.remoteUpdatedAt, entries[0].updatedAt);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('Given signed pull, when recording history, then only whitelisted signature metadata survives', () => {
  const result = { projectId: 'id', signature: 'abc', remoteUpdatedAt: '2026-01-01T00:00:00Z', secret: 'do-not-record' };
  const event = buildToolEvent({ tool: 'design_pull', args: { projectId: 'id' }, result });
  assert.equal(event.result.signature, 'abc');
  assert.equal(event.result.remoteUpdatedAt, result.remoteUpdatedAt);
  assert.equal(event.result.secret, undefined);
});
