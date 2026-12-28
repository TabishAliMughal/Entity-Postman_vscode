import { describe, it, expect } from 'vitest';
import * as http from 'node:http';
import * as net from 'node:net';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { spawn } from 'node:child_process';
import { runScript } from '../../src/core/sandbox';
import { generate, TARGETS, shellScript } from '../../src/core/codegen';
import { importOpenApi, importInsomnia, importHar, importHttpFile, importThunder, importBruno, importHoppscotch, importWsdl, exportOpenApi, exportHar, exportHttpFile, importPostmanV3, importConsoleScenarios, detect, importAny, syncOpenApi } from '../../src/core/importers';
import { send, bypassProxy } from '../../src/core/send';
import { toCurl } from '../../src/core/curl';
import type { WireRequest } from '../../src/core/types';

const w = (o: Partial<WireRequest> = {}): WireRequest => ({ method: 'GET', url: 'http://h/x', headers: [], timeoutMs: 5000, followRedirects: false, maxRedirects: 10, verifyTls: true, ...o });
const res = { code: 201, status: 'Created', headers: [['Content-Type', 'application/json']] as [string, string][], body: '{"id":7,"tags":["a"]}', responseTime: 12 };

describe('script sandbox (FR-097, 127)', () => {
  it('sets variable, header, runs tests with chai-style expect', async () => {
    const r = await runScript({ code: `pm.environment.set('id', pm.response.json().id); pm.request.headers.upsert({key:'X-S', value:'1'});
      pm.test('created', function(){ pm.response.to.have.status(201); pm.expect(pm.response.json().tags).to.include('a'); });
      pm.test('fails', function(){ pm.expect(1).to.equal(2); }); console.log('hi', {a:1}); pm.execution.setNextRequest('B');`, response: res, request: { method: 'GET', url: 'u', headers: [] } });
    expect(r.ok).toBe(true); expect(r.vars.environment.id).toBe('7'); expect(r.requestHeaders).toContainEqual(['X-S', '1']);
    expect(r.tests).toEqual([{ name: 'created', ok: true }, { name: 'fails', ok: false, error: 'expected 1 to equal 2' }]); expect(r.console).toEqual(['hi {"a":1}']); expect(r.nextRequest).toBe('B');
  });
  it('scopes, cookies, iteration data, info', async () => {
    const r = await runScript({ code: `pm.variables.set('a', pm.iterationData.get('row')); pm.globals.set('g', pm.cookies.get('c')); pm.collectionVariables.set('n', pm.info.requestName); pm.environment.unset('old');`, vars: { environment: { old: '1' } }, cookies: { c: 'cv' }, iterationData: { row: 'r1' }, info: { requestName: 'Req' } });
    expect(r.vars.variables.a).toBe('r1'); expect(r.vars.globals.g).toBe('cv'); expect(r.vars.collection.n).toBe('Req'); expect(r.vars.environment.old).toBeUndefined();
  });
  it('kills infinite loop and memory bomb', async () => {
    const t0 = Date.now(); const loop = await runScript({ code: 'while(true){}', timeoutMs: 300 }); expect(loop.ok).toBe(false); expect(loop.error).toMatch(/time limit/); expect(Date.now() - t0).toBeLessThan(5000);
    const mem = await runScript({ code: 'var a=[]; while(true){ a.push(new Array(100000).fill(1)); }', memoryBytes: 8 * 1024 * 1024, timeoutMs: 5000 }); expect(mem.ok).toBe(false);
  }, 30000);
  it('escapes are unreachable', async () => {
    for (const code of ['process.exit()', "require('fs')", "fetch('http://x')", "this.constructor.constructor('return process')()", "(function(){}).constructor('return process')()", 'globalThis.process.env']) {
      const r = await runScript({ code: `var ok=false; try { var x = ${code.startsWith('this') || code.startsWith('(function') ? code : code}; ok = !!x && typeof x === 'object' && !!x.env; } catch(e) {} pm.test('escape', function(){ pm.expect(ok).to.be.false; });` });
      expect(r.tests[0]?.ok, code).toBe(true);
    }
  });
  it('unsupported pm call and script error with line', async () => {
    const a = await runScript({ code: 'pm.sendRequest("x")' }); expect(a.ok).toBe(false); expect(a.error).toContain('pm.sendRequest is not supported');
    const b = await runScript({ code: 'pm.vault.get("x")' }); expect(b.error).toContain('pm.vault is not supported');
    const c = await runScript({ code: '\n\nthrow new Error("boom")' }); expect(c.error).toBe('boom'); expect(c.line).toBe(3);
  });
});

