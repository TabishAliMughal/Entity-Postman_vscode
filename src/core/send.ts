import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as tls from 'node:tls';
import { URL } from 'node:url';
import type { WireRequest, WireResponse } from './types';

export function bypassProxy(host: string, list: string[] = []): boolean {
  return list.some((p) => { p = p.trim().toLowerCase(); return p === '*' || host.toLowerCase() === p || (p.startsWith('.') ? host.toLowerCase().endsWith(p) : host.toLowerCase().endsWith('.' + p)); });
}

function connectViaProxy(proxy: URL, target: URL, auth?: string, timeout = 30000): Promise<net.Socket> {
  return new Promise((ok, fail) => {
    const req = http.request({ host: proxy.hostname, port: proxy.port || 80, method: 'CONNECT', path: `${target.hostname}:${target.port || 443}`, timeout, headers: { Host: `${target.hostname}:${target.port || 443}`, ...(auth ? { 'Proxy-Authorization': auth } : {}) } });
    req.on('connect', (res, socket) => (res.statusCode === 200 ? ok(socket) : (socket.destroy(), fail(new Error(`proxy CONNECT refused: ${res.statusCode}`)))));
    req.on('error', fail); req.on('timeout', () => req.destroy(new Error('proxy timeout'))); req.end();
  });
}

