import { describe, it, expect } from 'vitest';
import * as http from 'node:http';
import { resolve } from '../../src/core/vars';
import { jsonPath } from '../../src/core/jsonpath';
import { toCurl } from '../../src/core/curl';
import { parseCurl, tokenize } from '../../src/core/curlParse';
import { runAssertions } from '../../src/core/assert';
import { buildWire, joinBase } from '../../src/core/pipeline';
import { send } from '../../src/core/send';
import { importPostmanCollection, importPostmanEnv, exportPostman } from '../../src/core/postman';
import { ProjectStore, type FileSystem, flattenRequests } from '../../src/core/store';
import { effective, sanitize, stepSize, clampSize } from '../../src/core/layout';
import { evaluate, extractVars, summarize, junit } from '../../src/core/runner';
import { slug, uniqueSlug } from '../../src/core/util';
import type { RequestFile, WireRequest, WireResponse } from '../../src/core/types';

const req = (o: Partial<RequestFile> = {}): RequestFile => ({ schemaVersion: 1, kind: 'request', id: 'i', name: 'n', method: 'GET', url: '/x', ...o }) as RequestFile;
const wire = (o: Partial<WireRequest> = {}): WireRequest => ({ method: 'GET', url: 'http://h/x', headers: [], timeoutMs: 60000, followRedirects: false, maxRedirects: 10, verifyTls: true, ...o });
const res = (o: Partial<WireResponse> = {}): WireResponse => ({ status: 200, statusText: 'OK', headers: [], body: Buffer.from('{}'), truncated: false, timeMs: 5, ...o });

describe('variables (FR-031, 036, 038, 149)', () => {
  it('narrowest scope wins', () => {
    const s = { runtime: { a: 'r' }, environment: { a: 'e', b: 'e' }, folder: { a: 'f', b: 'f', c: 'f' }, project: { a: 'p', b: 'p', c: 'p', d: 'p' } };
    expect(resolve('{{a}}{{b}}{{c}}{{d}}', s).text).toBe('refp');
  });
  it('nested and cycle', () => {
    expect(resolve('{{a{{b}}}}', { environment: { b: '1', a1: 'ok' } }).text).toBe('ok');
    const r = resolve('{{a}}', { environment: { a: '{{b}}', b: '{{a}}' } });
    expect(r.cycle).toEqual(['a', 'b', 'a']);
  });
  it('reports missing, dynamic once per send, functions', () => {
    const cache = new Map<string, string>();
    const r = resolve('{{x}} {{$guid}} {{$guid}}', {}, { cache }); expect(r.missing).toEqual(['x']); const [, g1, g2] = r.text.split(' '); expect(g1).toBe(g2);
    expect(resolve('{{$base64 hello}}', {}).text).toBe('aGVsbG8=');
    expect(resolve('{{$sha256 abc}}', {}).text).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(resolve('{{$hmacSha256 key The quick brown fox jumps over the lazy dog}}', {}).text).toBe('f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8');
    expect(resolve('{{$urlEncode a b&c}}', {}).text).toBe('a%20b%26c');
    expect(resolve('{{$env.FOO}}', {}, { env: { FOO: 'bar' } }).text).toBe('bar');
  });
});

describe('jsonpath', () => {
  const d = { data: [{ id: 1 }, { id: 2 }], a: { 'b-c': 3 } };
  it('works', () => { expect(jsonPath(d, '$.data[0].id')).toEqual([1]); expect(jsonPath(d, '$.data[*].id')).toEqual([1, 2]); expect(jsonPath(d, "$.a['b-c']")).toEqual([3]); expect(jsonPath(d, '$.nope')).toEqual([]); });
  it('rejects code', () => { expect(() => jsonPath(d, '$.data[?(@.id>1)]')).toThrow(); expect(() => jsonPath(d, '$.x.constructor()')).toThrow(); });
});

