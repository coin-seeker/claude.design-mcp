import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureSession } from '../src/session.mjs';
import { previewProject } from '../src/preview.mjs';

test('Given connected session browser, when rendering without sessionBrowser, then renderer receives null', async (t) => {
  // Isolated profile: ensureSession reads the Chrome mode marker from the profile directory.
  const previousProfile = process.env.CLAUDE_DESIGN_PROFILE;
  const profile = await mkdtemp(join(tmpdir(), 'cd-preview-'));
  process.env.CLAUDE_DESIGN_PROFILE = profile;
  t.after(async () => {
    if (previousProfile === undefined) delete process.env.CLAUDE_DESIGN_PROFILE; else process.env.CLAUDE_DESIGN_PROFILE = previousProfile;
    await rm(profile, { recursive: true, force: true });
  });
  const page = { url: () => 'https://claude.ai/design', isClosed: () => false, evaluate: async (expression) => typeof expression === 'string' && expression.includes('lastActiveOrg') ? 'org-1' : typeof expression === 'function' ? { status: 200, json: {} } : { organizationUuid: 'org-1' } };
  const browser = { contexts: () => [{ pages: () => [page] }], once: () => {}, isConnected: () => true };
  await ensureSession({ force: true, fetchImpl: async () => ({ ok: true, json: async () => ({}) }), connect: async () => browser });
  let captured;
  const result = await previewProject({ page, org: 'org-1' }, 'project-1', { out: '/tmp' }, {
    listPage: async () => ({ entries: [{ path: 'index.html', type: 'file' }], total: 1 }),
    getFile: async () => ({ content: Buffer.from('<html>Hello</html>').toString('base64'), contentType: 'text/html' }),
    render: async (_assets, _target, _out, options) => { captured = options; return { pageSize: { width: 1, height: 1 }, capturedSize: { width: 1, height: 1 }, truncated: false }; },
  });
  assert.equal(result.projectId, 'project-1');
  assert.equal(captured.sessionBrowser, null);
});
