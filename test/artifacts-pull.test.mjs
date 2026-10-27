import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pullArtifact } from '../src/artifacts/pull.mjs';
import { artifactsPreview } from '../src/artifacts/preview.mjs';

const scoped = { page: {}, org: 'fixture' };
const design = { projectId: 'fixture-id', name: 'Cafe\u0301', sessionId: 'cse_fixture' };
const source = new Map([
  ['project/Main.dc.html', '<script src="./support.js"></script><img src="/_blob/a"><img src="/_blob/a">'],
  ['project/nested/Other.dc.html', '<script src="./support.js"></script>'],
  ['project/css/x.css', 'body {background: url(/_blob/a)}'],
  ['project/image.png', Buffer.from([0, 255, 1])],
  ['artifact-type/dc-runtime.js', 'window.runtime = true;'],
]);
const manifest = {
  ver: 'v1', assetToken: 'token +/&', title: design.name,
  updatedAt: '2026-10-09T14:00:00.000Z',
  files: [...source.keys()].map((filePath) => ({ path: filePath, sha256: filePath, contentType: filePath.endsWith('.png') ? 'image/png' : 'text/plain' })),
};

async function fixture(t, { failBlob = false, failRuntime = false, thumbnail = null } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'artifacts-pull-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const requests = [];
  const thumbnailCalls = [];
  const deps = {
    writeThumbnail: async (root, assets) => { thumbnailCalls.push({ root, assets }); return thumbnail; },
    getManifest: async () => manifest,
    fetchImpl: async (input) => {
      const url = new URL(input);
      requests.push(url);
      assert.equal(url.origin, 'https://fixture-id.frame.claudeusercontent.com');
      assert.equal(url.searchParams.get('__frame_t'), manifest.assetToken);
      if (url.pathname === '/_blob/a') return new Response('Not Found', { status: 404 });
      if (url.pathname === '/_f/v1/_blob/a') return new Response(failBlob ? 'missing' : 'blob-bytes', { status: failBlob ? 404 : 200 });
      const key = url.pathname.replace('/_f/v1/', '');
      if (key === 'artifact-type/dc-runtime.js' && failRuntime) return new Response('', { status: 500 });
      assert.ok(source.has(key), `unexpected fixture request: ${url.pathname}`);
      return new Response(source.get(key));
    },
  };
  return { dir, deps, requests, thumbnailCalls };
}

test('Given project and type files, when pulling, then project prefix is stripped and binary bytes are preserved', async (t) => {
  const { dir, deps } = await fixture(t);
  const result = await pullArtifact(scoped, design, dir, deps);
  assert.equal(result.dir, path.join(dir, 'Café'));
  assert.deepEqual(await readFile(path.join(result.dir, 'image.png')), source.get('project/image.png'));
  assert.equal(result.files.some((file) => file.path.startsWith('project/') || file.path.startsWith('artifact-type/')), false);
});

test('Given root and nested dc HTML, when pulling, then each receives the fetched sibling runtime', async (t) => {
  const { dir, deps, requests } = await fixture(t);
  const result = await pullArtifact(scoped, design, dir, deps);
  for (const rel of ['support.js', 'nested/support.js']) {
    assert.equal(await readFile(path.join(result.dir, rel), 'utf8'), source.get('artifact-type/dc-runtime.js'));
    assert.ok(result.files.some((file) => file.path === rel));
  }
  assert.equal(requests.filter((url) => url.pathname.endsWith('dc-runtime.js')).length, 1);
});

test('Given repeated blob references, when pulling, then one blob is downloaded and references become file-relative', async (t) => {
  const { dir, deps, requests } = await fixture(t);
  const result = await pullArtifact(scoped, design, dir, deps);
  assert.equal(await readFile(path.join(result.dir, 'Main.dc.html'), 'utf8'), source.get('project/Main.dc.html').replaceAll('/_blob/a', './_blob/a'));
  assert.equal(await readFile(path.join(result.dir, 'css/x.css'), 'utf8'), 'body {background: url(../_blob/a)}');
  assert.equal(await readFile(path.join(result.dir, '_blob/a'), 'utf8'), 'blob-bytes');
  assert.ok(result.files.some((file) => file.path === '_blob/a' && file.bytes === 10));
  assert.equal(requests.filter((url) => url.pathname === '/_f/v1/_blob/a').length, 1);
});