describe('curl generation (FR-080..084)', () => {
  it('bash basics', () => {
    const c = toCurl(wire({ method: 'POST', headers: [['Content-Type', 'application/json'], ['X-Empty', '']], body: Buffer.from(`{"a":"it's"}`) }));
    expect(c).toContain(`-X POST`); expect(c).toContain(`-H 'X-Empty;'`); expect(c).toContain(`--data-raw '{"a":"it'\\''s"}'`); expect(c).toContain('--compressed');
  });
  it('flags follow redirects, tls, globoff, duplicate headers', () => {
    const c = toCurl(wire({ url: 'http://h/a[0]', followRedirects: true, verifyTls: false, headers: [['A', '1'], ['A', '2']] }));
    expect(c).toContain('--globoff'); expect(c).toContain('-L --max-redirs 10'); expect(c).toContain('-k'); expect(c.match(/-H 'A: /g)).toHaveLength(2);
  });
  it('powershell and cmd', () => {
    expect(toCurl(wire(), { shell: 'powershell5' })).toContain('curl.exe');
    expect(toCurl(wire({ headers: [['A', "it's"]] }), { shell: 'powershell' })).toContain(`'A: it''s'`);
    expect(toCurl(wire({ method: 'POST', body: Buffer.from('{"a":1}') }), { shell: 'cmd' })).toContain('--data-binary "@body.bin"');
  });
  it('redaction', () => { expect(toCurl(wire({ headers: [['Authorization', 'Bearer SECRETVALUE']] }), { redact: (n, v) => (n === 'Authorization' ? '<secret:Authorization>' : v) })).not.toContain('SECRETVALUE'); });
  it('round trips through the parser', () => {
    const w = wire({ method: 'POST', url: 'http://h/p?q=1', headers: [['X-A', "a'b \"c\""]], body: Buffer.from(`{"k":"v 'x'"}`) });
    const p = parseCurl(toCurl(w)); expect(p.method).toBe('POST'); expect(p.url).toBe(w.url); expect(p.headers[0].value).toBe(`a'b "c"`); expect(p.body).toBe(`{"k":"v 'x'"}`);
  });
});

describe('curl import (FR-101)', () => {
  it('browser style', () => {
    const p = parseCurl(`curl 'https://a.test/x' -H 'accept: */*' -H 'x: 1' --data-raw '{"a":1}' --compressed -k -L -u u:p --weird`);
    expect(p.method).toBe('POST'); expect(p.headers).toHaveLength(2); expect(p.insecure && p.follow).toBe(true); expect(p.user).toBe('u:p'); expect(p.unknown).toEqual(['--weird']);
  });
  it('line continuations and $quote', () => { expect(tokenize("curl \\\n 'a b' $'c\\nd'")).toEqual(['curl', 'a b', 'c\nd']); });
});

describe('assertions (FR-090, 126)', () => {
  it('reasons', () => {
    const r = runAssertions([{ type: 'status', equals: 400 }, { type: 'jsonPath', path: '$.id', equals: 2 }, { type: 'bodyRegex', pattern: '(' }, { type: 'timeUnder', ms: 1 }], res({ body: Buffer.from('{"id":1}') }));
    expect(r[0].reason).toBe('expected 400, got 200'); expect(r[1].reason).toContain('expected 2, got 1'); expect(r[2].configError).toBe(true); expect(r[3].ok).toBe(false);
  });
  it('status in list incl 0 and header', () => {
    expect(runAssertions([{ type: 'status', in: [0, 500] }], res({ status: 0 }))[0].ok).toBe(true);
    expect(runAssertions([{ type: 'header', name: 'content-type', matches: '^application/json' }], res({ headers: [['Content-Type', 'application/json; charset=utf-8']] }))[0].ok).toBe(true);
  });
  it('correlation echo', () => {
    const h = (v?: string) => res({ headers: v ? [['X-Request-Id', v]] : [] });
    const a = (e: 'same' | 'replaced' | 'none', r: WireResponse) => runAssertions([{ type: 'correlationEcho', expect: e }], r, { correlationSent: 'abc', correlationHeader: 'X-Request-Id' })[0].ok;
    expect(a('same', h('abc'))).toBe(true); expect(a('replaced', h('zzz'))).toBe(true); expect(a('none', h())).toBe(true);
  });
});

describe('pipeline (FR-014, 021, 025, 027, 040, 061)', () => {
  const base = { folders: [], scopes: { environment: { base_url: 'http://h/app', t: 'TOK' } }, correlationHeader: 'X-Request-Id' };
  it('base url joins without duplication', () => { expect(joinBase('http://h/app/', '/api/x')).toBe('http://h/app/api/x'); expect(joinBase('http://h', 'http://o/y')).toBe('http://o/y'); });
  it('params, disabled params, generated headers', () => {
    const o = buildWire({ ...base, baseUrl: '{{base_url}}', request: req({ url: '/api?a=1', params: [{ name: 'b', value: 'x y', enabled: true }, { name: 'c', value: '1', enabled: false }], body: { mode: 'json', text: '{}' } }) });
    expect(o.wire.url).toBe('http://h/app/api?a=1&b=x%20y'); expect(o.generated.map((g) => g.name)).toEqual(['Content-Type', 'X-Request-Id']); expect(o.wire.followRedirects).toBe(false);
  });
  it('auth inherit from folder, bearer, headerPair, apiKey query', () => {
    const f = { schemaVersion: 1, kind: 'folder' as const, id: 'f', name: 'F', defaults: { auth: { type: 'bearer', token: '{{t}}' }, headers: [{ name: 'X-F', value: '1' }] } };
    const o = buildWire({ ...base, folders: [f], request: req({ url: 'http://h/', auth: { type: 'inherit' } }) });
    expect(o.wire.headers).toContainEqual(['Authorization', 'Bearer TOK']); expect(o.wire.headers).toContainEqual(['X-F', '1']); expect(o.inheritedAuth?.from).toBe('folder F');
    expect(buildWire({ ...base, request: req({ url: 'http://h/', auth: { type: 'headerPair', id: 'i', secret: 's' } }) }).wire.headers).toContainEqual(['Client-Secret', 's']);
    expect(buildWire({ ...base, request: req({ url: 'http://h/', auth: { type: 'apiKey', name: 'k', value: 'v', in: 'query' } }) }).wire.url).toBe('http://h/?k=v');
  });
  it('user header wins over generated, skip rules, path vars', () => {
    const o = buildWire({ ...base, request: req({ url: 'https://h/u/:id', headers: [{ name: 'content-type', value: 'x' }], body: { mode: 'json', text: '1' }, skipIf: [{ when: 'schemeIs', value: 'https', reason: 'needs https' }], pathVariables: [{ name: 'id', value: '7' }] }) });
    expect(o.wire.headers.filter(([k]) => k.toLowerCase() === 'content-type')).toHaveLength(1); expect(o.skip).toBe('needs https'); expect(o.wire.url).toBe('https://h/u/7');
  });
  it('reports missing and cycle', () => { expect(buildWire({ ...base, request: req({ url: '{{nope}}' }) }).missing).toEqual(['nope']); expect(buildWire({ ...base, scopes: { environment: { a: '{{b}}', b: '{{a}}' } }, request: req({ url: '{{a}}' }) }).cycle).toBeTruthy(); });
  it('form and graphql bodies', () => {
    expect(buildWire({ ...base, request: req({ body: { mode: 'form', form: [{ name: 'a', value: 'b c' }] } }) }).wire.body?.toString()).toBe('a=b%20c');
    expect(JSON.parse(buildWire({ ...base, request: req({ body: { mode: 'graphql', query: '{x}', variables: '{"a":1}' } }) }).wire.body!.toString())).toEqual({ query: '{x}', variables: { a: 1 } });
  });
});

describe('sender against a local server (FR-060, 063, 065, 069)', () => {
  it('sends GET with body, raw bytes, empty header, duplicate headers, redirects off, cancel', async () => {
    const seen: { raw: string[]; body: string; method?: string }[] = [];
    const srv = http.createServer((q, r) => {
      const ch: Buffer[] = []; q.on('data', (c) => ch.push(c)); q.on('end', () => {
        seen.push({ raw: q.rawHeaders, body: Buffer.concat(ch).toString(), method: q.method });
        if (q.url === '/redir') { r.writeHead(302, { location: '/ok' }); return r.end(); }
        if (q.url === '/slow') return void setTimeout(() => r.end('late'), 3000);
        if (q.url === '/bin') { r.writeHead(200, { 'content-type': 'application/octet-stream' }); return r.end(Buffer.from([0, 255, 128, 1])); }
        r.writeHead(200, { 'x-request-id': String(q.headers['x-request-id'] ?? '') }); r.end('ok');
      });
    });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok)); const port = (srv.address() as { port: number }).port; const u = `http://127.0.0.1:${port}`;
    try {
      const a = await send(wire({ url: `${u}/a`, headers: [['X-Dup', '1'], ['X-Dup', '2'], ['X-Empty', '']], body: Buffer.from('hello') }));
      expect(a.status).toBe(200); expect(seen[0].body).toBe('hello'); expect(seen[0].raw).toContain('X-Empty'); expect(seen[0].raw.filter((x) => x === 'X-Dup')).toHaveLength(2);
      expect((await send(wire({ url: `${u}/redir` }))).status).toBe(302);
      expect((await send(wire({ url: `${u}/redir`, followRedirects: true }))).status).toBe(200);
      expect([...(await send(wire({ url: `${u}/bin` }))).body]).toEqual([0, 255, 128, 1]);
      const ac = new AbortController(); const t0 = Date.now(); const p = send(wire({ url: `${u}/slow` }), ac.signal); setTimeout(() => ac.abort(), 100);
      const c = await p; expect(c.error).toBe('cancelled'); expect(Date.now() - t0).toBeLessThan(1000);
      const t = await send(wire({ url: `${u}/slow`, timeoutMs: 200 })); expect(t.error).toMatch(/timeout/);
      expect((await send(wire({ url: 'http://127.0.0.1:1/' }))).error).toBeTruthy();
      expect((await send(wire({ url: 'nope' }))).error).toMatch(/invalid URL/);
    } finally { srv.closeAllConnections(); srv.close(); }
  });
  it('truncates over the cap', async () => {
    const srv = http.createServer((_q, r) => r.end(Buffer.alloc(1000, 65))); await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    const r = await send(wire({ url: `http://127.0.0.1:${(srv.address() as { port: number }).port}/` }), undefined, 100); srv.close();
    expect(r.body.length).toBe(100); expect(r.truncated).toBe(true);
  });
});

