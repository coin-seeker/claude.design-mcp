import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pickThumbnailDocument, writeThumbnail } from '../src/artifacts/thumbnail.mjs';

test('Given dc, index and plain HTML, when picking, then the dashboard representative order wins', () => {
  assert.equal(pickThumbnailDocument(['b.html', 'index.html', 'z/Main.dc.html', 'A.dc.html']), 'A.dc.html');
  assert.equal(pickThumbnailDocument(['b.html', 'index.html']), 'index.html');
  assert.equal(pickThumbnailDocument(['b.html', 'a.html', 'canvas.json']), 'a.html');
  assert.equal(pickThumbnailDocument(['canvas.json', 'support.js']), null);
});

test('Given an archived copy beside its successor, when picking, then the archive ranks below every other HTML', () => {
  assert.equal(pickThumbnailDocument(['Card v1.dc.html', 'Card.html']), 'Card.html');
  // A sole version-pattern file keeps its natural kind.
  assert.equal(pickThumbnailDocument(['Card v1.dc.html']), 'Card v1.dc.html');
});

async function root(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'artifacts-thumb-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const assets = new Map([['Main.dc.html', { path: 'Main.dc.html', bytes: Buffer.from('<p>x</p>'), contentType: 'text/html' }]]);

test('Given a successful render, when writing, then the JPEG lands at .thumbnail and the temp name is gone', async (t) => {
  const dir = await root(t);
  const calls = [];
  const render = async (map, target, outFile, options) => {
    calls.push({ target, outFile, options });
    await writeFile(outFile, 'jpeg-bytes');
  };
  const actual = await writeThumbnail(dir, assets, { render, browser: 'shared' });
  assert.equal(actual, path.join(dir, '.thumbnail'));
  assert.equal(await readFile(actual, 'utf8'), 'jpeg-bytes');
  assert.equal(existsSync(path.join(dir, '.thumbnail.jpg')), false);
  assert.equal(calls[0].target, 'Main.dc.html');
  assert.equal(path.extname(calls[0].outFile), '.jpg');
  assert.deepEqual(calls[0].options.clip, { x: 0, y: 0, width: 1280, height: 800 });
  assert.equal(calls[0].options.browser, 'shared');
});

test('Given a failing render, when writing, then a stale thumbnail is removed and null is returned', async (t) => {
  const dir = await root(t);
  await writeFile(path.join(dir, '.thumbnail'), 'stale');
  const actual = await writeThumbnail(dir, assets, { render: async () => { throw new Error('boom'); } });
  assert.equal(actual, null);
  assert.equal(existsSync(path.join(dir, '.thumbnail')), false);
});

test('Given no HTML document, when writing, then nothing renders and null is returned', async (t) => {
  const dir = await root(t);
  let rendered = false;
  const actual = await writeThumbnail(dir, new Map([['a.css', { path: 'a.css', bytes: Buffer.alloc(0), contentType: 'text/css' }]]), {
    render: async () => { rendered = true; },
  });
  assert.equal(actual, null);
  assert.equal(rendered, false);
});