test('Given a failed blob, when pulling, then a partial result retains the original reference without leaking tokens', async (t) => {
  const { dir, deps } = await fixture(t, { failBlob: true });
  const result = await pullArtifact(scoped, design, dir, deps);
  assert.equal(await readFile(path.join(result.dir, 'Main.dc.html'), 'utf8'), source.get('project/Main.dc.html'));
  assert.deepEqual(result.errors, [{ path: '_blob/a', error: 'Artifacts HTTP 404: /_f/v1/_blob/a' }]);
  assert.equal(result.files.some((file) => file.path === '_blob/a'), false);
});

test('Given a failed runtime, when pulling, then source files survive and support failure is reported', async (t) => {
  const { dir, deps } = await fixture(t, { failRuntime: true });
  const result = await pullArtifact(scoped, design, dir, deps);
  assert.equal(result.errors[0].path, 'support.js');
  assert.ok(result.files.some((file) => file.path === 'Main.dc.html'));
});

test('Given a manifest, when pulling, then result keys and revision metadata match C2 and C3', async (t) => {
  const { dir, deps } = await fixture(t);
  const result = await pullArtifact(scoped, design, dir, deps);
  const signed = manifest.files.filter((file) => file.path.startsWith('project/')).map((file) => `${file.path.slice(8)}:${file.sha256}`).sort().join('\n');
  assert.equal(result.signature, createHash('sha256').update(signed).digest('hex'));
  assert.equal(result.remoteUpdatedAt, manifest.updatedAt);
  assert.deepEqual(Object.keys(result).sort(), ['project', 'backend', 'sessionId', 'dir', 'files', 'signature', 'remoteUpdatedAt'].sort());
  assert.deepEqual(result.project, { ...design, type: 'PROJECT_TYPE_PROJECT' });
});

test('Given zip output, when pulling, then packaging runs on the assembled tree and returns the zip contract', async (t) => {
  const { dir, deps } = await fixture(t);
  const calls = [];
  const result = await pullArtifact(scoped, design, dir, { ...deps, zip: true, runZip: async (baseDir, safeName) => {
    calls.push([baseDir, safeName]);
    assert.equal(await readFile(path.join(baseDir, safeName, 'support.js'), 'utf8'), source.get('artifact-type/dc-runtime.js'));
    await writeFile(path.join(baseDir, `${safeName}.zip`), 'archive');
  } });
  assert.deepEqual(calls, [[dir, 'Café']]);
  assert.deepEqual(result.files, [{ path: path.join(dir, 'Café.zip'), bytes: 7 }]);
  assert.equal(result.signature, null);
  assert.equal(result.dir, dir);
  assert.deepEqual(Object.keys(result).sort(), ['project', 'backend', 'sessionId', 'dir', 'files', 'signature'].sort());
});

test('Given artifact assets, when previewing, then renderer dependencies expose stripped paths, siblings and absolute blobs', async (t) => {
  const { deps } = await fixture(t);
  const rendered = { projectId: design.projectId, image: '/fixture.png' };
  const result = await artifactsPreview({ projectId: design.projectId, path: 'project/Main.dc.html', dir: '/preview', width: 900, height: 600 }, {
    ...deps, ensureSession: async () => scoped, withRpcPage: async (_session, fn) => fn(scoped.page),
    resolveDesign: async () => design,
    previewProject: async (session, id, options, rendererDeps) => {
      assert.equal(session.page, scoped.page);
      assert.equal(id, design.projectId);
      assert.deepEqual(options, { path: 'Main.dc.html', out: '/preview', width: 900, height: 600, projectName: design.name });
      const listing = await rendererDeps.listPage(id, 0);
      assert.equal(listing.total, listing.entries.length);
      for (const filePath of ['Main.dc.html', 'support.js', 'nested/support.js', '_blob/a']) assert.ok(listing.entries.some((entry) => entry.path === filePath));
      const html = await rendererDeps.getFile(id, 'Main.dc.html');
      assert.equal(Buffer.from(html.content, 'base64').toString(), source.get('project/Main.dc.html'));
      const blob = await rendererDeps.getFile(id, '_blob/a');
      assert.equal(Buffer.from(blob.content, 'base64').toString(), 'blob-bytes');
      return rendered;
    },
  });
  assert.deepEqual(result, { ...rendered, backend: 'artifacts' });
});

