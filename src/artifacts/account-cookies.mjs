import { sessionCookieMetadata } from '../chrome-launch.mjs';

export function readCookieMetadata(port, overrides = {}) {
  return sessionCookieMetadata(port, { timeoutMs: 3_000, ...overrides });
}
