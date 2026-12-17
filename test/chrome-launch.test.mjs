import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromeMajorVersion, closeChromeByCdp, headlessEnabled, headlessUserAgent, reducedUserAgent, signedInCookie } from '../src/chrome-launch.mjs';
import { ensureSession, launchChrome } from '../src/session.mjs';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';
const PLIST = '<key>CFBundleShortVersionString</key>\n\t<string>154.0.8037.99</string>';

function env(t, key, value) {
  const previous = process.env[key];
  t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  if (value === undefined) delete process.env[key]; else process.env[key] = value;
}

async function profile(t, headless) {
  const dir = await mkdtemp(join(tmpdir(), 'cd-chrome-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  env(t, 'CLAUDE_DESIGN_PROFILE', dir);
  env(t, 'CLAUDE_DESIGN_CDP_PORT', '9499');
  env(t, 'CLAUDE_DESIGN_BACKEND', 'artifacts');
  env(t, 'CLAUDE_DESIGN_HEADLESS', headless);
  return dir;
}

const mode = (dir) => readFile(join(dir, '.claude-design-chrome-mode'), 'utf8').then((text) => text.trim());

function browserTarget(send) {
  return {
    fetchImpl: async () => ({ json: async () => ({ webSocketDebuggerUrl: 'ws://fake' }) }),
    WebSocketImpl: class {
      constructor() { queueMicrotask(() => this.onopen()); }
      send(raw) { this.onmessage({ data: JSON.stringify({ id: 1, result: send(JSON.parse(raw).method) }) }); }
      close() {}
    },
  };
}

for (const [expires, expected] of [[-1, true], [0, true], [99, false], [100, false], [101, true], [undefined, false]]) {
  test(`signedInCookie checks expires=${expires} against the injected clock`, async () => {
    const target = browserTarget(() => ({ cookies: [{ domain: 'claude.ai', name: 'sessionKey.1', expires }] }));
    assert.equal(await signedInCookie(1, { ...target, now: () => 100_000 }), expected);
  });
}

test('raw CDP close waits for Chrome to exit without attaching a page', async (t) => {
  const dir = await profile(t);
  const calls = [];
  const target = browserTarget((method) => { calls.push(method); return {}; });
  await closeChromeByCdp(1, { ...target, profile: dir, isUp: async () => { calls.push('probe'); return false; } });
  assert.deepEqual(calls, ['Browser.close', 'probe']);
});

test('aborting sign-in interrupts the wait before Playwright attaches', { timeout: 1000 }, async (t) => {
  await profile(t);
  const chrome = fakeChrome();
  const controller = new AbortController();
  const signedInImpl = async () => { setImmediate(() => controller.abort()); return false; };
  await assert.rejects(ensureSession({ ...chrome, visible: true, force: true, signal: controller.signal, signedInImpl }), { name: 'AbortError' });
  assert.equal(chrome.browsers.length, 0);
});

// Simulated Chrome: spawn brings the CDP port up, Browser.close takes it down, each attach is a fresh browser.
function fakeChrome({ up = false, signedIn = () => true } = {}) {
  const state = { up, spawns: [], closes: 0, browsers: [] };
  state.fetchImpl = async () => {
    if (!state.up) throw new Error('ECONNREFUSED');
    return { ok: true, json: async () => ({ Browser: 'Chrome/154' }) };
  };
  state.spawnImpl = (_bin, args) => {
    state.spawns.push(args);
    state.up = true;
    return { once: () => {}, unref: () => {} };
  };
  state.connect = async () => {
    const index = state.browsers.length;
    const page = {
      url: () => 'https://claude.ai/design', isClosed: () => false,
      evaluate: async (fn) => typeof fn === 'string' ? (signedIn(index) ? 'org-1' : null) : { status: 200, json: {} },
    };
    const browser = {
      index, contexts: () => [{ pages: () => [page] }], once: () => {}, isConnected: () => true,
      newBrowserCDPSession: async () => ({ send: async () => { state.closes += 1; state.up = false; } }),
    };
    state.browsers.push(browser);
    return browser;
  };
  return state;
}

test('Given CLAUDE_DESIGN_HEADLESS values, when parsing, then only explicit off values disable headless', () => {
  for (const value of [undefined, '', '1', 'true', 'on']) assert.equal(headlessEnabled({ CLAUDE_DESIGN_HEADLESS: value }), true);
  for (const value of ['0', 'false', 'OFF', ' no ']) assert.equal(headlessEnabled({ CLAUDE_DESIGN_HEADLESS: value }), false);
});

test('Given a Chrome major version, when building the UA, then it matches the headed reduced UA per platform', () => {
  assert.equal(reducedUserAgent('154', 'darwin'), UA);
  assert.match(reducedUserAgent('154', 'win32'), /\(Windows NT 10\.0; Win64; x64\) .*Chrome\/154\.0\.0\.0 Safari/);
  assert.match(reducedUserAgent('154', 'linux'), /\(X11; Linux x86_64\) .*Chrome\/154\.0\.0\.0 Safari/);
  assert.doesNotMatch(reducedUserAgent('154', 'darwin'), /Headless/);
});

test('Given the macOS bundle plist, when reading the version, then Chrome is not executed', async () => {
  const major = await chromeMajorVersion('/Apps/Chrome.app/Contents/MacOS/Google Chrome', {
    readFileImpl: async (path) => { assert.equal(path, '/Apps/Chrome.app/Contents/Info.plist'); return PLIST; },
    execFileImpl: async () => { throw new Error('should not run'); },
  });
  assert.equal(major, '154');
});

test('Given no plist, when reading the version, then --version output is used and garbage fails loudly', async () => {
  const missing = async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); };
  assert.equal(await chromeMajorVersion('/usr/bin/chrome', { readFileImpl: missing, execFileImpl: async () => ({ stdout: 'Google Chrome 155.0.1.2\n' }) }), '155');
  await assert.rejects(chromeMajorVersion('/usr/bin/chrome', { readFileImpl: missing, execFileImpl: async () => ({ stdout: 'unknown' }) }), /CLAUDE_DESIGN_USER_AGENT/);
});

