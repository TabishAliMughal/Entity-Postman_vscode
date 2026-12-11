import { spawn, execFile } from 'node:child_process';
import type { WireRequest, WireResponse } from './types';

export interface CurlFeatures { version: string; http3: boolean; spnego: boolean; unixSocket: boolean; http2: boolean }
export function parseVersion(out: string): CurlFeatures {
  const feat = (/Features:(.*)/.exec(out)?.[1] ?? '').toLowerCase(); const ver = /curl\s+(\S+)/.exec(out)?.[1] ?? '';
  return { version: ver, http3: /http3|http3-ngtcp2|\bhttp3\b/.test(feat) || /ngtcp2|quiche|nghttp3/i.test(out), spnego: /spnego|gss-api|kerberos|sspi/.test(feat), http2: /http2/.test(feat), unixSocket: /unix/.test(feat) || /unixsockets/.test(feat) };
}
export function detectCurl(bin = 'curl'): Promise<CurlFeatures | undefined> {
  return new Promise((ok) => execFile(bin, ['--version'], { timeout: 5000, windowsHide: true }, (e, out) => ok(e ? undefined : parseVersion(out))));
}
const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`;

// Builds a curl config for stdin so no secret appears on the command line (FR-141).
export function curlConfig(r: WireRequest, o: { http3?: boolean; negotiate?: boolean; user?: string } = {}): string {
  const l = [`url = ${q(r.url)}`, `request = ${q(r.method)}`, 'silent', 'show-error', 'include', `max-time = ${Math.ceil(r.timeoutMs / 1000)}`];
  if (r.followRedirects) { l.push('location', `max-redirs = ${r.maxRedirects}`); } if (!r.verifyTls) l.push('insecure');
  for (const [n, v] of r.headers) l.push(`header = ${q(v === '' ? `${n};` : `${n}: ${v}`)}`);
  if (r.body) l.push(`data-binary = ${q('@-')}`.replace('"@-"', '"@-"')); if (o.http3) l.push('http3'); if (o.negotiate) l.push('negotiate', `user = ${q(o.user ?? ':')}`);
  if (r.proxy) l.push(`proxy = ${q(r.proxy.url)}`); if (r.tls?.minVersion) l.push(`tlsv${r.tls.minVersion.replace('TLSv', '')}`);
  return l.join('\n') + '\n';
}
// The body can't share stdin with the config, so large/odd bodies go through a temp file chosen by the host; here we inline small text via `data-raw`.
export function curlConfigInline(r: WireRequest, o: { http3?: boolean; negotiate?: boolean; user?: string } = {}): string {
  const base = curlConfig({ ...r, body: undefined }, o); return r.body ? base + `data-binary = ${q(r.body.toString('latin1'))}\n` : base;
}
export function parseCurlOutput(buf: Buffer, t0: number): WireResponse {
  let rest = buf; let head = ''; let status = 0; let statusText = ''; let headers: [string, string][] = [];
  for (;;) { const i = rest.indexOf('\r\n\r\n'); if (i < 0 || !rest.toString('latin1', 0, 5).startsWith('HTTP/')) break; head = rest.toString('latin1', 0, i); rest = rest.subarray(i + 4); const lines = head.split('\r\n'); const m = /^HTTP\/\S+\s+(\d+)\s*(.*)$/.exec(lines[0]); status = Number(m?.[1] ?? 0); statusText = m?.[2] ?? ''; headers = lines.slice(1).map((x) => { const k = x.indexOf(':'); return [x.slice(0, k), x.slice(k + 1).trim()] as [string, string]; }); if (status !== 100 && !(status >= 300 && status < 400 && false)) { if (!/^HTTP\/\S+\s+(1\d\d)/.test(rest.toString('latin1', 0, 12)) && !/^HTTP\//.test(rest.toString('latin1', 0, 5))) break; } }
  return { status, statusText, headers, body: rest, truncated: false, timeMs: Date.now() - t0 };
}
export function sendViaCurl(r: WireRequest, o: { bin?: string; http3?: boolean; negotiate?: boolean; user?: string; signal?: AbortSignal } = {}): Promise<WireResponse> {
  const t0 = Date.now();
  return new Promise((ok) => {
    const p = spawn(o.bin ?? 'curl', ['--config', '-'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); const out: Buffer[] = []; let err = '';
    p.stdout.on('data', (d: Buffer) => out.push(d)); p.stderr.on('data', (d: Buffer) => (err += d));
    p.on('error', (e) => ok({ status: 0, statusText: 'ERR', headers: [], body: Buffer.alloc(0), truncated: false, timeMs: Date.now() - t0, error: `could not run curl: ${e.message}` }));
    p.on('close', (code) => ok(code === 0 || out.length ? parseCurlOutput(Buffer.concat(out), t0) : { status: 0, statusText: 'ERR', headers: [], body: Buffer.alloc(0), truncated: false, timeMs: Date.now() - t0, error: err.trim() || `curl exited ${code}` }));
    o.signal?.addEventListener('abort', () => p.kill(), { once: true }); p.stdin.end(curlConfigInline(r, o));
  });
}