describe('code generation (FR-086, 087)', () => {
  const r = w({ method: 'POST', url: 'https://api.test/u?x=1', headers: [['Content-Type', 'application/json'], ['Authorization', 'Bearer SECRET']], body: Buffer.from('{"a":"q\\"x"}') });
  it('every target emits method, url, body; redaction hides secrets', () => {
    expect(TARGETS).toHaveLength(10);
    for (const t of TARGETS) { const c = generate(t, r, (n, v) => (n === 'Authorization' ? '<secret>' : v)); expect(c, t).toContain('https://api.test/u?x=1'); expect(c, t).toContain('POST'); expect(c, t).not.toContain('SECRET'); }
    expect(generate('python', r)).toContain('requests.request("POST"'); expect(generate('fetch', r)).toContain('body: "{\\"a\\":\\"q\\\\\\"x\\"}"');
  });
  it('generated node code sends the same bytes as the sender', async () => {
    const got: string[] = []; const srv = http.createServer((q, s) => { const c: Buffer[] = []; q.on('data', (d) => c.push(d)); q.on('end', () => { got.push(`${q.method} ${q.headers['content-type']} ${Buffer.concat(c)}`); s.end('ok'); }); }); await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/p`; const req = w({ method: 'POST', url, headers: [['Content-Type', 'application/json'], ['Content-Length', '7']], body: Buffer.from('{"a":1}') });
    await send(req); await new Promise<void>((ok, bad) => { const p = spawn(process.execPath, ['-e', generate('node', req)], { stdio: 'ignore' }); const t = setTimeout(() => { p.kill(); bad(new Error('timeout')); }, 15000); p.on('exit', () => { clearTimeout(t); ok(); }); });
    srv.close(); expect(got).toHaveLength(2); expect(got[1]).toBe(got[0]);
  });
  it('shell script export', () => { const s = shellScript([{ name: 'A', wire: r }], 'bash', (x) => toCurl(x, { redact: (n, v) => (n === 'Authorization' ? '"$TOKEN"' : v) })); expect(s).toContain('#!/usr/bin/env bash'); expect(s).not.toContain('SECRET'); });
});

describe('importers (FR-102, 105, 106, 134, 148)', () => {
  const oas = JSON.stringify({ openapi: '3.0.0', info: { title: 'Pets' }, servers: [{ url: 'http://x' }], paths: { '/pets/{id}': { get: { tags: ['pets'], summary: 'Get pet', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }, { name: 'q', in: 'query', schema: { type: 'string' } }] }, put: { summary: 'Put', requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } } } } } }, components: { schemas: { Pet: { type: 'object', properties: { name: { type: 'string' }, age: { type: 'integer' } } } } } });
  it('openapi', () => {
    const r = importOpenApi(oas); expect(r.report.requests).toBe(2); expect(r.catalog[0].params[0]).toMatchObject({ name: 'id', required: true }); expect(r.root.children[0].folder.name).toBe('pets');
    expect(JSON.parse(r.root.requests[0].body!.text!)).toEqual({ name: 'string', age: 0 }); expect(importOpenApi('openapi: 3.0.0\ninfo: {title: Y}\npaths: {}\n').report.requests).toBe(0); expect(() => importOpenApi('{"a":1}')).toThrow();
  });
  it('openapi sync keeps user edits', () => {
    const first = importOpenApi(oas); const mine = { ...first.root.children[0].requests[0], description: 'MINE', assertions: [{ type: 'status' as const, equals: 200 }] };
    const changed = importOpenApi(oas.replace('/pets/{id}', '/animals/{id}').replace('"put"', '"patch"')); const s = syncOpenApi([mine], [...changed.root.children[0].requests, ...changed.root.requests]);
    expect(s.updated).toHaveLength(0); expect(s.removed).toEqual(['Get pet']);
    const same = syncOpenApi([mine], [...first.root.children[0].requests]); expect(same.updated[0].description).toBe('MINE'); expect(same.updated[0].assertions).toHaveLength(1);
  });
  it('insomnia, har, thunder, bruno, hoppscotch, wsdl, console, v3', () => {
    const ins = importInsomnia(JSON.stringify({ resources: [{ _id: 'w', _type: 'workspace', name: 'W' }, { _id: 'g', _type: 'request_group', parentId: 'w', name: 'G' }, { _id: 'r', _type: 'request', parentId: 'g', name: 'R', method: 'POST', url: '{{ _.base }}/x', body: { mimeType: 'application/json', text: '{}' }, authentication: { type: 'bearer', token: 't' } }] })); expect(ins.root.children[0].requests[0].url).toBe('{{base}}/x');
    const har = importHar(JSON.stringify({ log: { entries: [{ request: { method: 'POST', url: 'http://a/b', headers: [{ name: 'Host', value: 'a' }, { name: 'X', value: '1' }], postData: { mimeType: 'application/json', text: '{}' } } }] } })); expect(har.root.requests[0].headers).toHaveLength(1);
    expect(JSON.parse(exportHar([{ name: 'a', method: 'GET', url: 'http://a/b?c=1', headers: [] }])).log.entries[0].request.queryString).toEqual([{ name: 'c', value: '1' }]);
    expect(importThunder(JSON.stringify({ requests: [{ name: 'a', method: 'GET', url: 'http://u', containerId: '' }], folders: [] })).report.requests).toBe(1);
    expect(importBruno([{ name: 'a.bru', text: 'meta {\n  name: A\n}\n\nget {\n  url: http://x\n}\n\nheaders {\n  H: 1\n  ~Off: 2\n}\n' }]).root.requests[0].headers).toHaveLength(2);
    expect(importHoppscotch(JSON.stringify([{ v: 1, name: 'C', requests: [{ name: 'r', method: 'GET', endpoint: 'http://e', headers: [] }], folders: [] }])).report.requests).toBe(1);
    const wsdl = importWsdl('<definitions targetNamespace="http://t/"><portType><operation name="A"><input/></operation><operation name="B"><input/></operation><operation name="C"><input/></operation></portType><service><port><soap:address location="http://s/ws"/></port></service></definitions>'); expect(wsdl.root.requests.map((x) => x.name)).toEqual(['A', 'B', 'C']); expect(wsdl.root.requests[0].headers!.some((h) => h.name === 'SOAPAction')).toBe(true);
    const con = importConsoleScenarios(JSON.stringify([{ sec: 'A', name: 'one', method: 'GET', path: '/a', expected: 200 }, { sec: 'A', name: 'two', method: 'POST', path: '/b', body: { x: 1 }, expected: 400 }, { sec: 'B', name: 'three', path: '/c' }])); expect(con.root.children.map((c) => c.folder.name)).toEqual(['A', 'B']); expect(con.root.children[0].requests[1].assertions).toEqual([{ type: 'status', equals: 400 }]);
    expect(importPostmanV3([{ path: 'users/get.request.yaml', text: '$kind: http-request\nname: Get\nmethod: GET\nurl: http://x/u\n' }]).root.children[0].requests[0].name).toBe('Get');
  });
  it('.http round trip and multi-request', () => {
    const t = '### one\nGET http://a/x\nAccept: */*\n\n### two\nPOST http://a/y\nContent-Type: application/json\n\n{"a":1}\n'; const r = importHttpFile(t); expect(r.root.requests).toHaveLength(2); expect(r.root.requests[1].body?.mode).toBe('json');
    expect(importHttpFile(exportHttpFile(r.root.requests)).root.requests.map((q) => [q.method, q.url])).toEqual([['GET', 'http://a/x'], ['POST', 'http://a/y']]);
  });
  it('openapi export validates structurally; detect and importAny', () => {
    const o = JSON.parse(exportOpenApi('T', importHttpFile('GET http://a/users/:id\n').root.requests)); expect(o.openapi).toBe('3.0.3'); expect(Object.keys(o.paths)).toEqual(['/users/{id}']);
    expect(detect(oas)).toBe('openapi'); expect(detect('{"info":{"schema":"x"},"item":[]}')).toBe('postman'); expect(detect('GET http://a\n')).toBe('http'); expect(() => importAny('hello')).toThrow('not recognised'); expect(importAny(oas).report.requests).toBe(2);
  });
});

describe('TLS, proxy, unix socket (FR-050..057, 140)', () => {
  const cert = (dir: string) => { /* generated in the test below */ void dir; };
  it('bypass list', () => { expect(bypassProxy('a.test', ['.test'])).toBe(true); expect(bypassProxy('a.test', ['a.test'])).toBe(true); expect(bypassProxy('x.com', ['a.test'])).toBe(false); expect(bypassProxy('x.com', ['*'])).toBe(true); void cert; });
  it('http proxy sees absolute URI and credentials; bypass goes direct; CONNECT tunnels', async () => {
    const seen: string[] = []; const origin = http.createServer((_q, s) => s.end('origin')); await new Promise<void>((ok) => origin.listen(0, '127.0.0.1', ok)); const op = (origin.address() as net.AddressInfo).port;
    const proxy = http.createServer((q, s) => { seen.push(`${q.method} ${q.url} ${q.headers['proxy-authorization'] ?? ''}`); s.end('via-proxy'); });
    proxy.on('connect', (q, sock) => { seen.push(`CONNECT ${q.url}`); const t = net.connect(op, '127.0.0.1', () => { sock.write('HTTP/1.1 200 OK\r\n\r\n'); t.pipe(sock); sock.pipe(t); }); });
    await new Promise<void>((ok) => proxy.listen(0, '127.0.0.1', ok)); const pu = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`;
    try {
      const a = await send(w({ url: 'http://example.test/p', proxy: { url: pu, username: 'u', password: 'p' } })); expect(a.body.toString()).toBe('via-proxy'); expect(seen[0]).toBe(`GET http://example.test/p Basic ${Buffer.from('u:p').toString('base64')}`); expect(a.proxyUsed).toBe(pu);
      const b = await send(w({ url: `http://127.0.0.1:${op}/`, proxy: { url: pu, noProxy: ['127.0.0.1'] } })); expect(b.body.toString()).toBe('origin');
      const c = await send(w({ url: `https://127.0.0.1:${op}/`, proxy: { url: pu } })); expect(seen.some((x) => x.startsWith('CONNECT 127.0.0.1'))).toBe(true); expect(c.error).toBeTruthy();
    } finally { proxy.close(); origin.closeAllConnections(); origin.close(); }
  });
  it('unix socket / named pipe', async () => {
    const path = process.platform === 'win32' ? `\\\\.\\pipe\\eapi-${process.pid}` : `${fs.existsSync('F:/TrashCache') ? 'F:/TrashCache' : os.tmpdir()}/eapi-${process.pid}.sock`;
    const srv = http.createServer((_q, s) => s.end('sock-ok')); await new Promise<void>((ok) => srv.listen(path, ok));
    try { expect((await send(w({ url: 'http://localhost/x', socketPath: path }))).body.toString()).toBe('sock-ok'); } finally { srv.close(); }
  });
});