describe('postman import/export (FR-100, 103, 104)', () => {
  const col = JSON.stringify({ info: { name: 'Col' }, auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{t}}' }] }, item: [
    { name: 'Login', request: { method: 'POST', header: [{ key: 'A', value: '1' }], url: { raw: '{{base}}/login' }, body: { mode: 'raw', raw: '{"a":1}', options: { raw: { language: 'json' } } } }, event: [{ listen: 'test', script: { exec: ['pm.test("ok", function(){ pm.response.to.have.status(200); });'] } }] },
    { name: '../evil', item: [{ name: 'Get', request: { method: 'GET', url: 'http://x/y' } }] }] });
  it('maps tree, auth, bodies, test to assertion, safe names', () => {
    const r = importPostmanCollection(col);
    expect(r.report).toMatchObject({ requests: 2, folders: 1 }); expect(r.root.requests[0].body).toEqual({ mode: 'json', text: '{"a":1}' }); expect(r.root.requests[0].assertions).toEqual([{ type: 'status', equals: 200 }]);
    expect(r.root.folder.defaults?.auth).toEqual({ type: 'bearer', token: '{{t}}' }); expect(r.root.children[0].folder.name).not.toMatch(/[\\/]/); expect(r.root.children[0].folder.name).not.toContain('..');
  });
  it('rejects non collections; env secrets blank', () => {
    expect(() => importPostmanCollection('{}')).toThrow();
    const e = importPostmanEnv(JSON.stringify({ name: 'E', values: [{ key: 'a', value: '1' }, { key: 's', value: 'TOPSECRET', type: 'secret' }] }));
    expect(JSON.stringify(e)).not.toContain('TOPSECRET'); expect(e.variables[1].secret).toBe(true);
  });
  it('export re-imports equal', () => {
    const r = importPostmanCollection(col);
    const out = exportPostman('Col', [{ type: 'request', r: r.root.requests[0] }, { type: 'folder', f: r.root.children[0].folder, kids: [{ type: 'request', r: r.root.children[0].requests[0] }] }]);
    const back = importPostmanCollection(out); expect(back.root.requests[0].url).toBe('{{base}}/login'); expect(back.root.requests[0].body).toEqual(r.root.requests[0].body); expect(back.root.children).toHaveLength(1);
  });
});

