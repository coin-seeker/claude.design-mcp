import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { ACCOUNTS, accountConfig, currentAccount, listAccounts, registerAccount, resolveAccount, withAccount } from '../src/accounts.mjs';
import { resolveAccountFor } from '../src/account-routing.mjs';
import { ensureSession, profileDir, cdpPort } from '../src/session.mjs';
import { updateEntry, findByName } from '../src/artifacts/index-store.mjs';
import { resolveDesign } from '../src/artifacts/listing.mjs';
import { artifactsLogin } from '../src/artifacts/read-tools.mjs';
import { readPackage } from '../src/artifacts/ds-package.mjs';
import { buildToolEvent } from '../src/history.mjs';
import { parseSyncFlags } from '../src/cli.mjs';
import { IMPL, ARTIFACTS_IMPL, buildTools } from '../src/tools.mjs';
import { dispatchDeps } from './support/dispatch-deps.mjs';

function env(t, key, value) {
  const previous = process.env[key];
  t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  if (value === undefined) delete process.env[key]; else process.env[key] = value;
}

async function directory(t) {
  const dir = await mkdtemp(new URL('account-fixture-', import.meta.url).pathname);
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('Given both account contexts, when async work overlaps, then defaults and contexts remain isolated', async (t) => {
  for (const key of ['CLAUDE_DESIGN_PROFILE', 'CLAUDE_DESIGN_CDP_PORT', 'CLAUDE_DESIGN_SUB_PROFILE', 'CLAUDE_DESIGN_SUB_CDP_PORT']) env(t, key, undefined); // Given
  const result = await Promise.all(['main', 'sub'].map((name) => withAccount(name, async () => {
    await Promise.resolve(); return { account: currentAccount(), profile: profileDir(), port: cdpPort() };
  }))); // When
  assert.deepEqual(result, [ // Then
    { account: 'main', profile: `${process.env.HOME}/.cache/claude-design-mcp/chrome-profile`, port: 9377 },
    { account: 'sub', profile: `${process.env.HOME}/.cache/claude-design-mcp/chrome-profile-sub`, port: 9378 },
  ]);
  assert.equal(currentAccount(), 'main');
});

test('Given independent environment overrides, when reading account defaults, then each account uses its own values', (t) => {
  env(t, 'CLAUDE_DESIGN_PROFILE', '/main-profile'); env(t, 'CLAUDE_DESIGN_CDP_PORT', '19377');
  env(t, 'CLAUDE_DESIGN_SUB_PROFILE', '/sub-profile'); env(t, 'CLAUDE_DESIGN_SUB_CDP_PORT', '19378'); // Given
  const values = [ACCOUNTS.main.profile, ACCOUNTS.main.port, ACCOUNTS.sub.profile, ACCOUNTS.sub.port]; // When
  assert.deepEqual(values, ['/main-profile', 19377, '/sub-profile', 19378]); // Then
});

test('Given conflicting explicit and indexed accounts, when resolving, then explicit wins over index and main', () => {
  const deps = { readIndex: () => ({ byArtifact: { sub: { account: 'sub' }, legacy: {} } }) }; // Given
  const values = [{ projectId: 'sub', account: 'main' }, { projectId: 'sub' }, { projectId: 'legacy' }, { name: 'sub' }, {}]
    .map((args) => resolveAccountFor('design_pull', args, deps)); // When
  assert.deepEqual(values, ['main', 'sub', 'main', 'main', 'main']); // Then
});

for (const value of ['other', null, 1]) test(`Given unknown account ${value}, when resolving, then it throws`, () => {
  assert.throws(() => resolveAccount(value), /Unknown account/); // Given / When / Then
});

test('Given cached sessions for both accounts, when reusing and disconnecting main, then sub remains cached', async (t) => {
  env(t, 'CLAUDE_DESIGN_BACKEND', 'artifacts');
  env(t, 'CLAUDE_DESIGN_CDP_PORT', undefined); env(t, 'CLAUDE_DESIGN_SUB_CDP_PORT', undefined);
  env(t, 'CLAUDE_DESIGN_PROFILE', await directory(t)); env(t, 'CLAUDE_DESIGN_SUB_PROFILE', await directory(t));
  const urls = [], browsers = new Map();
  const subAttached = Promise.withResolvers();
  const deps = { fetchImpl: async (url) => { if (url.includes(':9377/')) await subAttached.promise; return Response.json({}); }, connect: async (url) => {
    urls.push(url);
    const page = { url: () => 'https://claude.ai/', evaluate: async (fn) => typeof fn === 'string' ? 'org' : { status: 200, json: {} } };
    const browser = Object.assign(new EventEmitter(), { contexts: () => [{ pages: () => [page] }], isConnected: () => true });
    browsers.set(url, browser); if (url.endsWith(':9378')) subAttached.resolve(); return browser;
  } };
  t.after(() => browsers.forEach((browser) => browser.emit('disconnected'))); // Given
  const sessions = await Promise.all(['main', 'sub'].map((account) => withAccount(account, () => ensureSession({ ...deps, force: true }))));
  browsers.get('http://127.0.0.1:9377').emit('disconnected');
  const reused = await withAccount('sub', () => ensureSession(deps)); // When
  assert.equal(reused, sessions[1]); // Then
  assert.notEqual(sessions[0], sessions[1]);
  assert.deepEqual(urls.toSorted(), ['http://127.0.0.1:9377', 'http://127.0.0.1:9378']);
});

test('Given same-name entries in both accounts, when updating and reusing, then names are isolated and legacy belongs to main', async (t) => {
  const dir = await directory(t); env(t, 'CLAUDE_DESIGN_STATE_DIR', dir);
  await writeFile(`${dir}/artifacts-index.json`, JSON.stringify({ v: 1, byArtifact: { legacy: { name: 'Card' } } })); // Given
  const sub = withAccount('sub', () => updateEntry('sub', { name: 'Card', submittedAt: '2026-10-10' }));
  const matches = [findByName('Card'), withAccount('sub', () => findByName('Card'))]; // When
  assert.equal(sub.account, 'sub'); // Then
  assert.deepEqual(matches.map((item) => item.projectId), ['legacy', 'sub']);
});

test('Given mixed-account discovery, when resolving a name in sub, then only sub is eligible', async () => {
  const deps = { listDesigns: async () => [{ projectId: 'main', name: 'Card', updatedAt: '2026-10-10' }, { projectId: 'sub', name: 'Card', account: 'sub' }] }; // Given
  const result = await withAccount('sub', () => resolveDesign({}, { name: 'Card' }, deps)); // When
  assert.equal(result.projectId, 'sub'); // Then
});

test('Given bootstrap text with a late email, when logging into sub, then email and account are reported', async (t) => {
  const requests = []; const prior = globalThis.fetch;
  t.after(() => { globalThis.fetch = prior; });
  globalThis.fetch = async (url) => { requests.push(url); return new Response(`{"padding":"${'x'.repeat(600)}","email_address":"sub@example.com"}`); };
  const deps = { writeAccountState: () => {}, readCookieMetadata: async () => ({ expiresAt: null }), ensureSession: async () => ({ org: 'sub-org' }), withRpcPage: async (_session, fn) => fn({ evaluate: (fn) => fn() }) }; // Given
  const result = await withAccount('sub', () => artifactsLogin({}, deps)); // When
  assert.deepEqual(result, { loggedIn: true, email: 'sub•••@example.com', org: 'sub-org', account: 'sub', backend: 'artifacts' }); // Then
  assert.deepEqual(requests, ['/api/bootstrap']);
});

test('Given main and sub pins, when CLI sync flags select sub, then the sub pin is loaded without writing the package', async (t) => {
  const dir = await directory(t);
  await writeFile(`${dir}/package.json`, '{"name":"card"}'); await writeFile(`${dir}/styles.css`, 'css'); await mkdir(`${dir}/.design-sync`);
  const config = '{"artifactId":"11111111-1111-1111-1111-111111111111","artifactIds":{"sub":"22222222-2222-2222-2222-222222222222"}}';
  await writeFile(`${dir}/.design-sync/config.json`, config);
  const { flags } = parseSyncFlags([dir, '--account', 'sub']); // Given
  const pins = await Promise.all([readPackage(dir), withAccount(flags.account, () => readPackage(dir))]); // When
  assert.deepEqual(pins.map((pkg) => pkg.artifactId), ['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222']); // Then
  assert.equal(await readFile(`${dir}/.design-sync/config.json`, 'utf8'), config);
  assert.throws(() => parseSyncFlags([dir, '--account', 'other']), /Unknown account/);
});

test('Given --verify-only, when parsing sync flags, then verification is enabled without consuming a value', () => {
  assert.deepEqual(parseSyncFlags(['/package', '--verify-only']), {
    positional: ['/package'], flags: { verifyOnly: true },
  });
});

test('Given sub history context, when building an event, then account is between sessionId and result', () => {
  const event = withAccount('sub', () => buildToolEvent({ tool: 'design_pull', args: {}, result: { sessionId: 'cse' } })); // When
  assert.equal(event.account, 'sub'); // Then
  assert.deepEqual(Object.keys(event).slice(-5), ['revision', 'backend', 'sessionId', 'account', 'result']);
});

for (const name of ['design_create', 'design_iterate', 'design_preview', 'design_variants', 'design_pull', 'design_check']) {
  test(`Given sub dispatch, when ${name} returns, then its strict result has no added keys`, async (t) => {
    env(t, 'CLAUDE_DESIGN_BACKEND', 'artifacts');
    const prior = ARTIFACTS_IMPL[name]; t.after(() => { ARTIFACTS_IMPL[name] = prior; });
    const expected = { projectId: 'sub', backend: 'artifacts' };
    ARTIFACTS_IMPL[name] = async () => { assert.equal(currentAccount(), 'sub'); return expected; }; // Given
    const result = await IMPL[name]({ account: 'sub' }, dispatchDeps); // When
    assert.equal(result, expected); // Then
    assert.equal(Object.hasOwn(result, 'account'), false);
  });
}

test('Given indexed sub project, when dispatching without account, then the shared resolver selects sub', async (t) => {
  env(t, 'CLAUDE_DESIGN_BACKEND', 'artifacts');
  const prior = ARTIFACTS_IMPL.design_get; t.after(() => { ARTIFACTS_IMPL.design_get = prior; });
  ARTIFACTS_IMPL.design_get = async () => currentAccount(); // Given
  const result = await IMPL.design_get({ projectId: 'id' }, { readIndex: () => ({ byArtifact: { id: { account: 'sub' } } }) }); // When
  assert.equal(result, 'sub'); // Then
});

test('Given standalone sub, when dispatching, then rejection happens before any handler', async (t) => {
  env(t, 'CLAUDE_DESIGN_BACKEND', 'standalone'); // Given
  await assert.rejects(async () => IMPL.design_login({ account: 'sub' }), /sub account requires the artifacts backend/); // When / Then
});

test('Given both backend catalogs, when advertising tools, then every optional account is an open string', () => {
  for (const backend of ['artifacts', 'standalone']) { // Given
    const tools = buildTools(backend); // When
    assert.equal(tools.length, 17); // Then
    for (const tool of tools) {
      assert.equal(tool.inputSchema.properties.account.type, 'string');
      assert.equal(tool.inputSchema.properties.account.enum, undefined);
      assert.equal(tool.inputSchema.required.includes('account'), false);
    }
  }
});

test('Given a fresh state dir, when design_login names a new account, then it is registered privately with the next free port', async (t) => {
  const dir = await directory(t); env(t, 'CLAUDE_DESIGN_STATE_DIR', dir);
  env(t, 'CLAUDE_DESIGN_CDP_PORT', undefined); env(t, 'CLAUDE_DESIGN_SUB_CDP_PORT', '9379'); // Given: sub moved onto the first extra port
  assert.throws(() => resolveAccountFor('design_list', { account: 'sub2' }), /Unknown account: sub2\. Known: main, sub\. Add one with design_login/);
  const names = [resolveAccountFor('design_login', { account: 'sub2' }), resolveAccountFor('design_login', { account: 'sub2' }), registerAccount('team-b')]; // When
  assert.deepEqual(names, ['sub2', 'sub2', 'team-b']); // Then
  assert.deepEqual([accountConfig('sub2'), accountConfig('team-b')], [{ profile: `${dir}/chrome-profile-sub2`, port: 9380 }, { profile: `${dir}/chrome-profile-team-b`, port: 9381 }]);
  assert.deepEqual(listAccounts(), ['main', 'sub', 'sub2', 'team-b']);
  assert.equal((await stat(`${dir}/accounts.json`)).mode & 0o777, 0o600);
  const scoped = await withAccount('team-b', async () => ({ account: currentAccount(), profile: profileDir(), port: cdpPort() }));
  assert.deepEqual(scoped, { account: 'team-b', profile: `${dir}/chrome-profile-team-b`, port: 9381 });
  assert.equal(resolveAccountFor('design_pull', { projectId: 'x' }, { readIndex: () => ({ byArtifact: { x: { account: 'sub2' } } }) }), 'sub2');
});

for (const value of ['Sub2', '2nd', 'a/b', '', 'x'.repeat(33), null]) test(`Given invalid name ${JSON.stringify(value)}, when design_login registers, then it throws without writing`, async (t) => {
  const dir = await directory(t); env(t, 'CLAUDE_DESIGN_STATE_DIR', dir); // Given
  assert.throws(() => resolveAccountFor('design_login', { account: value }), /Invalid account name/); // When / Then
  await assert.rejects(stat(`${dir}/accounts.json`), { code: 'ENOENT' });
});

test('Given an added account with its own pin, when reading the package, then artifactIds.<name> is used', async (t) => {
  const state = await directory(t); env(t, 'CLAUDE_DESIGN_STATE_DIR', state);
  const dir = await directory(t);
  await writeFile(`${dir}/package.json`, '{"name":"card"}'); await writeFile(`${dir}/styles.css`, 'css'); await mkdir(`${dir}/.design-sync`);
  await writeFile(`${dir}/.design-sync/config.json`, '{"artifactId":"11111111-1111-1111-1111-111111111111","artifactIds":{"sub":"22222222-2222-2222-2222-222222222222","sub2":"33333333-3333-3333-3333-333333333333"}}');
  registerAccount('sub2'); registerAccount('sub3'); // Given
  const pins = await Promise.all(['sub2', 'sub3'].map((name) => withAccount(name, () => readPackage(dir)))); // When
  assert.deepEqual(pins.map((pkg) => pkg.artifactId), ['33333333-3333-3333-3333-333333333333', null]); // Then
});

test('Given standalone and an added account, when dispatching, then it is rejected before any handler', async (t) => {
  const dir = await directory(t); env(t, 'CLAUDE_DESIGN_STATE_DIR', dir); env(t, 'CLAUDE_DESIGN_BACKEND', 'standalone');
  registerAccount('sub2'); // Given
  await assert.rejects(async () => IMPL.design_list({ account: 'sub2' }), /sub2 account requires the artifacts backend/); // When / Then
});

test('Given standalone CLI sub, when syncing, then it fails without a browser or Claude Code invocation', () => {
  const run = spawnSync(process.execPath, ['src/server.mjs', 'sync', '/missing', '--account', 'sub'], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8', env: { ...process.env, CLAUDE_DESIGN_BACKEND: 'standalone', CLAUDE_DESIGN_CLI_HISTORY: '0' },
  }); // When
  assert.equal(run.status, 1); // Then
  assert.match(run.stderr, /sub account requires the artifacts backend/);
});

test('Given indexed sub artifact, when stdio dispatch fails before browser access, then history still records resolved sub', async (t) => {
  const dir = await directory(t);
  await writeFile(`${dir}/artifacts-index.json`, JSON.stringify({ v: 1, byArtifact: { id: { account: 'sub' } } }));
  const message = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'design_iterate', arguments: { projectId: 'id' } } }; // Given
  const run = spawnSync(process.execPath, ['src/server.mjs'], { cwd: new URL('..', import.meta.url), encoding: 'utf8',
    input: `${JSON.stringify(message)}\n`, env: { ...process.env, CLAUDE_DESIGN_BACKEND: 'artifacts', CLAUDE_DESIGN_STATE_DIR: dir, CLAUDE_DESIGN_HISTORY_DIR: dir } }); // When
  const event = JSON.parse((await readFile(`${dir}/events.ndjsonl`, 'utf8')).trim()); // Then
  assert.equal(run.status, 0);
  assert.equal(event.account, 'sub');
  assert.equal(event.ok, false);
  assert.match(JSON.parse(run.stdout).result.content[0].text, /prompt is required/);
});