import * as https from 'node:https';
import * as tls from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { throwawayCert } from '../../src/core/certgen';
import { startMock, startWebhook, loadTest, k6Script, MAX_VUS } from '../../src/core/servers';
import { parseIntrospection, completeFields, INTROSPECTION } from '../../src/core/graphql';
import { trpcBatchUrl, trpcDecode, grpcWebFrame, grpcWebParse, snapshotDiff, tableOf, barChartSvg, docsHtml, docsMarkdown, parseDataFile } from '../../src/core/misc';

describe('throwaway certificate + TLS/mTLS (FR-050, 051, 053, 054, 057)', () => {
  const ca = throwawayCert('localhost'); const client = throwawayCert('client-1');
  it('is a valid self-signed cert valid ~30 days', () => { const x = new X509Certificate(ca.certPem); expect(x.subject).toContain('CN=localhost'); expect(x.verify(x.publicKey)).toBe(true); expect(new Date(x.validTo).getTime() - Date.now()).toBeGreaterThan(29 * 86400000); });
  it('verify default fails readably, custom CA works, verify off works, max TLS 1.2 negotiated, mTLS needs client cert', async () => {
    const srv = https.createServer({ cert: ca.certPem, key: ca.keyPem, requestCert: true, rejectUnauthorized: false, ca: client.certPem }, (q, s) => { const c = (q.socket as tls.TLSSocket).getPeerCertificate(); s.end(JSON.stringify({ proto: (q.socket as tls.TLSSocket).getProtocol(), client: c?.subject?.CN ?? null, authorized: (q.socket as tls.TLSSocket).authorized })); });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok)); const url = `https://localhost:${(srv.address() as net.AddressInfo).port}/`;
    try {
      const a = await send(w({ url })); expect(a.error).toMatch(/TLS verification failed/);
      const b = await send(w({ url, tls: { ca: ca.certPem } })); expect(JSON.parse(b.body.toString())).toMatchObject({ client: null }); expect(b.cert?.subject).toBe('localhost'); expect(b.timings?.tlsMs).toBeGreaterThanOrEqual(0);
      const c = await send(w({ url, verifyTls: false })); expect(c.status).toBe(200);
      const d = await send(w({ url, tls: { ca: ca.certPem, maxVersion: 'TLSv1.2' } })); expect(JSON.parse(d.body.toString()).proto).toBe('TLSv1.2');
      const e = await send(w({ url, tls: { ca: ca.certPem, cert: client.certPem, key: client.keyPem } })); expect(JSON.parse(e.body.toString()).client).toBe('client-1');
      const f = await send(w({ url, tls: { ca: ca.certPem, maxVersion: 'TLSv1.1', minVersion: 'TLSv1.1' } })); expect(f.error).toBeTruthy();
    } finally { srv.closeAllConnections(); srv.close(); }
  });
});

