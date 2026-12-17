import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildTools, STANDALONE_IMPL } from '../src/tools.mjs';
import { SERVER_VERSION } from '../src/version.mjs';
const TOOLS = buildTools('standalone');

test('Given focus-free tools, when advertising them, then metadata names the no-visible-navigation contract', () => {
  const names = ['design_list', 'design_pull', 'design_get', 'design_status', 'design_edit', 'design_delete', 'design_preview', 'design_system_list'];
  assert.equal(TOOLS.filter((tool) => names.includes(tool.name)).length, names.length);
  for (const tool of TOOLS.filter((item) => names.includes(item.name))) assert.match(tool.description, /never opens, focuses, or navigates/);
  assert.match(TOOLS.find((tool) => tool.name === 'design_check').description, /RPC-first/);
});

test('package and server share the 0.25.2 release version', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const server = await readFile(new URL('../src/server.mjs', import.meta.url), 'utf8');
  assert.equal(pkg.version, SERVER_VERSION);
  assert.equal(SERVER_VERSION, '0.25.2');
  assert.match(server, /SERVER_VERSION/);
  assert.doesNotMatch(server, /'0\.24\.1'/);
});

test('only artifacts design_check advertises bounded wait and file selection', () => {
  const properties = (backend) => buildTools(backend).find((tool) => tool.name === 'design_check').inputSchema.properties;
  const artifacts = properties('artifacts');
  const standalone = properties('standalone');
  assert.equal(artifacts.waitSec.type, 'integer');
  assert.equal(artifacts.waitSec.minimum, 0);
  assert.equal(artifacts.waitSec.maximum, 240);
  assert.equal(artifacts.includeFiles.type, 'boolean');
  assert.equal(Object.hasOwn(standalone, 'waitSec'), false);
  assert.equal(Object.hasOwn(standalone, 'includeFiles'), false);
});

test('Given sync tool catalogs, when advertising verifyOnly, then its read-only artifacts contract is explicit', () => {
  for (const backend of ['artifacts', 'standalone']) {
    const tool = buildTools(backend).find((item) => item.name === 'design_system_sync');
    assert.equal(tool.inputSchema.properties.verifyOnly?.type, 'boolean');
    assert.match(tool.inputSchema.properties.verifyOnly.description, /without opening a chat, zipping or publishing/);
    assert.equal(tool.inputSchema.required.includes('verifyOnly'), false);
    if (backend === 'artifacts') assert.match(tool.description, /verifyOnly:true only verifies \(no turn, no publish\)/);
  }
});

test('Given standalone sync, when verifyOnly is requested, then it rejects before reading the package', async () => {
  await assert.rejects(STANDALONE_IMPL.design_system_sync({ verifyOnly: true }), /requires the artifacts backend/);
});

test('Given account catalogs, when advertising status, then both backends expose design_accounts and login timeout', async () => {
  for (const backend of ['artifacts', 'standalone']) {
    const tools = buildTools(backend);
    const tool = tools.find((item) => item.name === 'design_accounts');
    assert.equal(tool.inputSchema.properties.account.type, 'string');
    assert.equal(tool.inputSchema.properties.refresh.type, 'boolean');
    assert.equal(tool.inputSchema.properties.includeUsage.type, 'boolean');
    assert.equal(tool.inputSchema.properties.model.type, 'string');
    assert.equal(tools.find((item) => item.name === 'design_login').inputSchema.properties.timeoutSec.type, 'integer');
  }
  await assert.rejects(STANDALONE_IMPL.design_accounts({}), /design_accounts requires the artifacts backend/);
});
