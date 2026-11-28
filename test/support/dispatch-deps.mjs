import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

const directory = mkdtempSync(join(tmpdir(), 'design-dispatch-'));
const previous = process.env.CLAUDE_DESIGN_STATE_DIR;
process.env.CLAUDE_DESIGN_STATE_DIR = directory;
after(() => {
  if (previous === undefined) delete process.env.CLAUDE_DESIGN_STATE_DIR;
  else process.env.CLAUDE_DESIGN_STATE_DIR = previous;
  rmSync(directory, { recursive: true, force: true });
});

export const dispatchDeps = {
  selectAccount: async () => ({ auto: true, account: 'main', skipped: [] }),
  markUsageDirty: () => {}, scheduleRecount: () => {},
  fetchImpl: async () => { throw new Error('Unexpected network request'); },
};
