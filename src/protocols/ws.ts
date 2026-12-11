import WebSocket from 'ws';

export interface WsHandle { send(data: string | Buffer, binary?: boolean): void; close(code?: number): void; done: Promise<{ code: number; reason: string }> }
export function connectWs(url: string, o: { headers?: Record<string, string>; protocols?: string[]; rejectUnauthorized?: boolean }, onMsg: (m: { at: number; dir: 'in' | 'out' | 'info'; binary: boolean; data: string }) => void): Promise<WsHandle> {
  return new Promise((ok, fail) => {
    const ws = new WebSocket(url, o.protocols, { headers: o.headers, rejectUnauthorized: o.rejectUnauthorized ?? true });
    const done = new Promise<{ code: number; reason: string }>((res) => ws.on('close', (code, reason) => { onMsg({ at: Date.now(), dir: 'info', binary: false, data: `closed ${code} ${reason}` }); res({ code, reason: reason.toString() }); }));
    ws.on('message', (d, bin) => onMsg({ at: Date.now(), dir: 'in', binary: bin, data: bin ? (d as Buffer).toString('hex') : d.toString() }));
    ws.once('open', () => { onMsg({ at: Date.now(), dir: 'info', binary: false, data: `connected${ws.protocol ? ` (${ws.protocol})` : ''}` }); ok({ send: (d, bin) => { ws.send(d, { binary: !!bin }); onMsg({ at: Date.now(), dir: 'out', binary: !!bin, data: bin ? (d as Buffer).toString('hex') : String(d) }); }, close: (c = 1000) => ws.close(c), done }); });
    ws.once('error', (e) => fail(e)); ws.once('unexpected-response', (_q, r) => fail(new Error(`handshake rejected: ${r.statusCode}`)));
  });
}
