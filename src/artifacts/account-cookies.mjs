// Browser-target CDP only: never attaches to the operator's login page.
export async function readCookieMetadata(port, overrides = {}) {
  const { fetchImpl = fetch, WebSocketImpl = WebSocket, timeoutMs = 3_000 } = overrides;
  const response = await fetchImpl(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
  const { webSocketDebuggerUrl } = await response.json();
  if (typeof webSocketDebuggerUrl !== 'string') throw new Error('Chrome reported no browser WebSocket URL');
  const socket = new WebSocketImpl(webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Cookie metadata timed out')), timeoutMs);
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Storage.getCookies' }));
      socket.onerror = () => { clearTimeout(timer); reject(new Error('Cookie metadata unavailable')); };
      socket.onmessage = (event) => {
        let message;
        try { message = JSON.parse(event.data); } catch { clearTimeout(timer); reject(new Error('Invalid cookie metadata')); return; }
        if (message.id !== 1) return;
        clearTimeout(timer);
        if (message.error) { reject(new Error('Cookie metadata unavailable')); return; }
        const cookies = message.result?.cookies ?? [];
        const matches = cookies.filter((cookie) => /(^|\.)claude\.ai$/.test(cookie.domain) && cookie.name.startsWith('sessionKey'));
        const expiry = matches.map((cookie) => cookie.expires).filter((value) => Number.isFinite(value) && value > 0);
        resolve({ loggedIn: matches.length > 0, expiresAt: expiry.length ? new Date(Math.min(...expiry) * 1000).toISOString() : null });
      };
    });
  } finally { socket.close(); }
}