function memFs(): FileSystem & { files: Map<string, string> } {
  const files = new Map<string, string>(); const dirs = new Set<string>();
  return { files,
    read: async (p) => files.get(p), write: async (p, d) => void files.set(p, d), mkdirs: async (d) => void dirs.add(d),
    list: async (d) => { const out = new Map<string, boolean>(); for (const k of [...files.keys(), ...dirs]) if (k.startsWith(d + '/')) { const rest = k.slice(d.length + 1).split('/'); out.set(rest[0], rest.length > 1 || dirs.has(k)); } if (!out.size && !dirs.has(d)) throw new Error('ENOENT'); return [...out].map(([name, dir]) => ({ name, dir })); },
    rename: async (a, b) => { for (const [k, v] of [...files]) if (k === a || k.startsWith(a + '/')) { files.delete(k); files.set(b + k.slice(a.length), v); } },
    remove: async (p) => { for (const k of [...files.keys()]) if (k === p || k.startsWith(p + '/')) files.delete(k); } };
}
describe('store (FR-001, 002, 005, 006, 007, 011)', () => {
  it('creates nothing until saved; one file per save; unknown fields survive; broken kept', async () => {
    const fs = memFs(); const s = new ProjectStore(fs, '/w');
    expect(await s.load()).toEqual([]); expect(fs.files.size).toBe(0);
    const r = await s.newRequest(undefined, 'Health Check'); expect(r.path).toBe('/w/.entity/postman/items/health-check.request.json');
    expect(fs.files.get('/w/.entity/postman/.gitignore')).toContain('*.local.json');
    fs.files.set(r.path, JSON.stringify({ ...r.data, futureField: { x: 1 } })); const [it] = await s.load(); if (it.type !== 'request') throw new Error(); await s.saveRequest(it.path, it.data); expect(JSON.parse(fs.files.get(r.path)!).futureField).toEqual({ x: 1 });
    fs.files.set('/w/.entity/postman/items/bad.request.json', '<<<<<<< HEAD\n{}'); const items = await s.load(); expect(items.some((i) => i.type === 'broken')).toBe(true); expect(fs.files.get('/w/.entity/postman/items/bad.request.json')).toBe('<<<<<<< HEAD\n{}');
    fs.files.set('/w/.entity/postman/items/new.request.json', JSON.stringify({ schemaVersion: 9, kind: 'request' })); expect((await s.load()).find((i) => i.path.endsWith('new.request.json'))?.type).toBe('broken');
  });
  it('folders, collisions, rename, duplicate, ordering, flatten', async () => {
    const fs = memFs(); const s = new ProjectStore(fs, '/w');
    const d = await s.newFolder(undefined, 'Users'); const a = await s.newRequest(d, 'List'); const b = await s.newRequest(d, 'List'); expect(b.path.endsWith('list-2.request.json')).toBe(true); expect(b.data.order!).toBeGreaterThan(a.data.order!);
    const items = await s.load(); const folder = items[0]; if (folder.type !== 'folder') throw new Error();
    const dup = await s.duplicate(a.path); expect(dup?.data.id).not.toBe(a.data.id);
    const to = await s.rename(folder, 'People'); expect(to.endsWith('/people')).toBe(true); expect([...fs.files.keys()].some((k) => k.includes('/people/list.request.json'))).toBe(true);
    expect(flattenRequests(await s.load())).toHaveLength(3);
  });
  it('env: local override wins, secret values never written', async () => {
    const fs = memFs(); const s = new ProjectStore(fs, '/w');
    await s.saveEnv({ schemaVersion: 1, kind: 'environment', id: 'e', name: 'local', variables: [{ name: 'a', value: '1' }, { name: 'k', value: 'SECRET', secret: true }] });
    expect(fs.files.get('/w/.entity/postman/environments/local.env.json')).not.toContain('SECRET');
    fs.files.set('/w/.entity/postman/environments/local.env.local.json', JSON.stringify({ variables: [{ name: 'a', value: '2' }] }));
    expect((await s.loadEnvs())[0].env.variables.find((v) => v.name === 'a')?.value).toBe('2');
  });
  it('slugs', () => { expect(slug('CON')).not.toBe('con'); expect(slug('A / B?')).toBe('a-b'); expect(uniqueSlug('a', ['A', 'a-2'])).toBe('a-3'); });
});

