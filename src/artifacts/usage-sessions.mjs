const PUBLISH_TOOLS = new Set(['mcp__claude-artifacts__publish_files', 'mcp__claude-artifacts__copy_file']);

export function isPublishInput(input) {
  if (!input || typeof input !== 'object') return false;
  return input.action === 'publish' || (input.action === undefined && (typeof input.file_path === 'string'
    || (input.files !== null && typeof input.files === 'object')));
}

export function isPublishTool(block) {
  return block?.type === 'tool_use' && (PUBLISH_TOOLS.has(block.name) || (block.name === 'Artifact' && isPublishInput(block.input)));
}

export function collectItems(listing, indexEntries, account, windowStart) {
  const items = new Map(listing.map((item) => [item.id, item]));
  for (const [id, entry] of Object.entries(indexEntries)) {
    if ((entry.account ?? 'main') === account && Date.parse(entry.submittedAt) >= windowStart && !items.has(id)) {
      items.set(id, { id, title: entry.name });
    }
  }
  return [...items.values()];
}

export function sessionsFor(item, indexEntry) {
  return [...new Set([...(Array.isArray(item.last_edit?.cowork) ? item.last_edit.cowork : []),
    indexEntry?.workspaceSessionId, indexEntry?.sessionId].filter((id) => typeof id === 'string' && id))];
}
