import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as signature from '../src/signature.mjs';

test('Given reordered files and directories, when hashing, then only sorted file path/version pairs count', () => {
  const entries = [{ path: 'b', version: '2', type: 'file' }, { path: 'dir', version: '5', type: 'directory' }, { path: 'a', version: '1', type: 'file' }];
  const expected = createHash('sha256').update('a:1\nb:2').digest('hex');
  assert.equal(signature.fileSignature(entries), expected);
  assert.equal(signature.fileSignature([...entries].reverse()), expected);
  assert.equal(signature.fileSignature([]), signature.EMPTY_SIGNATURE);
});

test('Given file timestamps, when selecting remote update, then latest ISO or null is returned', () => {
  assert.equal(signature.remoteUpdatedAtOf([{ updatedAt: '2026-01-02T00:00:00Z' }, { updatedAt: '2026-02-01T00:00:00Z' }]), '2026-02-01T00:00:00Z');
  assert.equal(signature.remoteUpdatedAtOf([{}]), null);
});