test('Given CLAUDE_DESIGN_USER_AGENT, when resolving the headless UA, then the override wins without version lookup', async () => {
  const ua = await headlessUserAgent('/nope', { CLAUDE_DESIGN_USER_AGENT: ' Custom UA ' }, { readFileImpl: async () => { throw new Error('unused'); } });
  assert.equal(ua, 'Custom UA');
});

test('Given the default env, when launching, then Chrome starts headless with the headed UA and records the mode', async (t) => {
  const dir = await profile(t, undefined);
  const chrome = fakeChrome();
  await launchChrome({ fetchImpl: chrome.fetchImpl, spawnImpl: chrome.spawnImpl, userAgentImpl: async () => UA });
  const [args] = chrome.spawns;
  assert.ok(args.includes('--headless=new'));
  assert.ok(args.includes(`--user-agent=${UA}`));
  assert.ok(args.includes('--screen-info={1440x900}'));
  assert.ok(!args.some((arg) => arg.startsWith('--window-position')));
  assert.equal(await mode(dir), 'headless');
});

test('Given CLAUDE_DESIGN_HEADLESS=0, when launching, then the legacy off-screen window is used', async (t) => {
  const dir = await profile(t, '0');
  const chrome = fakeChrome();
  await launchChrome({ fetchImpl: chrome.fetchImpl, spawnImpl: chrome.spawnImpl, userAgentImpl: async () => { throw new Error('unused'); } });
  const [args] = chrome.spawns;
  assert.ok(args.includes('--window-position=-2400,-2400'));
  assert.ok(!args.some((arg) => arg.startsWith('--headless') || arg.startsWith('--user-agent')));
  assert.equal(await mode(dir), 'offscreen');
});

test('Given a login launch, when Chrome starts, then the window runs without the automation flag that headless keeps', async (t) => {
  await profile(t, undefined);
  const chrome = fakeChrome();
  await launchChrome({ visible: true, fetchImpl: chrome.fetchImpl, spawnImpl: chrome.spawnImpl, userAgentImpl: async () => UA });
  await launchChrome({ fetchImpl: chrome.fetchImpl, spawnImpl: chrome.spawnImpl, userAgentImpl: async () => UA });
  const [login, headless] = chrome.spawns;
  assert.ok(login.includes('--new-window'));
  assert.ok(login.includes('--no-first-run'));
  assert.ok(!login.some((arg) => arg.startsWith('--disable-blink-features')));
  assert.ok(headless.includes('--disable-blink-features=AutomationControlled'));
});

