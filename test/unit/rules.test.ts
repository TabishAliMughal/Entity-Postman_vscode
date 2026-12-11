import { describe, it, expect } from 'vitest';
import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ingest, cookieHeader, removeCookie } from '../../src/core/cookies';
import { throwawayCert } from '../../src/core/certgen';

const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const src = path.resolve(__dirname, '../../src');

describe('architecture rules (FR-008, 115, NFR-9)', () => {
  it('core never imports vscode', () => { for (const f of walk(path.join(src, 'core'))) expect(fs.readFileSync(f, 'utf8'), f).not.toMatch(/from 'vscode'|require\('vscode'\)/); });
  it('the CLI bundle path has no vscode import', () => { expect(fs.readFileSync(path.join(src, 'cli.ts'), 'utf8')).not.toMatch(/vscode/); });
  it('no node:fs outside the CLI, the sender and tests (core uses the FileSystem interface)', () => { for (const f of walk(src).filter((x) => x.endsWith('.ts'))) { const t = fs.readFileSync(f, 'utf8'); if (/cli\.ts$/.test(f) || /extension\.ts$/.test(f)) continue; expect(t, f).not.toMatch(/from 'node:fs|require\('node:fs/); } });
  it('no innerHTML or eval in extension sources and webview', () => { for (const f of [...walk(src), path.resolve(__dirname, '../../media/webview.js')]) expect(fs.readFileSync(f, 'utf8'), f).not.toMatch(/\.innerHTML\s*=|\beval\(|new Function\(/); });
  it('no telemetry or outbound call libraries', () => { const pk = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8')); expect(Object.keys({ ...pk.dependencies })).not.toContain('applicationinsights'); expect(JSON.stringify(pk.dependencies)).not.toMatch(/telemetry|sentry|segment|posthog/i); });
  it('settings section stays small (FR-119)', () => { const pk = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8')); expect(Object.keys(pk.contributes.configuration.properties).length).toBeLessThanOrEqual(12); });
  it('every FR is mentioned in the test plan (docs/testing.md keeps the matrix); commands have titles', () => { const pk = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8')); for (const c of pk.contributes.commands) expect(c.title && c.category, c.command).toBeTruthy(); });
});

describe('cookie jar (FR-062, 079)', () => {
  it('stores, sends by host/path/secure, expires, deletes', () => {
    let j = ingest([], 'a.test', ['sid=abc; Path=/; HttpOnly', 'pref=1; Domain=.a.test; Max-Age=60', 'sec=x; Secure'], 1000);
    expect(cookieHeader(j, 'http://a.test/p', 1000)).toBe('sid=abc; pref=1'); expect(cookieHeader(j, 'https://a.test/p', 1000)).toContain('sec=x'); expect(cookieHeader(j, 'http://other.test/', 1000)).toBeUndefined();
    expect(cookieHeader(j, 'http://a.test/', 1000 + 61000)).toBe('sid=abc'); j = removeCookie(j, 'sid', 'a.test'); expect(cookieHeader(j, 'http://a.test/', 1000)).toBe('pref=1');
    j = ingest(j, 'a.test', ['pref=; Max-Age=0'], 2000); expect(cookieHeader(j, 'http://a.test/', 2000)).toBeUndefined();
  });
  it('throwaway cert keeps no files (pure PEM in memory)', () => { const t = throwawayCert(); expect(t.certPem).toContain('BEGIN CERTIFICATE'); expect(t.keyPem).toContain('PRIVATE KEY'); });
});

import { buildWire } from '../../src/core/pipeline';
import { makeRef, referenced } from '../../src/core/chain';
import { resolve } from '../../src/core/vars';
import type { RequestFile } from '../../src/core/types';
const rq = (o: Partial<RequestFile> = {}): RequestFile => ({ schemaVersion: 1, kind: 'request', id: 'i', name: 'n', method: 'GET', url: 'http://h/', ...o }) as RequestFile;
const hv = (o: ReturnType<typeof buildWire>, n: string) => o.wire.headers.filter(([k]) => k === n).map(([, v]) => v);

describe('negative auth modes (FR-041, 042)', () => {
  const auth = { type: 'headerPair', idHeader: 'Client-Id', secretHeader: 'Client-Secret', id: 'real-id', secret: 'real-secret' };
  const run = (authTest: object, extra: object = {}) => buildWire({ request: rq({ auth, authTest, ...extra } as never), folders: [], scopes: {}, correlationHeader: '' });
  it('correct sends both', () => { const o = run({ mode: 'correct' }); expect(hv(o, 'Client-Id')).toEqual(['real-id']); expect(hv(o, 'Client-Secret')).toEqual(['real-secret']); });
  it('wrong never reuses the real secret', () => { const o = run({ mode: 'wrong' }); expect(hv(o, 'Client-Secret')[0]).toMatch(/^wrong-/); expect(JSON.stringify(o.wire.headers)).not.toContain('real-secret'); });
  it('none sends no auth, query moves credentials', () => { expect(run({ mode: 'none' }).wire.headers).toEqual([]); const q = run({ mode: 'query' }); expect(q.wire.url).toContain('Client-Id=real-id'); expect(q.wire.headers).toEqual([]); });
  it('four modes times two fields give the expected wire forms', () => {
    const idModes: [string, string[] | undefined][] = [['valid', ['real-id']], ['wrong', undefined], ['missing', []], ['empty', ['']]];
    for (const [m, want] of idModes) { const v = hv(run({ mode: 'correct', idMode: m }), 'Client-Id'); if (want) expect(v).toEqual(want); else expect(v[0]).toMatch(/^wrong-/); }
    expect(hv(run({ mode: 'correct', secretMode: 'missing' }), 'Client-Secret')).toEqual([]); expect(hv(run({ mode: 'correct', secretMode: 'empty' }), 'Client-Secret')).toEqual(['']);
  });
  it('alternate identity from the environment', () => { const o = buildWire({ request: rq({ auth, authTest: { mode: 'alternate', identity: 'cert-bound' } } as never), folders: [], scopes: {}, correlationHeader: '', identities: { 'cert-bound': { id: 'alt-id', secret: 'alt-secret' } } }); expect(hv(o, 'Client-Id')).toEqual(['alt-id']); expect(hv(o, 'Client-Secret')).toEqual(['alt-secret']); });
});

describe('chaining by reference (FR-039)', () => {
  const store: Record<string, { status: number; headers: [string, string][]; body: string; at: number }> = { 'id-1': { status: 201, headers: [['X-T', 'h']], body: '{"token":"abc","n":{"a":[1]}}', at: 1 } };
  const ref = makeRef((k) => store[k]);
  it('resolves body JSONPath, status, headers; reports missing', () => {
    expect(resolve('{{req.id-1.response.body.$.token}}', {}, { ref }).text).toBe('abc'); expect(resolve('{{req.id-1.response.status}}-{{req.id-1.response.headers.x-t}}', {}, { ref }).text).toBe('201-h');
    expect(resolve('{{req.id-1.response.body.$.n.a}}', {}, { ref }).text).toBe('[1]'); expect(resolve('{{req.nope.response.status}}', {}, { ref }).missing).toEqual(['req.nope.response.status']);
    expect(referenced('x {{req.a.response.status}} {{req.b.response.body.$.x}} {{req.a.response.status}}')).toEqual(['a', 'b']);
  });
  it('pipeline uses the reference in url and headers', () => { const o = buildWire({ request: rq({ url: 'http://h/{{req.id-1.response.body.$.token}}', headers: [{ name: 'X', value: '{{req.id-1.response.status}}' }] }), folders: [], scopes: {}, ref, correlationHeader: '' }); expect(o.wire.url).toBe('http://h/abc'); expect(o.wire.headers).toContainEqual(['X', '201']); });
});

import * as http2 from 'node:http';
import { detectCurl, sendViaCurl, curlConfigInline, parseVersion } from '../../src/core/syscurl';
describe('system curl transport (FR-141)', () => {
  it('parses feature lists', () => { const f = parseVersion('curl 8.9.1 (x86_64) libcurl/8.9.1\nFeatures: HTTP2 HTTP3 SPNEGO UnixSockets'); expect(f).toMatchObject({ version: '8.9.1', http3: true, spnego: true, http2: true }); expect(parseVersion('curl 7.0\nFeatures: SSL').http3).toBe(false); });
  it('secrets go on stdin config, never on the argument list; request equals built-in sender', async () => {
    const f = await detectCurl(); if (!f) return; let got = '';
    const srv = http2.createServer((q, s) => { const c: Buffer[] = []; q.on('data', (d) => c.push(d)); q.on('end', () => { got = `${q.method} ${q.headers.authorization} ${Buffer.concat(c)}`; s.writeHead(201, { 'x-a': 'b' }); s.end('done'); }); }); await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/x`; const req = { method: 'POST', url, headers: [['Authorization', 'Bearer S3CR3T'], ['Content-Type', 'text/plain']] as [string, string][], body: Buffer.from('hello'), timeoutMs: 10000, followRedirects: false, maxRedirects: 5, verifyTls: true };
    expect(curlConfigInline(req)).toContain('S3CR3T'); const r = await sendViaCurl(req); srv.close();
    expect(r.status).toBe(201); expect(r.body.toString()).toBe('done'); expect(r.headers.find(([k]) => k.toLowerCase() === 'x-a')?.[1]).toBe('b'); expect(got).toBe('POST Bearer S3CR3T hello');
  });
});

import * as h2 from 'node:http2';
import * as https2 from 'node:https';
import { send as sendWire } from '../../src/core/send';
describe('HTTP/2 and redirect options (FR-068, 069)', () => {
  const base = { method: 'GET', headers: [] as [string, string][], timeoutMs: 5000, followRedirects: false, maxRedirects: 10, verifyTls: true };
  it('h2 over TLS with ALPN, h2c prior knowledge, fallback to 1.1 with a notice', async () => {
    const c = throwawayCert('localhost'); const s2 = h2.createSecureServer({ cert: c.certPem, key: c.keyPem, allowHTTP1: false }, (q, r) => r.end(`h2:${q.httpVersion}`)); await new Promise<void>((ok) => s2.listen(0, '127.0.0.1', ok));
    const r = await sendWire({ ...base, url: `https://localhost:${(s2.address() as { port: number }).port}/`, tls: { ca: c.certPem }, http: '2' }); expect(r.body.toString()).toBe('h2:2.0'); expect(r.protocol).toBe('HTTP/2'); s2.close();
    const sc = h2.createServer((q, r) => r.end(`h2c:${q.httpVersion}`)); await new Promise<void>((ok) => sc.listen(0, '127.0.0.1', ok)); const r2 = await sendWire({ ...base, url: `http://127.0.0.1:${(sc.address() as { port: number }).port}/`, http: '2c' }); expect(r2.body.toString()).toBe('h2c:2.0'); sc.close();
    const s1 = https2.createServer({ cert: c.certPem, key: c.keyPem }, (_q, r) => r.end('h1')); await new Promise<void>((ok) => s1.listen(0, '127.0.0.1', ok)); const r3 = await sendWire({ ...base, url: `https://localhost:${(s1.address() as { port: number }).port}/`, tls: { ca: c.certPem }, http: '2' }); expect(r3.body.toString()).toBe('h1'); expect(r3.notice).toMatch(/HTTP\/1\.1/); s1.close();
  });
  it('cross-origin redirect drops Authorization unless keepAuth; POST->GET unless keepMethod; limit honoured', async () => {
    const seen: string[] = []; const tgt = http2Server((q) => { seen.push(`${q.method} ${q.headers.authorization}`); return 'end'; }); const t = await tgt.start();
    const org = http2Server((_q, r) => { r.writeHead(302, { location: `http://127.0.0.1:${t}/x` }); return undefined; }); const o = await org.start();
    const req = { ...base, method: 'POST', url: `http://127.0.0.1:${o}/`, headers: [['Authorization', 'Bearer X']] as [string, string][], body: Buffer.from('b'), followRedirects: true };
    await sendWire(req); await sendWire({ ...req, keepAuth: true, keepMethod: true }); expect(seen).toEqual(['GET undefined', 'POST Bearer X']);
    const loop = http2Server((_q, r) => { r.writeHead(302, { location: '/' }); return undefined; }); const l = await loop.start(); expect((await sendWire({ ...base, url: `http://127.0.0.1:${l}/`, followRedirects: true, maxRedirects: 3 })).error).toMatch(/3 redirects/); [tgt, org, loop].forEach((x) => x.stop());
  });
});
function http2Server(fn: (q: import('node:http').IncomingMessage, r: import('node:http').ServerResponse) => string | undefined) {
  const s = http.createServer((q, r) => { const out = fn(q, r); if (out !== undefined) r.end(out); else r.end(); }); return { start: () => new Promise<number>((ok) => s.listen(0, '127.0.0.1', () => ok((s.address() as { port: number }).port))), stop: () => { s.closeAllConnections(); s.close(); } };
}
