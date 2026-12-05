import test from 'node:test';
import assert from 'node:assert/strict';
import { openNewDesign, openNewDesignSystem } from '../src/artifacts/composer.mjs';

const CHAT = '22222222-2222-2222-2222-222222222222';
const PLACEHOLDER = 'a57e1d00-0000-4e1d-b474-d73281c36e28';
const REAL = '76e22918-61f4-4282-ab95-75c8d45ca26d';
const at = (id) => `https://claude.ai/chat/${CHAT}?artifact=${id}`;

// url() answers with the scripted sequence, then stays on its last entry.
function scriptedPage(urls) {
  let reads = 0;
  let clicked = false;
  return {
    goto: async () => {},
    evaluate: async () => { clicked = true; return true; },
    url: () => (clicked ? urls[Math.min(reads++, urls.length - 1)] : 'https://claude.ai/artifacts/design'),
  };
}

for (const open of [openNewDesign, openNewDesignSystem]) {
  test(`Given the card routes through a placeholder id, when ${open.name} opens, then the created artifact id is returned`, async () => {
    const page = scriptedPage([at(PLACEHOLDER), at(PLACEHOLDER), at(REAL)]); // Given
    const result = await open(page); // When
    assert.deepEqual(result, { surface: 'chat', sessionId: null, chatId: CHAT, projectId: REAL }); // Then
  });
}

test('Given the URL changes id between polls, when opening a design, then the id that stays is returned', async () => {
  const other = '33333333-3333-4333-8333-333333333333';
  const page = scriptedPage([at(other), at(REAL)]); // Given
  const result = await openNewDesign(page); // When
  assert.equal(result.projectId, REAL); // Then
});
