import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readIndex, updateEntry, removeEntry, findByName } from '../src/artifacts/index-store.mjs';

function stateDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'artifacts-index-'));
  const previous = process.env.CLAUDE_DESIGN_STATE_DIR;
  process.env.CLAUDE_DESIGN_STATE_DIR = path.join(dir, 'private');
  t.after(() => {
    if (previous === undefined) delete process.env.CLAUDE_DESIGN_STATE_DIR;
    else process.env.CLAUDE_DESIGN_STATE_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  return path.join(dir, 'private', 'artifacts-index.json');
}

test('Given missing state, when reading, then an empty index is returned', (t) => {
  stateDir(t); // Given
  assert.deepEqual(readIndex(), { v: 1, byArtifact: {} }); // When / Then
});

test('Given Chat workspace identity, when storing, then the persisted index preserves it', (t) => {
  const file = stateDir(t); // Given
  updateEntry('chat', { surface: 'chat', chatId: 'conversation', workspaceSessionId: 'cse_backing' }); // When
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).byArtifact.chat.workspaceSessionId, 'cse_backing'); // Then
});

test('Given invalid workspace identity, when storing, then index validation rejects it', (t) => {
  stateDir(t); // Given
  assert.throws(() => updateEntry('chat', { workspaceSessionId: 42 }), TypeError); // When / Then
});

test('Given existing entries, when patching, then round trip preserves unrelated data', (t) => {
  const file = stateDir(t); // Given
  updateEntry('one', { name: 'One', sessionId: 'cse_one', lastSubmitSignature: 'hash', submittedAt: '2026-10-09T00:00:00Z', promptCountAtSubmit: 1 });
  updateEntry('two', { name: 'Two' });
  updateEntry('one', { promptCountAtSubmit: 2 }); // When
  assert.deepEqual(readIndex(), JSON.parse(readFileSync(file, 'utf8'))); // Then
  assert.deepEqual(readIndex().byArtifact.one, { name: 'One', sessionId: 'cse_one', lastSubmitSignature: 'hash', submittedAt: '2026-10-09T00:00:00Z', promptCountAtSubmit: 2, account: 'main' });
  assert.equal(readIndex().byArtifact.two.name, 'Two');
});

test('Given NFC-equivalent names, when finding, then newest submission wins exactly', (t) => {
  stateDir(t); // Given
  updateEntry('older', { name: 'Café', submittedAt: '2026-10-08T00:00:00Z' });
  updateEntry('newer', { name: 'Cafe\u0301', submittedAt: '2026-10-09T00:00:00Z' });
  updateEntry('different', { name: 'CAFÉ', submittedAt: '2026-10-10T00:00:00Z' });
  const found = findByName('Café'); // When
  assert.deepEqual(found, { projectId: 'newer', name: 'Cafe\u0301', submittedAt: '2026-10-09T00:00:00Z', account: 'main' }); // Then
  assert.equal(findByName('absent'), null);
});

for (const contents of ['{broken', '{"v":2,"byArtifact":{}}', '{"v":1,"byArtifact":null}', '{"v":1,"byArtifact":{"bad":42}}']) {
  test(`Given corrupt index ${contents}, when reading, then empty index is returned`, (t) => {
    const file = stateDir(t);
    updateEntry('one', { name: 'One' });
    writeFileSync(file, contents); // Given
    assert.deepEqual(readIndex(), { v: 1, byArtifact: {} }); // When / Then
  });
}

test('Given state write, when storing, then file and directory permissions are private', (t) => {
  const file = stateDir(t); // Given
  updateEntry('one', { name: 'One' }); // When
  assert.equal(statSync(file).mode & 0o777, 0o600); // Then
  assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700);
});

test('Given two entries, when removing one, then the other remains', (t) => {
  stateDir(t); // Given
  updateEntry('one', { name: 'One' });
  updateEntry('two', { name: 'Two' });
  removeEntry('one'); // When
  assert.deepEqual(readIndex().byArtifact, { two: { name: 'Two', account: 'main' } }); // Then
});
