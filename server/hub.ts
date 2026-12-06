import type { WebSocket } from 'ws';

/** Every open browser tab, and the user behind it. Broadcasts go to all of them. */
export class Hub {
  private sockets = new Map<WebSocket, string>();
  /** The sign-in session (its hash) each tab was opened with. Signing out, a reset or expiry closes its tabs. */
  private sessions = new Map<WebSocket, string>();
  private heartbeat: NodeJS.Timeout;

  constructor() {
    // Pings keep reverse proxies from closing idle connections.
    this.heartbeat = setInterval(() => {
      for (const ws of this.sockets.keys()) {
        if (ws.readyState === ws.OPEN) ws.ping();
      }
    }, 30_000);
    this.heartbeat.unref();
  }

  add(ws: WebSocket, userId: string, sessionHash?: string): void {
    this.sockets.set(ws, userId);
    if (sessionHash) this.sessions.set(ws, sessionHash);
    this.send(ws, { type: 'presence', online: this.online() });
    this.broadcast({ type: 'presence', online: this.online() });
  }

  remove(ws: WebSocket): void {
    this.sessions.delete(ws);
    if (this.sockets.delete(ws)) this.broadcast({ type: 'presence', online: this.online() });
  }

  /** Sends an event to every tab one person has open. */
  sendToUser(userId: string, event: Record<string, unknown>): void {
    const data = JSON.stringify(event);
    for (const [ws, id] of this.sockets) {
      if (id === userId && ws.readyState === ws.OPEN) ws.send(data);
    }
  }

  /** Closes the tabs opened with one session, when it signs out. */
  closeSession(sessionHash: string): void {
    for (const [ws, hash] of this.sessions) if (hash === sessionHash) this.drop(ws);
  }

  /** Closes every tab one person has open, when their password is reset. */
  closeUser(userId: string): void {
    for (const [ws, id] of this.sockets) if (id === userId) this.drop(ws);
  }

  /** Closes tabs whose session has ended some other way (expired, or deleted from the database). */
  async recheck(live: (hashes: string[]) => Promise<Set<string>>): Promise<void> {
    const hashes = [...new Set(this.sessions.values())];
    if (!hashes.length) return;
    const ok = await live(hashes);
    for (const [ws, hash] of this.sessions) if (!ok.has(hash)) this.drop(ws);
  }

  private drop(ws: WebSocket): void {
    this.remove(ws);
    ws.close(4401, 'signed out');
  }

  online(): string[] {
    return [...new Set(this.sockets.values())];
  }

  /** Sends to everyone, or only to (or to everyone except) the given people. */
  broadcast(event: Record<string, unknown>, only?: Set<string> | null, except?: Set<string> | null): void {
    const data = JSON.stringify(event);
    for (const [ws, userId] of this.sockets) {
      if (only && !only.has(userId)) continue;
      if (except && except.has(userId)) continue;
      if (ws.readyState === ws.OPEN) ws.send(data);
    }
  }

  private send(ws: WebSocket, event: Record<string, unknown>): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
  }

  close(): void {
    clearInterval(this.heartbeat);
    for (const ws of this.sockets.keys()) ws.close(1001, 'server shutting down');
    this.sockets.clear();
  }
}
