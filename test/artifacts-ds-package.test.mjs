import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { readPackage, systemTitle, targetPath, verbatimFiles, zipPackage, verifySync, buildSyncPrompt, syncPromptOptions } from '../src/artifacts/ds-package.mjs';

const ID = '6837677f-340d-46ef-adb0-365073b3e0ff';
async function fixture(t) {
  const dir = await mkdtemp(path.join(import.meta.dirname, 'ds-package-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'fallback', description: 'Woorikan design system' }));
  await writeFile(path.join(dir, 'styles.css'), ':root { --color: red; }');
  return dir;
}

for (const [description, title] of [
  ['Woorikan design system', 'Woorikan Design System'], ['theddari design system', 'theddari Design System'],
  ['opencode-dashboard design system', 'opencode-dashboard Design System'], ['frontend design system', 'frontend Design System'],
]) test(`Given ${description}, when deriving the title, then the brand prefix is preserved`, () => {
  assert.equal(systemTitle({ description, name: 'unused' }), title);
});
test('Given no design-system description, when deriving the title, then the package name is used', () => {
  assert.equal(systemTitle({ description: 'brand book', name: 'Fallback' }), 'Fallback Design System');
});

test('Given excluded paths and symlinks, when reading and archiving, then only regular package files survive', async (t) => {
  const dir = await fixture(t);
  for (const name of ['.design-sync', '.ds-sync', 'node_modules', 'ds-bundle', 'nested/.hidden']) {
    await mkdir(path.join(dir, name), { recursive: true });
    await writeFile(path.join(dir, name, 'secret.txt'), 'secret');
  }
  await writeFile(path.join(dir, '.design-sync/config.json'), JSON.stringify({ artifactId: ID, projectId: 'legacy' }));
  await writeFile(path.join(dir, '.env'), 'secret');
  await writeFile(path.join(dir, 'README.md'), 'Brand book');
  await symlink(path.join(dir, 'styles.css'), path.join(dir, 'linked.css'));
  await symlink(path.join(dir, 'node_modules'), path.join(dir, 'linked-dir'));
  const pkg = await readPackage(dir);
  const archive = await zipPackage(pkg);
  t.after(archive.cleanup);
  assert.equal(pkg.artifactId, ID);
  assert.deepEqual(pkg.files.map((file) => file.path), ['README.md', 'package.json', 'styles.css']);
  const names = execFileSync('/usr/bin/unzip', ['-Z1', archive.path], { encoding: 'utf8' }).trim().split('\n').sort();
  assert.deepEqual(names, ['README.md', 'package.json', 'styles.css']);
});

for (const [required, message] of [['package.json', 'package.json'], ['styles.css', 'styles.css or components/bundle.css']]) test(`Given missing ${required}, when reading, then the required-file error is returned`, async (t) => {
  const dir = await fixture(t);
  await rm(path.join(dir, required));
  await assert.rejects(readPackage(dir), { message: `${message} not found in ${dir}` });
});

test('Given a symlinked required file, when reading, then it is refused', async (t) => {
  const dir = await fixture(t);
  await rm(path.join(dir, 'styles.css'));
  await symlink(path.join(dir, 'package.json'), path.join(dir, 'styles.css'));
  await assert.rejects(readPackage(dir), { message: `styles.css or components/bundle.css not found in ${dir}` });
});

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
for (const kind of ['create', 'revise']) test(`Given the standalone-shaped opencode-dashboard package, when building the ${kind} prompt, then it is byte-identical to the pre-native snapshot`, () => {
  const snapshot = JSON.parse(readFileSync(path.join(FIXTURES, 'ds-standalone-package.json'), 'utf8'));
  const pkg = { files: snapshot.files, remove: [], bundle: null };
  const prompt = buildSyncPrompt({ title: snapshot.title, created: kind === 'create', verbatim: verbatimFiles(pkg), ...syncPromptOptions(pkg) });
  assert.equal(prompt, readFileSync(path.join(FIXTURES, `ds-standalone-prompt-${kind}.txt`), 'utf8'));
});

async function nativeFixture(t, config = {}) {
  const dir = await mkdtemp(path.join(import.meta.dirname, 'ds-native-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'opencode-dashboard', description: 'opencode-dashboard design system' }));
  await writeFile(path.join(dir, 'tokens.json'), JSON.stringify({ name: 'x', color: { themes: [{ id: 'dark' }], tokens: [{ name: 'background', value: { dark: '#000' } }] } }));
  await mkdir(path.join(dir, 'components'), { recursive: true });
  await writeFile(path.join(dir, 'components/bundle.css'), '.oc-x{color:var(--background)}');
  await writeFile(path.join(dir, 'components/bundle.js'), '/* @ds-bundle: {"format":4,"namespace":"OpencodeDashboard","components":[{"name":"Button"}]} */\nwindow.OpencodeDashboard = {};\n');
  await mkdir(path.join(dir, '.design-sync'), { recursive: true });
  await writeFile(path.join(dir, '.design-sync/config.json'), JSON.stringify({ artifactId: ID, remove: ['styles.css', 'foundations/color.html'], ...config }));
  return dir;
}

test('Given a native package with only components/bundle.css, when reading, then bundle namespace and removals are returned', async (t) => {
  const pkg = await readPackage(await nativeFixture(t));
  assert.deepEqual(pkg.bundle, { namespace: 'OpencodeDashboard' });
  assert.deepEqual(pkg.remove, ['styles.css', 'foundations/color.html']);
  assert.equal(pkg.artifactId, ID);
});
for (const bad of ['../x', '/abs', 'a\\b', '.hidden/x', '']) test(`Given remove path ${JSON.stringify(bad)}, when reading, then the package is refused`, async (t) => {
  await assert.rejects(readPackage(await nativeFixture(t, { remove: [bad] })), /Invalid remove path/);
});
for (const [label, header, pattern] of [
  ['no header', 'window.OpencodeDashboard = {};', /line 1 must be a \/\* @ds-bundle/],
  ['broken JSON', '/* @ds-bundle: {"namespace":} */', /header is not valid JSON/],
  ['a non-identifier namespace', '/* @ds-bundle: {"format":4,"namespace":"Opencode Dashboard"} */', /JS identifier namespace/],
]) test(`Given a bundle with ${label}, when reading, then the package is refused with a bundle error`, async (t) => {
  const dir = await nativeFixture(t);
  await writeFile(path.join(dir, 'components/bundle.js'), `${header}\nwindow.OpencodeDashboard = {};\n`);
  await assert.rejects(readPackage(dir), pattern);
});
test('Given a remove path the package also publishes, when reading, then the contradiction is refused', async (t) => {
  await assert.rejects(readPackage(await nativeFixture(t, { remove: ['components/bundle.css'] })), /also published by this package: components\/bundle\.css/);
});
test('Given a native package, when building the revise prompt, then tokens stay verbatim, removals are nulled and the index carries the bundle namespace', async (t) => {
  const pkg = await readPackage(await nativeFixture(t));
  const prompt = buildSyncPrompt({ title: 'opencode-dashboard Design System', created: false, verbatim: verbatimFiles(pkg), ...syncPromptOptions(pkg) });
  assert.match(prompt, /project\/tokens\.json is published verbatim above/);
  assert.doesNotMatch(prompt, /converting tokens\/tokens\.json/);
  assert.match(prompt, /- "project\/styles\.css"\n- "project\/foundations\/color\.html"/);
  assert.match(prompt, /"project\/<path>": null/);
  assert.match(prompt, /drop every docs\.sections entry/);
  assert.match(prompt, /namespace exactly "OpencodeDashboard"/);
  assert.match(prompt, /"name":"react-dom","version":"18"/);
  assert.doesNotMatch(prompt, /Keep all other existing files/);
});
test('Given a removal still published, when verifying, then that path is mismatched', async () => {
  const native = { files: [{ path: 'components/bundle.css', sha256: 'b' }], remove: ['styles.css'] };
  const remote = [{ path: 'project/components/bundle.css', sha256: 'b' }, { path: 'project/styles.css', sha256: 'old' }, { path: 'project/README.md' }, { path: 'project/design-system.json' }];
  const result = await verifySync(remote, native, 'T', async () => 'T', async () => null);
  assert.deepEqual(result.mismatched, ['project/styles.css']);
});

test('Given package paths, when mapping targets, then metadata is omitted and manifest is moved', () => {
  const pkg = { files: ['package.json', 'readme.md', 'README.md', 'manifest.json', 'styles.css'].map((path) => ({ path })) };
  assert.deepEqual(pkg.files.map((file) => targetPath(file.path)), [null, null, null, 'docs/manifest.json', 'styles.css']);
  assert.deepEqual(verbatimFiles(pkg).map((file) => file.target), ['docs/manifest.json', 'styles.css']);
});

const pkg = { files: [
  { path: 'styles.css', sha256: 'css' },
  { path: 'tokens/tokens.json', sha256: 'tokens', bytes: Buffer.from('{"color":{"primary":"red"}}') },
] };
const manifest = [{ path: 'project/styles.css', sha256: 'css' }, { path: 'project/tokens/tokens.json', sha256: 'tokens' },
  { path: 'project/README.md' }, { path: 'project/design-system.json' }, { path: 'project/tokens.json' }];
for (const [condition, files, title, tokens, expected] of [
  ['matching files', manifest, 'Kept', { color: { tokens: [{ name: 'primary', value: 'red' }] } }, []],
  ['one changed SHA', manifest.map((file) => file.path === 'project/styles.css' ? { ...file, sha256: 'wrong' } : file), 'Kept', { color: { tokens: [1] } }, ['project/styles.css']],
  ['missing README', manifest.filter((file) => file.path !== 'project/README.md'), 'Kept', { color: { tokens: [1] } }, ['project/README.md']],
  ['wrong title', manifest, 'Wrong', { color: { tokens: [1] } }, ['project/design-system.json']],
  ['map-shaped tokens', manifest, 'Kept', { color: { tokens: { primary: 'red' } } }, ['project/tokens.json']],
]) test(`Given ${condition}, when verifying publication, then mismatched paths are reported`, async () => {
  const result = await verifySync(files, pkg, 'Kept', async () => title, async () => tokens);
  assert.deepEqual(result.mismatched, expected);
  assert.equal(result.files, condition === 'one changed SHA' ? 1 : 2);
});
