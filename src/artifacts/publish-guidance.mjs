// Cowork turns publish after every file write (10–16 publishes per turn observed 2026-10-19), and an
// account may publish only 200 times per UTC day. Appending this note to design prompts asks Claude to
// batch them into one publish call. CLAUDE_DESIGN_BATCH_PUBLISH=0 turns it off.
export const PUBLISH_GUIDANCE = [
  '[게시 지침] Artifact publish 는 계정당 하루 200회 한도가 있다.',
  '파일을 모두 작성·수정한 뒤 마지막에 publish 를 한 번만 호출하고(여러 파일은 files 로 묶는다), 파일마다·수정마다 publish 하지 않는다.',
  '확인 후 고칠 것이 있으면 수정을 모아 한 번 더 publish 한다.',
].join('\n');

export function withPublishGuidance(prompt, env = process.env) {
  if (env.CLAUDE_DESIGN_BATCH_PUBLISH === '0') return prompt;
  return `${prompt}\n\n${PUBLISH_GUIDANCE}`;
}
