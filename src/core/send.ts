import * as http from 'node:http';
import * as https from 'node:https';
import { URL } from 'node:url';
import type { WireRequest, WireResponse } from './types';

export function send(req: WireRequest, signal?: AbortSignal, capBytes = 5 * 1024 * 1024): Promise<WireResponse> {
  const t0 = Date.now();
  const fail = (error: string): WireResponse => ({ status: 0, statusText: 'ERR', headers: [], body: Buffer.alloc(0), truncated: false, timeMs: Date.now() - t0, error });
  const hop = (cur: WireRequest, left: number): Promise<WireResponse> => new Promise((resolve) => {
    let u: URL;
    try { u = new URL(cur.url); } catch { return resolve(fail(`invalid URL: ${cur.url}`)); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return resolve(fail(`unsupported scheme ${u.protocol}`));
    const lib = u.protocol === 'https:' ? https : http;
    // rawHeaders via array keeps duplicates, order and empty values on the wire
    const hs = [...cur.headers];
    const has = (n: string) => hs.some(([k]) => k.toLowerCase() === n);
    if (!has('host')) hs.push(['Host', u.host]);
    if (cur.body && !has('content-length') && !has('transfer-encoding')) hs.push(['Content-Length', String(cur.body.length)]);
    const flat: string[] = hs.flatMap(([k, v]) => [k, v]);
    const r = lib.request(u, { method: cur.method, headers: flat as unknown as http.OutgoingHttpHeaders, rejectUnauthorized: cur.verifyTls, timeout: cur.timeoutMs, agent: false } as https.RequestOptions, (res) => {
      const chunks: Buffer[] = []; let size = 0; let truncated = false;
      res.on('data', (c: Buffer) => { if (size < capBytes) { chunks.push(c.subarray(0, capBytes - size)); } else truncated = true; size += c.length; if (size > capBytes) truncated = true; });
      res.on('error', (e) => resolve(fail(e.message)));
      res.on('end', () => {
        const headers: [string, string][] = []; for (let i = 0; i < res.rawHeaders.length; i += 2) headers.push([res.rawHeaders[i], res.rawHeaders[i + 1]]);
        const status = res.statusCode ?? 0; const loc = res.headers.location;
        if (cur.followRedirects && loc && [301, 302, 303, 307, 308].includes(status)) {
          if (left <= 0) return resolve(fail(`stopped after ${cur.maxRedirects} redirects`));
          const next = new URL(loc, u).toString(); const cross = new URL(next).origin !== u.origin;
          const toGet = status === 303 || ((status === 301 || status === 302) && cur.method === 'POST');
          const hs = cur.headers.filter(([k]) => !(cross && /^(authorization|cookie)$/i.test(k)) && !(toGet && /^content-(type|length)$/i.test(k)));
          return resolve(hop({ ...cur, url: next, method: toGet ? 'GET' : cur.method, body: toGet ? undefined : cur.body, headers: hs }, left - 1).then((x) => ({ ...x, timeMs: Date.now() - t0 })));
        }
        resolve({ status, statusText: res.statusMessage ?? '', headers, body: Buffer.concat(chunks), truncated, timeMs: Date.now() - t0 });
      });
    });
    r.on('timeout', () => r.destroy(new Error(`timeout after ${cur.timeoutMs / 1000}s`)));
    r.on('error', (e: NodeJS.ErrnoException) => resolve(fail(/SELF_SIGNED|UNABLE_TO_VERIFY|CERT_/.test(e.code ?? '') ? `TLS verification failed (${e.code}); turn off "verify TLS" for this request to send anyway` : e.message || String(e.code))));
    if (signal) { if (signal.aborted) r.destroy(new Error('cancelled')); else signal.addEventListener('abort', () => r.destroy(new Error('cancelled')), { once: true }); }
    if (cur.body) r.write(cur.body);
    r.end();
  });
  return hop(req, req.maxRedirects);
}
