import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildTools, STANDALONE_IMPL } from '../src/tools.mjs';
const TOOLS = buildTools('standalone');

test('Given focus-free tools, when advertising them, then metadata names the no-visible-navigation contract', () => {
  const names = ['design_list', 'design_pull', 'design_get', 'design_status', 'design_edit', 'design_delete', 'design_preview', 'design_system_list'];
  assert.equal(TOOLS.filter((tool) => names.includes(tool.name)).length, names.length);
  for (const tool of TOOLS.filter((item) => names.includes(item.name))) assert.match(tool.description, /never opens, focuses, or navigates/);
  assert.match(TOOLS.find((tool) => tool.name === 'design_check').description, /RPC-first/);
});

test('Given published package metadata, when reading version, then it is 0.24.0', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, '0.24.0');
  assert.match(await readFile(new URL('../src/server.mjs', import.meta.url), 'utf8'), /version: '0\.24\.0'/);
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
    assert.equal(tool.inputSchema.properties.model.type, 'string');
    assert.equal(tools.find((item) => item.name === 'design_login').inputSchema.properties.timeoutSec.type, 'integer');
  }
  await assert.rejects(STANDALONE_IMPL.design_accounts({}), /design_accounts requires the artifacts backend/);
});
