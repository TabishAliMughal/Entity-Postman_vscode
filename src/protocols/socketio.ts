import { io } from 'socket.io-client';

export async function socketSession(a: { url: string; event: string; data: unknown; listenMs: number; headers?: Record<string, string>; log: (s: string) => void }): Promise<{ ack?: unknown; events: { event: string; args: unknown[] }[] }> {
  const u = new URL(a.url); const s = io(u.origin + u.pathname.replace(/\/$/, ''), { transports: ['websocket'], extraHeaders: a.headers, reconnection: false, timeout: 10000 }); const events: { event: string; args: unknown[] }[] = [];
  s.onAny((event, ...args) => { events.push({ event, args }); a.log(`<- ${event} ${JSON.stringify(args)}`); });
  await new Promise<void>((ok, fail) => { s.once('connect', () => { a.log(`connected ${s.id}`); ok(); }); s.once('connect_error', (e) => fail(e)); });
  const ack = await new Promise<unknown>((ok) => { const t = setTimeout(() => ok(undefined), a.listenMs); s.emit(a.event, a.data, (r: unknown) => { clearTimeout(t); a.log(`ack ${JSON.stringify(r)}`); ok(r); }); a.log(`-> ${a.event} ${JSON.stringify(a.data)}`); });
  await new Promise((r) => setTimeout(r, Math.min(a.listenMs, 1000))); s.close(); return { ack, events };
}