export function send(req: WireRequest, signal?: AbortSignal, capBytes = 5 * 1024 * 1024): Promise<WireResponse> {
  const t0 = Date.now();
  const fail = (error: string): WireResponse => ({ status: 0, statusText: 'ERR', headers: [], body: Buffer.alloc(0), truncated: false, timeMs: Date.now() - t0, error });
  const hop = (cur: WireRequest, left: number): Promise<WireResponse> => new Promise((resolve) => {
    let u: URL;
    try { u = new URL(cur.url); } catch { return resolve(fail(`invalid URL: ${cur.url}`)); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return resolve(fail(`unsupported scheme ${u.protocol}`));
    const secure = u.protocol === 'https:';
    const hs = [...cur.headers];
    const has = (n: string) => hs.some(([k]) => k.toLowerCase() === n);
    if (!has('host')) hs.push(['Host', u.host]);
    if (cur.body && !has('content-length') && !has('transfer-encoding')) hs.push(['Content-Length', String(cur.body.length)]);
    const flat: string[] = hs.flatMap(([k, v]) => [k, v]);
    const proxyUrl = cur.proxy && !bypassProxy(u.hostname, cur.proxy.noProxy) ? new URL(cur.proxy.url) : undefined;
    const pAuth = cur.proxy?.username ? `Basic ${Buffer.from(`${cur.proxy.username}:${cur.proxy.password ?? ''}`).toString('base64')}` : undefined;
    const tl = cur.tls ?? {}; let tConn = 0; let tTls = 0; let tFirst = 0; let remoteIp: string | undefined; let certInfo: WireResponse['cert']; let tlsProto: string | undefined;

    const finish = (res: http.IncomingMessage) => {
      tFirst = Date.now() - t0;
      const chunks: Buffer[] = []; let size = 0; let truncated = false;
      res.on('data', (c: Buffer) => { if (size < capBytes) chunks.push(c.subarray(0, capBytes - size)); size += c.length; if (size > capBytes) truncated = true; });
      res.on('error', (e) => resolve(fail(e.message)));
      res.on('end', () => {
        const headers: [string, string][] = []; for (let i = 0; i < res.rawHeaders.length; i += 2) headers.push([res.rawHeaders[i], res.rawHeaders[i + 1]]);
        const status = res.statusCode ?? 0; const loc = res.headers.location;
        if (cur.followRedirects && loc && [301, 302, 303, 307, 308].includes(status)) {
          if (left <= 0) return resolve(fail(`stopped after ${cur.maxRedirects} redirects`));
          const next = new URL(loc, u).toString(); const cross = new URL(next).origin !== u.origin;
          const toGet = status === 303 || ((status === 301 || status === 302) && cur.method === 'POST');
          const hh = cur.headers.filter(([k]) => !(cross && /^(authorization|cookie)$/i.test(k)) && !(toGet && /^content-(type|length)$/i.test(k)));
          return resolve(hop({ ...cur, url: next, method: toGet ? 'GET' : cur.method, body: toGet ? undefined : cur.body, headers: hh }, left - 1).then((x) => ({ ...x, timeMs: Date.now() - t0 })));
        }
        const total = Date.now() - t0;
        resolve({ status, statusText: res.statusMessage ?? '', headers, body: Buffer.concat(chunks), truncated, timeMs: total, remoteIp, protocol: `HTTP/${res.httpVersion}${tlsProto ? ` ${tlsProto}` : ''}`, cert: certInfo, proxyUsed: proxyUrl?.origin, timings: { connectMs: tConn, tlsMs: tTls, firstByteMs: tFirst, totalMs: total } });
      });
    };
    const tlsOpts: tls.ConnectionOptions = { rejectUnauthorized: cur.verifyTls, ca: tl.ca, cert: tl.cert, key: tl.key, pfx: tl.pfx, passphrase: tl.passphrase, minVersion: tl.minVersion, maxVersion: tl.maxVersion, ciphers: tl.ciphers };
    const base: https.RequestOptions = { host: u.hostname, port: u.port || (secure ? 443 : 80), path: u.pathname + u.search, servername: u.hostname, method: cur.method, headers: flat as unknown as http.OutgoingHttpHeaders, timeout: cur.timeoutMs, agent: cur.agent ?? false, ...(secure ? tlsOpts : {}) };
    let r: http.ClientRequest;
    const onErr = (e: NodeJS.ErrnoException) => resolve(fail(/SELF_SIGNED|UNABLE_TO_VERIFY|CERT_|DEPTH_ZERO/.test(e.code ?? '') ? `TLS verification failed (${e.code}); add the CA to the environment or turn off "verify TLS" for this request` : /ERR_SSL|ssl|tls|alert|protocol version|handshake/i.test(`${e.code} ${e.message}`) ? `TLS error: ${e.message}${tl.ciphers || tl.minVersion || tl.maxVersion ? ' (check the TLS version / cipher settings; BoringSSL in VS Code supports a limited set)' : ''}` : e.message || String(e.code)));
    const start = (opts: https.RequestOptions, lib: typeof http | typeof https) => {
      r = lib.request(opts, finish);
      r.on('socket', (s) => {
        const tc = Date.now();
        s.on('connect', () => { tConn = Date.now() - t0; });
        s.on('secureConnect', () => { tTls = Date.now() - tc; const ts = s as tls.TLSSocket; tlsProto = ts.getProtocol() ?? undefined; const c = ts.getPeerCertificate(); if (c?.subject) certInfo = { subject: String(c.subject.CN ?? JSON.stringify(c.subject)), validTo: c.valid_to }; });
        s.on('connect', () => { remoteIp = (s as net.Socket).remoteAddress; });
        if (!remoteIp) remoteIp = (s as net.Socket).remoteAddress;
      });
      r.on('timeout', () => r.destroy(new Error(`timeout after ${cur.timeoutMs / 1000}s`)));
      r.on('error', onErr);
      if (signal) { if (signal.aborted) r.destroy(new Error('cancelled')); else signal.addEventListener('abort', () => r.destroy(new Error('cancelled')), { once: true }); }
      if (cur.body) r.write(cur.body);
      r.end();
    };

    if (cur.socketPath) return start({ ...base, socketPath: cur.socketPath, path: u.pathname + u.search }, secure ? https : http);
    if (proxyUrl && !secure) { // plain http through a proxy: absolute-form request line
      const h2 = [...flat]; if (pAuth) h2.push('Proxy-Authorization', pAuth);
      return start({ ...base, headers: h2 as unknown as http.OutgoingHttpHeaders, host: proxyUrl.hostname, port: proxyUrl.port || 80, path: cur.url }, http);
    }
    if (proxyUrl && secure) {
      connectViaProxy(proxyUrl, u, pAuth, cur.timeoutMs).then((sock) => start({ ...base, createConnection: () => tls.connect({ ...tlsOpts, socket: sock, servername: u.hostname }), host: u.hostname, port: u.port || 443, path: u.pathname + u.search } as https.RequestOptions, https), (e) => resolve(fail(String(e.message))));
      return;
    }
    start(base, secure ? https : http);
  });
  return hop(req, req.maxRedirects);
}
