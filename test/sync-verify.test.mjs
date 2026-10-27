import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { readProjectTextFile } from '../src/project-file.mjs';
import { AUTH_MISSING_ERROR, evaluateSyncOutput, flattenSyncedStyles, runDesignSync, verifyRemoteManifest } from '../src/sync.mjs';

const PROJECT_ID = '6fdde3d2-e331-485f-805f-808bf6dd83f4';
const MANIFEST = {
  designSystemId: 'ds-1',
  sourceId: 'src-1',
  sourceSlug: 'acme',
  version: 6,
  generatedAt: '2026-10-03T20:22:00.000Z',
  fileCount: 1,
  files: [{ path: 'styles.css', sha256: 'aaa' }],
};

async function makePackage({ manifest = MANIFEST, shape = 'prebuilt-bundle' } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'cdm-sync-verify-'));
  await writeFile(path.join(dir, 'package.json'), '{"name":"acme"}\n');
  if (manifest) await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  if (shape) {
    await mkdir(path.join(dir, '.design-sync'));
    await writeFile(path.join(dir, '.design-sync', 'config.json'), JSON.stringify({ projectId: PROJECT_ID, shape }));
  }
  return dir;
}

function resultLine(fields) {
  return JSON.stringify({ type: 'result', subtype: 'success', ...fields });
}

test('Given a DesignSync authorization refusal in the transcript, when evaluating, then the error names /design-login', () => {
  const refusal = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'DesignSync needs design-system authorization, and /design-login cannot run in this non-interactive session.' }] } });
  const stdout = [refusal, 'x'.repeat(30_000), resultLine({ is_error: false, result: 'Sync did not complete.' })].join('\n');
  const evaluated = evaluateSyncOutput({ code: 0, stdout, stderr: '' });
  assert.equal(evaluated.ok, false);
  assert.equal(evaluated.error, AUTH_MISSING_ERROR);
});

test('Given a non-zero exit with an error result, when evaluating, then the CLI message is carried into the error', () => {
  const stdout = resultLine({ is_error: true, result: "API Error: 400 Claude Code 2.1.204 does not support this model; version 2.1.251 or newer is required. Run 'claude update'" });
  const evaluated = evaluateSyncOutput({ code: 1, stdout, stderr: '' });
  assert.equal(evaluated.ok, false);
  assert.match(evaluated.error, /^claude exited with non-zero status 1: API Error: 400 .*claude update/u);
});

test('Given a matching remote manifest, when verifying, then verified is true even though generatedAt differs', async () => {
  const dir = await makePackage();
  try {
    const remote = JSON.stringify({ ...MANIFEST, generatedAt: '2026-09-01T00:00:00.000Z' });
    assert.deepEqual(await verifyRemoteManifest({ dir, projectId: PROJECT_ID, readProjectFile: async () => remote }), { verified: true });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Given an older remote manifest, when verifying, then verified is false with both versions', async () => {
  const dir = await makePackage();
  try {
    const result = await verifyRemoteManifest({ dir, projectId: PROJECT_ID, readProjectFile: async () => JSON.stringify({ ...MANIFEST, version: 2 }) });
    assert.equal(result.verified, false);
    assert.match(result.error, /remote v2, local v6\) — upload did not land/u);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Given no local manifest, when verifying, then the check is skipped', async () => {
  const dir = await makePackage({ manifest: null });
  try {
    assert.deepEqual(await verifyRemoteManifest({ dir, projectId: PROJECT_ID, readProjectFile: async () => { throw new Error('must not read'); } }), { verified: null });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Given a failing remote read, when verifying, then it fails closed', async () => {
  const dir = await makePackage();
  try {
    const result = await verifyRemoteManifest({ dir, projectId: PROJECT_ID, readProjectFile: async () => { throw new Error('rpc down'); } });
    assert.deepEqual(result, { verified: false, error: 'remote manifest verification failed: rpc down' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Given an empty remote manifest, when verifying, then converter shapes skip and prebuilt shapes fail', async () => {
  const converter = await makePackage({ shape: 'package' });
  const prebuilt = await makePackage({ shape: 'prebuilt-bundle' });
  try {
    assert.deepEqual(await verifyRemoteManifest({ dir: converter, projectId: PROJECT_ID, readProjectFile: async () => '' }), { verified: null });
    const failed = await verifyRemoteManifest({ dir: prebuilt, projectId: PROJECT_ID, readProjectFile: async () => '' });
    assert.deepEqual(failed, { verified: false, error: 'remote manifest.json is missing — upload did not land' });
  } finally {
    await rm(converter, { recursive: true, force: true });
    await rm(prebuilt, { recursive: true, force: true });
  }
});

test('Given a package without ds-bundle, when flattening, then it skips without a flattenError', async () => {
  const dir = await makePackage();
  const progress = [];
  try {
    const result = await flattenSyncedStyles({ dir, projectId: PROJECT_ID, onProgress: (line) => progress.push(line), writeProjectFile: async () => { throw new Error('must not write'); } });
    assert.deepEqual(result, { flattened: false });
    assert.deepEqual(progress, ['flatten: skipped (no ds-bundle/styles.css)']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Given injected GetFile content, when reading a project text file, then it decodes base64 to utf8', async () => {
  const session = { org: 'org', page: {} };
  const text = await readProjectTextFile({ projectId: PROJECT_ID, path: 'manifest.json' }, {
    ensureSession: async () => session,
    withRpcPage: async (_session, fn) => fn(session.page),
    omelette: async (_page, method, body) => {
      assert.equal(method, 'GetFile');
      assert.deepEqual(body, { projectId: PROJECT_ID, path: 'manifest.json' });
      return { content: Buffer.from('{"version":6}').toString('base64') };
    },
  });
  assert.equal(text, '{"version":6}');
});

async function syncWith(remoteManifest) {
  const dir = await makePackage();
  try {
    return await runDesignSync({
      dir,
      spawnImpl: async () => ({ code: 0, stdout: resultLine({ is_error: false, result: `Sync complete. https://claude.ai/design/p/${PROJECT_ID}` }), stderr: '' }),
      lookupSystemName: async () => 'Acme Design System',
      readProjectFile: async () => JSON.stringify(remoteManifest),
      writeProjectFile: async () => { throw new Error('must not write'); },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('Given a reported project but a stale remote manifest, when syncing, then the run is not ok', async () => {
  const synced = await syncWith({ ...MANIFEST, version: 2 });
  assert.equal(synced.ok, false);
  assert.equal(synced.verified, false);
  assert.equal(synced.flattened, false);
  assert.match(synced.error, /upload did not land/u);
  assert.equal(synced.projectId, PROJECT_ID);
});

test('Given a reported project and a matching remote manifest, when syncing, then the run is ok and verified', async () => {
  const synced = await syncWith(MANIFEST);
  assert.equal(synced.ok, true);
  assert.equal(synced.verified, true);
  assert.equal(synced.flattened, false);
  assert.equal(synced.flattenError, undefined);
  assert.equal(synced.systemName, 'Acme Design System');
});