test('Given a login window nobody signed in to, when a session is requested, then nothing attaches to it', async (t) => {
  const dir = await profile(t, undefined);
  await writeFile(join(dir, '.claude-design-chrome-mode'), 'visible\n');
  const chrome = fakeChrome({ up: true });
  await assert.rejects(
    ensureSession({ force: true, ...chrome, userAgentImpl: async () => UA, signedInImpl: async () => false }),
    { name: 'NotLoggedInError' },
  );
  assert.equal(chrome.browsers.length, 0);
  assert.equal(chrome.spawns.length, 0);
  assert.equal(await mode(dir), 'visible');
});

test('Given a fresh login window nobody signs in to, when login times out, then nothing attaches to it', async (t) => {
  const dir = await profile(t, undefined);
  env(t, 'CLAUDE_DESIGN_READY_TIMEOUT_MS', '0');
  const chrome = fakeChrome();
  await assert.rejects(
    ensureSession({ visible: true, force: true, ...chrome, userAgentImpl: async () => UA, signedInImpl: async () => false }),
    { name: 'NotLoggedInError' },
  );
  assert.ok(chrome.spawns[0].includes('--new-window'));
  assert.equal(chrome.browsers.length, 0);
  assert.equal(await mode(dir), 'visible');
});

test('Given a login window the operator signed in to, when any tool asks for a session, then it moves to headless', async (t) => {
  const dir = await profile(t, undefined);
  await writeFile(join(dir, '.claude-design-chrome-mode'), 'visible\n');
  const chrome = fakeChrome({ up: true });
  const session = await ensureSession({ force: true, ...chrome, userAgentImpl: async () => UA, signedInImpl: async () => true });
  assert.equal(chrome.closes, 1);
  assert.ok(chrome.spawns[0].includes('--headless=new'));
  assert.equal(session.browser.index, 1);
  assert.equal(await mode(dir), 'headless');
});

test('Given a signed-in visible login Chrome, when the session is ready, then it is replaced by headless Chrome', async (t) => {
  const dir = await profile(t, undefined);
  await writeFile(join(dir, '.claude-design-chrome-mode'), 'visible\n');
  const chrome = fakeChrome({ up: true });
  const session = await ensureSession({ visible: true, force: true, ...chrome, userAgentImpl: async () => UA, signedInImpl: async () => true });
  assert.equal(chrome.closes, 1);
  assert.equal(chrome.spawns.length, 1);
  assert.ok(chrome.spawns[0].includes('--headless=new'));
  assert.equal(session.browser.index, 1);
  assert.equal(await mode(dir), 'headless');
});

test('Given a signed-out headless Chrome, when login is requested, then it reopens visibly and returns to headless after login', async (t) => {
  const dir = await profile(t, undefined);
  await writeFile(join(dir, '.claude-design-chrome-mode'), 'headless\n');
  const chrome = fakeChrome({ up: true, signedIn: (index) => index > 0 });
  const session = await ensureSession({ visible: true, force: true, ...chrome, userAgentImpl: async () => UA, loginProbeMs: 0, signedInImpl: async () => true });
  assert.equal(chrome.closes, 2);
  assert.ok(chrome.spawns[0].includes('--new-window'));
  assert.ok(chrome.spawns[1].includes('--headless=new'));
  assert.equal(session.browser.index, 2);
  assert.equal(await mode(dir), 'headless');
});

test('Given a signed-in headless Chrome, when login is requested, then no window is opened', async (t) => {
  const dir = await profile(t, undefined);
  await writeFile(join(dir, '.claude-design-chrome-mode'), 'headless\n');
  const chrome = fakeChrome({ up: true });
  const session = await ensureSession({ visible: true, force: true, ...chrome, userAgentImpl: async () => UA, loginProbeMs: 0 });
  assert.equal(chrome.spawns.length, 0);
  assert.equal(chrome.closes, 0);
  assert.equal(session.org, 'org-1');
  assert.equal(await mode(dir), 'headless');
});

test('concurrent session requests share one attach after a cached browser disconnects', async (t) => {
  await profile(t, undefined);
  const chrome = fakeChrome({ up: true });
  const cached = await ensureSession({ ...chrome, force: true });
  cached.browser.isConnected = () => false;
  const before = chrome.browsers.length;

  const [first, second] = await Promise.all([ensureSession(chrome), ensureSession(chrome)]);

  assert.equal(chrome.browsers.length, before + 1);
  assert.equal(first, second);
});
