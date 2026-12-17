import { setTimeout as delay } from 'node:timers/promises';
import { designBackend } from './backend.mjs';
import { cookieOrgExpression, omelette } from './rpc.mjs';

const CF_TEXT = /just a moment|checking your browser|attention required|잠시만/i;
export const readyTimeout = () => Number(process.env.CLAUDE_DESIGN_READY_TIMEOUT_MS || 45_000);

export class NotLoggedInError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotLoggedInError';
  }
}

export function loginHelp(detail) {
  const suffix = detail ? ` Detail: ${detail}` : '';
  return `Not logged in to Claude Design. Run design_login, then retry. If Chrome cannot start, check CLAUDE_DESIGN_CHROME.${suffix}`;
}

function orgFromMe(me) {
  return me?.organizationUuid || me?.orgUuid || me?.organization?.uuid || null;
}

export async function probePage(page) {
  let cookieOrg = null;
  try {
    cookieOrg = await page.evaluate(cookieOrgExpression());
    if (designBackend() === 'artifacts') {
      if (!cookieOrg) return { result: null, lastError: 'No organization cookie found' };
      // Lazy import avoids session -> API -> session initialization cycles.
      const { frameRequest } = await import('./artifacts/api.mjs');
      await frameRequest({ page, org: cookieOrg }, 'GET', '/api/frame/types');
      return { result: { org: cookieOrg, me: null }, lastError: null };
    }
    const me = await omelette(page, 'GetMe', {}, cookieOrg);
    const text = String(me?.__text || '');
    const org = cookieOrg || orgFromMe(me);
    if (org && !CF_TEXT.test(text)) return { result: { org, me }, lastError: null };
    return { result: null, lastError: org ? 'Cloudflare interstitial still rendering' : 'GetMe returned no organization uuid' };
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return { result: null, lastError: String(error?.message || error) };
  }
}

export async function waitForReady(page, timeoutMs = readyTimeout(), { signedIn = null, pollMs = 2_500, signal } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  let unauthorized = 0;
  let signedOut = 0;
  for (;;) {
    signal?.throwIfAborted();
    const probe = await probePage(page);
    signal?.throwIfAborted();
    if (probe.result) return probe.result;
    if (probe.lastError) lastError = probe.lastError;
    unauthorized = /\bHTTP 401\b/.test(probe.lastError) ? unauthorized + 1 : 0;
    if (unauthorized === 2) {
      throw new NotLoggedInError(loginHelp(`HTTP 401 on two consecutive probes; last probe error: ${probe.lastError}`));
    }
    if (signedIn) {
      try {
        const present = await signedIn();
        if (present === false) signedOut += 1;
        if (present === true) signedOut = 0;
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        // A failed CDP read provides no evidence for or against sign-in.
      }
      if (signedOut === 2) throw new NotLoggedInError(loginHelp('no claude.ai sessionKey cookie'));
    }
    if (Date.now() >= deadline) {
      const detail = `login required or Cloudflare not cleared in time${lastError ? `; last probe error: ${lastError}` : ''}`;
      throw new NotLoggedInError(loginHelp(detail));
    }
    await delay(pollMs, undefined, { signal });
  }
}

export async function readyOrNull(page, timeoutMs, options) {
  try {
    return await waitForReady(page, timeoutMs, options);
  } catch (error) {
    if (error instanceof NotLoggedInError) return null;
    throw error;
  }
}