test('Given a real local zip command, when pulling, then archive contains project, runtime and blob files', async (t) => {
  const { dir, deps } = await fixture(t);
  const result = await pullArtifact(scoped, design, dir, { ...deps, zip: true });
  const { stdout } = await promisify(execFile)('/usr/bin/unzip', ['-Z1', result.files[0].path], { env: { ...process.env, LC_ALL: 'en_US.UTF-8' } });
  const entries = stdout.normalize('NFC').trim().split('\n');
  for (const rel of ['Main.dc.html', 'support.js', 'nested/support.js', '_blob/a']) assert.ok(entries.includes(`Café/${rel}`), JSON.stringify(entries));
  assert.ok(result.files[0].bytes > 0);
});

test('Given existing preview pipeline, when rendering with a fake rasterizer, then decoded runtime and blob assets reach rendering', async (t) => {
  const { dir, deps } = await fixture(t);
  const result = await artifactsPreview({ projectId: design.projectId, dir }, {
    ...deps, ensureSession: async () => scoped, withRpcPage: async (_session, fn) => fn(scoped.page),
    resolveDesign: async () => design, executablePath: '/unused',
    render: async (assets, targetPath, _outFile, _options) => {
      assert.equal(targetPath, 'Main.dc.html');
      assert.equal(assets.get('support.js').bytes.toString(), source.get('artifact-type/dc-runtime.js'));
      assert.equal(assets.get('_blob/a').bytes.toString(), 'blob-bytes');
      return { pageSize: { width: 100, height: 100 }, capturedSize: { width: 100, height: 100 }, truncated: false };
    },
  });
  assert.equal(result.backend, 'artifacts');
  assert.equal(result.image, path.join(dir, 'Main.dc.html.png'));
});

test('Given a traversal path in the manifest, when pulling, then it is rejected before any bytes are fetched', async (t) => {
  const { dir, deps } = await fixture(t);
  await assert.rejects(pullArtifact(scoped, design, dir, {
    ...deps, getManifest: async () => ({ ...manifest, files: [{ path: 'project/../escape', sha256: 'x' }] }),
    fetchImpl: async () => { assert.fail('unsafe paths must not fetch'); },
  }), /unsafe path rejected/);
});

test('Given many project files, when pulling, then download concurrency stays at four', async (t) => {
  const { dir } = await fixture(t);
  let active = 0;
  let maximum = 0;
  const result = await pullArtifact(scoped, design, dir, {
    getManifest: async () => ({ ...manifest, files: Array.from({ length: 12 }, (_, i) => ({ path: `project/${i}.txt`, sha256: String(i) })) }),
    fetchImpl: async () => {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      return new Response('text');
    },
  });
  assert.equal(maximum, 4);
  assert.equal(result.files.length, 12);
});

test('Given a design without a known Cowork session, when pulling, then sessionId is omitted rather than null', async (t) => {
  const { dir, deps } = await fixture(t);
  const result = await pullArtifact(scoped, { projectId: 'fixture-id', name: 'no-session' }, dir, deps);
  assert.equal('sessionId' in result, false);
  assert.equal('sessionId' in result.project, false);
});

test('Given a written thumbnail, when pulling, then the result reports it without listing it as a pulled file', async (t) => {
  const { dir, deps, thumbnailCalls } = await fixture(t, { thumbnail: '/x/.thumbnail' });
  const result = await pullArtifact(scoped, design, dir, deps);
  assert.equal(result.thumbnail, '/x/.thumbnail');
  assert.equal(result.files.some((file) => file.path.includes('.thumbnail')), false);
  assert.equal(thumbnailCalls[0].root, result.dir);
  const main = thumbnailCalls[0].assets.get('Main.dc.html');
  assert.equal(main.bytes.toString('utf8'), source.get('project/Main.dc.html').replaceAll('/_blob/a', './_blob/a'));
  assert.ok(thumbnailCalls[0].assets.has('support.js'));
});

test('Given no thumbnail, when pulling, then the result omits the field', async (t) => {
  const { dir, deps } = await fixture(t);
  const result = await pullArtifact(scoped, design, dir, deps);
  assert.equal('thumbnail' in result, false);
});

test('Given a zip pull, when pulling, then no thumbnail is rendered', async (t) => {
  const { dir, deps, thumbnailCalls } = await fixture(t, { thumbnail: '/x/.thumbnail' });
  const result = await pullArtifact(scoped, design, dir, { ...deps, zip: true, runZip: async (base, name) => writeFile(path.join(base, `${name}.zip`), 'zip') });
  assert.equal('thumbnail' in result, false);
  assert.equal(thumbnailCalls.length, 0);
});
