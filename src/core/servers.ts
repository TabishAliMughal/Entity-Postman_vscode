import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RequestFile } from './types';

export interface LogEntry { at: number; method: string; url: string; headers: [string, string][]; body: string; matched?: string }
const raw = (q: http.IncomingMessage): [string, string][] => { const h: [string, string][] = []; for (let i = 0; i < q.rawHeaders.length; i += 2) h.push([q.rawHeaders[i], q.rawHeaders[i + 1]]); return h; };
const listen = (srv: http.Server, port: number) => new Promise<number>((ok, fail) => { srv.once('error', (e: NodeJS.ErrnoException) => fail(new Error(e.code === 'EADDRINUSE' ? `port ${port} is already in use; choose another port` : e.message))); srv.listen(port, '127.0.0.1', () => ok((srv.address() as AddressInfo).port)); });

export interface Mock { port: number; log: LogEntry[]; stop(): Promise<void> }
// Match on method, path and query from saved examples (FR-136). Binds 127.0.0.1 only.
export async function startMock(reqs: RequestFile[], opts: { port?: number; latencyMs?: number; statusOverride?: number } = {}): Promise<Mock> {
  const routes = reqs.filter((r) => r.examples?.length).map((r) => { const u = new URL(r.url.replace(/\{\{[^}]+\}\}/g, '').replace(/^(?!https?:)/, 'http://x'), 'http://x'); return { r, path: u.pathname.replace(/\/+$/, '') || '/', query: u.searchParams }; });
  const log: LogEntry[] = [];
  const srv = http.createServer((q, s) => {
    const u = new URL(q.url ?? '/', 'http://x'); const path = u.pathname.replace(/\/+$/, '') || '/'; const entry: LogEntry = { at: Date.now(), method: q.method ?? '', url: q.url ?? '', headers: raw(q), body: '' };
    const ch: Buffer[] = []; q.on('data', (c) => ch.push(c)); q.on('end', () => {
      entry.body = Buffer.concat(ch).toString(); log.push(entry);
      const hit = routes.filter((x) => x.r.method === q.method && x.path === path && [...x.query].every(([k, v]) => u.searchParams.get(k) === v)).sort((a, b) => b.query.size - a.query.size)[0];
      const reply = () => {
        if (!hit) { s.writeHead(404, { 'content-type': 'application/json' }); return s.end(JSON.stringify({ error: 'no saved example matches', method: q.method, path })); }
        const ex = hit.r.examples![0]; entry.matched = hit.r.name; s.writeHead(opts.statusOverride ?? ex.status, ex.headers.map((h) => [h.name, h.value]).flat() as string[]); s.end(ex.body);
      };
      opts.latencyMs ? setTimeout(reply, opts.latencyMs) : reply();
    });
  });
  const port = await listen(srv, opts.port ?? 0);
  return { port, log, stop: () => new Promise((ok) => { srv.closeAllConnections(); srv.close(() => ok()); }) };
}

export interface Webhook { port: number; log: LogEntry[]; stop(): Promise<void> }
export async function startWebhook(opts: { port?: number; status?: number; body?: string; contentType?: string } = {}): Promise<Webhook> {
  const log: LogEntry[] = [];
  const srv = http.createServer((q, s) => { const ch: Buffer[] = []; q.on('data', (c) => ch.push(c)); q.on('end', () => { log.push({ at: Date.now(), method: q.method ?? '', url: q.url ?? '', headers: raw(q), body: Buffer.concat(ch).toString() }); s.writeHead(opts.status ?? 200, { 'content-type': opts.contentType ?? 'application/json' }); s.end(opts.body ?? '{"received":true}'); }); });
  const port = await listen(srv, opts.port ?? 0);
  return { port, log, stop: () => new Promise((ok) => { srv.closeAllConnections(); srv.close(() => ok()); }) };
}

// ---- load test (FR-138): runs in-process here; the host runs it in a worker with the same hard cap ----
export const MAX_VUS = 200;
export interface LoadResult { total: number; errors: number; errorRate: number; p50: number; p95: number; p99: number; maxConcurrent: number; rps: number }
export async function loadTest(doRequest: () => Promise<{ status: number; error?: string }>, o: { vus: number; durationMs: number; rampMs?: number; signal?: AbortSignal }): Promise<LoadResult> {
  const vus = Math.min(o.vus, MAX_VUS); const lat: number[] = []; let errors = 0; let cur = 0; let max = 0; const t0 = Date.now(); const end = t0 + o.durationMs;
  const worker = async (i: number) => {
    if (o.rampMs) await new Promise((r) => setTimeout(r, (o.rampMs! * i) / vus));
    while (Date.now() < end && !o.signal?.aborted) { cur++; max = Math.max(max, cur); const s = Date.now(); const r = await doRequest().catch(() => ({ status: 0, error: 'x' })); cur--; lat.push(Date.now() - s); if (r.error || r.status >= 500 || r.status === 0) errors++; }
  };
  await Promise.all(Array.from({ length: vus }, (_, i) => worker(i)));
  lat.sort((a, b) => a - b); const p = (q: number) => lat[Math.min(lat.length - 1, Math.floor(lat.length * q))] ?? 0;
  return { total: lat.length, errors, errorRate: lat.length ? errors / lat.length : 0, p50: p(0.5), p95: p(0.95), p99: p(0.99), maxConcurrent: max, rps: lat.length / ((Date.now() - t0) / 1000) };
}
export function k6Script(method: string, url: string, headers: [string, string][], body: string | undefined, vus: number, duration: string): string {
  return `import http from 'k6/http';\nexport const options = { vus: ${Math.min(vus, MAX_VUS)}, duration: ${JSON.stringify(duration)} };\nexport default function () {\n  http.request(${JSON.stringify(method)}, ${JSON.stringify(url)}, ${body !== undefined ? JSON.stringify(body) : 'null'}, { headers: ${JSON.stringify(Object.fromEntries(headers))} });\n}\n`;
}