describe('layout (FR-125)', () => {
  it('narrow rule', () => {
    expect(effective({ response: 'left', size: 50 }, 600)).toBe('top'); expect(effective({ response: 'right', size: 50 }, 600)).toBe('bottom');
    expect(effective({ response: 'top', size: 50 }, 600)).toBe('top'); expect(effective({ response: 'bottom', size: 50 }, 600)).toBe('bottom'); expect(effective({ response: 'left', size: 50 }, 1000)).toBe('left');
  });
  it('clamp, steps, sanitize', () => {
    expect(clampSize(5)).toBe(20); expect(clampSize(99)).toBe(80); expect(stepSize({ response: 'right', size: 50 }, 1, 16, 1600).size).toBe(51);
    expect(sanitize({ response: 'diagonal', size: 'x' })).toEqual({ response: 'right', size: 50 }); expect(sanitize(undefined)).toEqual({ response: 'right', size: 50 });
  });
});

describe('runner (FR-037, 092, 093, 098)', () => {
  it('evaluate, extract, summarize, junit', () => {
    const r = req({ id: 'a', name: 'A', assertions: [{ type: 'status', equals: 201 }], extract: [{ from: 'jsonPath', path: '$.id', variable: 'uid', scope: 'runtime' }] });
    const rs = res({ body: Buffer.from('{"id":5}') }); const row = evaluate(r, rs);
    expect(row.status).toBe('FAIL'); expect(row.reason).toBe('expected 201, got 200'); expect(extractVars(r.extract, rs)).toEqual([{ variable: 'uid', value: '5', scope: 'runtime' }]);
    expect(evaluate(req({ assertions: [{ type: 'status', in: [0] }] }), res({ status: 0, error: 'refused' })).status).toBe('PASS'); expect(evaluate(req(), res({ status: 0, error: 'refused' })).status).toBe('ERR');
    const s = summarize([row, { id: 'b', name: 'B <&>', status: 'SKIP', reason: 'needs https' }, { id: 'c', name: 'C', status: 'PASS', reason: '' }]);
    expect(s.text).toBe('PASS 1 of 3, 1 skipped, 1 failed'); expect(junit(s)).toContain('B &lt;&amp;&gt;'); expect(junit(s)).toContain('<skipped message="needs https"/>');
  });
});