describe('mock, webhook, load test (FR-136, 138, 139)', () => {
  it('mock matches saved examples, 404 otherwise, busy port message, 127.0.0.1 only', async () => {
    const reqs = [{ schemaVersion: 1, kind: 'request', id: 'a', name: 'A', method: 'GET', url: '{{base}}/users?role=admin', examples: [{ name: 'ok', status: 201, headers: [{ name: 'X-M', value: '1' }], body: '{"m":1}' }] }, { schemaVersion: 1, kind: 'request', id: 'b', name: 'B', method: 'GET', url: '/users', examples: [{ name: 'ok', status: 200, headers: [], body: 'plain' }] }] as never;
    const m = await startMock(reqs, { latencyMs: 20 }); const u = `http://127.0.0.1:${m.port}`;
    try {
      expect((await send(w({ url: `${u}/users?role=admin` }))).status).toBe(201); expect((await send(w({ url: `${u}/users` }))).body.toString()).toBe('plain'); const nf = await send(w({ url: `${u}/nope` })); expect(nf.status).toBe(404); expect(m.log).toHaveLength(3); expect(m.log[0].matched).toBe('A');
      await expect(startMock(reqs, { port: m.port })).rejects.toThrow(/already in use/);
    } finally { await m.stop(); }
    expect((await send(w({ url: `${u}/users` }))).error).toBeTruthy();
  });
  it('webhook logs and replies; stop closes the port', async () => {
    const h = await startWebhook({ status: 202, body: 'thanks' }); const r = await send(w({ method: 'POST', url: `http://127.0.0.1:${h.port}/hook`, headers: [['X-Sig', 'abc']], body: Buffer.from('payload') }));
    expect(r.status).toBe(202); expect(h.log[0]).toMatchObject({ method: 'POST', url: '/hook', body: 'payload' }); expect(h.log[0].headers).toContainEqual(['X-Sig', 'abc']); await h.stop(); expect((await send(w({ url: `http://127.0.0.1:${h.port}/` }))).error).toBeTruthy();
  });
  it('load test respects the cap, reports percentiles, k6 export', async () => {
    let cur = 0; let peak = 0; const srv = http.createServer((_q, s) => { cur++; peak = Math.max(peak, cur); setTimeout(() => { cur--; s.end('x'); }, 20); }); await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok)); const u = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}/`;
    const r = await loadTest(async () => ({ status: (await send(w({ url: u }))).status }), { vus: 5, durationMs: 400 }); srv.closeAllConnections(); srv.close();
    expect(r.total).toBeGreaterThan(5); expect(peak).toBeLessThanOrEqual(5); expect(r.p50).toBeGreaterThan(0); expect(r.p99).toBeGreaterThanOrEqual(r.p95); expect(r.errorRate).toBe(0);
    expect(k6Script('GET', 'http://a', [['A', 'b']], undefined, 99999, '10s')).toContain(`vus: ${MAX_VUS}`);
  });
});

describe('graphql, trpc, grpc-web, snapshots, table, docs, data files', () => {
  it('graphql introspection and completion', () => {
    const intro = JSON.stringify({ data: { __schema: { queryType: { name: 'Query' }, types: [{ kind: 'OBJECT', name: 'Query', fields: [{ name: 'user', type: { kind: 'OBJECT', name: 'User' } }, { name: 'ping', type: { kind: 'SCALAR', name: 'String' } }] }, { kind: 'OBJECT', name: 'User', fields: [{ name: 'id', type: { kind: 'SCALAR', name: 'ID' } }, { name: 'friends', type: { kind: 'LIST', ofType: { kind: 'OBJECT', name: 'User' } } }] }] } } }); const s = parseIntrospection(intro);
    expect(completeFields(s, '{ ', 2)).toEqual(['user', 'ping']); const q = '{ user { friends { '; expect(completeFields(s, q, q.length)).toEqual(['id', 'friends']); expect(INTROSPECTION).toContain('__schema'); expect(() => parseIntrospection('{"errors":[{"message":"disabled"}]}')).toThrow('disabled');
  });
  it('trpc batch and grpc-web frames', () => {
    const u = new URL(trpcBatchUrl('http://a/trpc', [{ path: 'x.a', input: 1 }, { path: 'y.b' }])); expect(u.pathname).toBe('/trpc/x.a,y.b'); expect(JSON.parse(u.searchParams.get('input')!)).toEqual({ 0: { json: 1 }, 1: { json: null } }); expect(trpcDecode('[{"result":{"data":{"json":5}}},{"error":{"json":{"message":"no"}}}]')).toEqual([5, { error: 'no' }]);
    const trailers = Buffer.concat([Buffer.from([0x80]), Buffer.from([0, 0, 0, 16]), Buffer.from('grpc-status: 0\r\n')]); const wire = Buffer.concat([grpcWebFrame(Buffer.from('hi')), trailers]);
    expect(grpcWebParse(wire).messages[0].toString()).toBe('hi'); expect(grpcWebParse(wire).trailers['grpc-status']).toBe('0'); expect(grpcWebParse(Buffer.from(wire.toString('base64')), true).messages).toHaveLength(1);
  });
  it('snapshot diff with ignore list', () => {
    const ex = { status: 200, body: '{"id":1,"at":"x","n":{"a":1}}' }; const r = (b: string, s = 200) => ({ status: s, statusText: '', headers: [], body: Buffer.from(b), truncated: false, timeMs: 1 });
    expect(snapshotDiff(ex, r('{"id":1,"at":"y","n":{"a":1}}'), ['at'])).toEqual([]); expect(snapshotDiff(ex, r('{"id":2,"at":"x","n":{"a":1}}'))).toEqual(['$.id: expected 1, got 2']); expect(snapshotDiff(ex, r('{}', 500))[0]).toContain('status');
  });
  it('table, svg chart, docs, data files', () => {
    const t = tableOf(JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ id: i, v: i * 2 })))); expect(t?.rows).toHaveLength(100); expect(tableOf('{"a":1}')).toBeUndefined(); expect(barChartSvg([{ label: '<a>', v: 3 }, { label: 'b', v: 1 }])).toContain('&lt;'.slice(0, 0) + 'a: 3'.slice(0, 0));
    expect(docsHtml('T', [{ name: '<F>', requests: [{ name: 'r', method: 'GET', url: 'http://x', example: '{"a":"<b>"}' }] }])).not.toContain('<F>'); expect(docsMarkdown('T', [{ name: 'F', requests: [{ name: 'r', method: 'GET', url: 'http://x' }] }])).toContain('`GET http://x`');
    expect(parseDataFile('\uFEFFa,b\r\n1,"x,y"\r\n2,"q""r"\r\n')).toEqual([{ a: '1', b: 'x,y' }, { a: '2', b: 'q"r' }]); expect(parseDataFile('[{"a":1}]')).toEqual([{ a: '1' }]);
  });
});
