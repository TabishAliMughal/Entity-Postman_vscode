import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as tls from 'node:tls';
import * as http2 from 'node:http2';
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

function sendH2(cur: WireRequest, signal: AbortSignal | undefined, cap: number, t0: number): Promise<WireResponse | 'fallback'> {
  return new Promise((resolve) => {
    const u = new URL(cur.url); const tl = cur.tls ?? {}; let done = false; const end = (r: WireResponse | 'fallback') => { if (!done) { done = true; resolve(r); } };
    const err = (m: string): WireResponse => ({ status: 0, statusText: 'ERR', headers: [], body: Buffer.alloc(0), truncated: false, timeMs: Date.now() - t0, error: m });
    const client = http2.connect(u.origin, { ...(u.protocol === 'https:' ? { ALPNProtocols: ['h2', 'http/1.1'], rejectUnauthorized: cur.verifyTls, ca: tl.ca, cert: tl.cert, key: tl.key, pfx: tl.pfx, passphrase: tl.passphrase, minVersion: tl.minVersion, maxVersion: tl.maxVersion, servername: u.hostname } : {}) } as http2.SecureClientSessionOptions);
    client.on('error', (e: NodeJS.ErrnoException) => { client.destroy(); end(/ALPN|ERR_HTTP2|ERR_SSL/.test(`${e.code}`) && u.protocol === 'https:' ? 'fallback' : err(/SELF_SIGNED|UNABLE_TO_VERIFY|CERT_/.test(e.code ?? '') ? `TLS verification failed (${e.code})` : e.message)); });
    client.on('connect', () => { if (u.protocol === 'https:' && client.alpnProtocol !== 'h2') { client.destroy(); end('fallback'); } });
    client.setTimeout(cur.timeoutMs, () => { client.destroy(); end(err(`timeout after ${cur.timeoutMs / 1000}s`)); });
    signal?.addEventListener('abort', () => { client.destroy(); end(err('cancelled')); }, { once: true });
    const hdrs: http2.OutgoingHttpHeaders = { ':method': cur.method, ':path': u.pathname + u.search }; for (const [k, v] of cur.headers) if (!/^(host|connection|transfer-encoding)$/i.test(k)) hdrs[k.toLowerCase()] = v;
    const rq = client.request(hdrs); const chunks: Buffer[] = []; let size = 0; let truncated = false; let resHeaders: http2.IncomingHttpHeaders = {}; let tFirst = 0;
    rq.on('close', () => { if (!resHeaders[':status'] && u.protocol === 'https:') { client.destroy(); end('fallback'); } }); rq.on('response', (h) => { resHeaders = h; tFirst = Date.now() - t0; }); rq.on('data', (c: Buffer) => { if (size < cap) chunks.push(c.subarray(0, cap - size)); size += c.length; if (size > cap) truncated = true; });
    rq.on('error', (e) => end(u.protocol === 'https:' && !resHeaders[':status'] ? 'fallback' : err(e.message)));
    rq.on('end', () => { if (!resHeaders[':status'] && u.protocol === 'https:') { client.destroy(); return end('fallback'); } const headers: [string, string][] = Object.entries(resHeaders).filter(([k]) => !k.startsWith(':')).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x] as [string, string]) : [[k, String(v)] as [string, string]])); client.close(); const total = Date.now() - t0; end({ status: Number(resHeaders[':status'] ?? 0), statusText: '', headers, body: Buffer.concat(chunks), truncated, timeMs: total, protocol: 'HTTP/2', remoteIp: client.socket?.remoteAddress, timings: { firstByteMs: tFirst, totalMs: total }, rawRequest: Object.entries(hdrs).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n' + (cur.body?.toString('utf8') ?? '') }); });
    if (cur.body) rq.write(cur.body); rq.end();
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
    const tl = cur.tls ?? {}; const h0 = performance.now(); let tDns: number | undefined; let tConn: number | undefined; let tTls: number | undefined; let tFirst = 0; let remoteIp: string | undefined; let certInfo: WireResponse['cert']; let tlsProto: string | undefined;

    const finish = (res: http.IncomingMessage) => {
      tFirst = performance.now();
      const head = (r as unknown as { _header?: string })._header ?? ''; // the exact header bytes Node wrote
      const chunks: Buffer[] = []; let size = 0; let truncated = false;
      res.on('data', (c: Buffer) => { if (size < capBytes) chunks.push(c.subarray(0, capBytes - size)); size += c.length; if (size > capBytes) truncated = true; });
      res.on('error', (e) => resolve(fail(e.message)));
      res.on('end', () => {
        const headers: [string, string][] = []; for (let i = 0; i < res.rawHeaders.length; i += 2) headers.push([res.rawHeaders[i], res.rawHeaders[i + 1]]);
        const status = res.statusCode ?? 0; const loc = res.headers.location;
        if (cur.followRedirects && loc && [301, 302, 303, 307, 308].includes(status)) {
          if (left <= 0) return resolve(fail(`stopped after ${cur.maxRedirects} redirects`));
          const next = new URL(loc, u).toString(); const cross = new URL(next).origin !== u.origin;
          const toGet = status === 303 || ((status === 301 || status === 302) && cur.method === 'POST' && !cur.keepMethod);
          const hh = cur.headers.filter(([k]) => !(cross && !cur.keepAuth && /^(authorization|cookie)$/i.test(k)) && !(toGet && /^content-(type|length)$/i.test(k)));
          return resolve(hop({ ...cur, url: next, method: toGet ? 'GET' : cur.method, body: toGet ? undefined : cur.body, headers: hh }, left - 1).then((x) => ({ ...x, timeMs: Date.now() - t0 })));
        }
        // five consecutive phases of the last hop; they add up to totalMs (FR-076)
        const end = performance.now(); const dns = tDns ?? h0; const conn = tConn ?? dns; const sec = tTls ?? conn; const ms = (a: number, b: number) => Math.round((b - a) * 10) / 10;
        const total = Date.now() - t0;
        resolve({ rawRequest: head + (cur.body?.toString('utf8') ?? ''), status, statusText: res.statusMessage ?? '', headers, body: Buffer.concat(chunks), truncated, timeMs: total, remoteIp, protocol: `HTTP/${res.httpVersion}${tlsProto ? ` ${tlsProto}` : ''}`, cert: certInfo, proxyUsed: proxyUrl?.origin, timings: { dnsMs: ms(h0, dns), connectMs: ms(dns, conn), tlsMs: ms(conn, sec), firstByteMs: ms(sec, tFirst), downloadMs: ms(tFirst, end), totalMs: ms(h0, end) } });
      });
    };
    const tlsOpts: tls.ConnectionOptions = { rejectUnauthorized: cur.verifyTls, ca: tl.ca, cert: tl.cert, key: tl.key, pfx: tl.pfx, passphrase: tl.passphrase, minVersion: tl.minVersion, maxVersion: tl.maxVersion, ciphers: tl.ciphers };
    const base: https.RequestOptions = { host: u.hostname, port: u.port || (secure ? 443 : 80), path: u.pathname + u.search, servername: u.hostname, method: cur.method, headers: flat as unknown as http.OutgoingHttpHeaders, timeout: cur.timeoutMs, agent: cur.agent ?? false, ...(secure ? tlsOpts : {}) };
    let r: http.ClientRequest;
    const onErr = (e: NodeJS.ErrnoException) => resolve(fail(/SELF_SIGNED|UNABLE_TO_VERIFY|CERT_|DEPTH_ZERO/.test(e.code ?? '') ? `TLS verification failed (${e.code}); add the CA to the environment or turn off "verify TLS" for this request` : /ERR_SSL|ssl|tls|alert|protocol version|handshake/i.test(`${e.code} ${e.message}`) ? `TLS error: ${e.message}${tl.ciphers || tl.minVersion || tl.maxVersion ? ' (check the TLS version / cipher settings; BoringSSL in VS Code supports a limited set)' : ''}` : e.message || String(e.code)));
    const start = (opts: https.RequestOptions, lib: typeof http | typeof https) => {
      try { r = lib.request(opts, finish); } catch (e) { return resolve(fail((e as Error).message)); }
      r.on('socket', (s) => {
        s.on('lookup', () => { tDns = performance.now(); });
        s.on('connect', () => { tConn = performance.now(); });
        s.on('secureConnect', () => { tTls = performance.now(); const ts = s as tls.TLSSocket; tlsProto = ts.getProtocol() ?? undefined; const c = ts.getPeerCertificate(); if (c?.subject) certInfo = { subject: String(c.subject.CN ?? JSON.stringify(c.subject)), validTo: c.valid_to }; });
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
  if (req.http === '2' || req.http === '2c') {
    return sendH2(req, signal, capBytes, t0).then((r) => (r === 'fallback' ? hop(req, req.maxRedirects).then((x) => ({ ...x, notice: 'server does not support HTTP/2; used HTTP/1.1' })) : r));
  }
  return hop(req, req.maxRedirects);
}
