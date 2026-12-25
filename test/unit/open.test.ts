import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as http from 'node:http';
import { redactor } from '../../src/core/redact';
import { resolve, parseDotEnv, promptsIn, setFaker, dynamicNames } from '../../src/core/vars';
import { FAKER, generate } from '../../src/core/faker';
import { FAKER_NAMES } from '../../src/core/fakerNames';
import { applyParams, type CatalogRoute } from '../../src/core/catalog';
import { loadPackages, requiredNames, type Reader } from '../../src/core/packages';
import { runScripts, scriptChain } from '../../src/core/sandbox';
import { ProjectStore, type FileSystem } from '../../src/core/store';
import { parseIntrospection, suggestFields } from '../../src/core/graphql';
import { sendViaCurl, detectCurl } from '../../src/core/syscurl';
import { main } from '../../src/cli';
import type { RequestFile, WireRequest } from '../../src/core/types';
import { withFileBody } from '../../src/core/fileBody';
import { send } from '../../src/core/send';

const nodeFs: FileSystem & Reader = {
  async read(p) { try { return await fs.readFile(p, 'utf8'); } catch { return undefined; } },
  async write(p, d) { await fs.writeFile(p, d); },
  async list(d) { return (await fs.readdir(d, { withFileTypes: true })).map((e) => ({ name: e.name, dir: e.isDirectory() })); },
  mkdirs: async (d) => void (await fs.mkdir(d, { recursive: true })), rename: (a, b) => fs.rename(a, b), remove: (p) => fs.rm(p, { recursive: true, force: true }),
};
const scratch = async () => (await fs.mkdtemp(path.join(await fs.stat('F:/TrashCache').then(() => 'F:/TrashCache', () => os.tmpdir()), 'eapi-open-'))).replace(/\\/g, '/');

describe('secret masking (FR-043)', () => {
  const r = redactor([['tok', 'S3cr3t"/value'], ['short', 'ab']]);
  it('masks every encoding, in nested objects, except the skipped key', () => {
    const v = 'S3cr3t"/value';
    const out = JSON.stringify(r.deep({ a: v, b: [encodeURIComponent(v), Buffer.from(v).toString('base64'), JSON.stringify({ v })], request: { keep: v } }, ['request']));
    expect(out.split('<secret:tok>').length - 1).toBe(4); expect(out).toContain('keep'); expect(r.text('ab about')).toBe('ab about');
  });
  it('keeps the other bytes of a binary body', () => {
    const b = Buffer.concat([Buffer.from([0, 255, 128]), Buffer.from('S3cr3t"/value'), Buffer.from([200])]);
    const out = r.bytes(b); expect([...out.subarray(0, 3)]).toEqual([0, 255, 128]); expect(out.at(-1)).toBe(200); expect(out.includes('S3cr3t')).toBe(false);
    const plain = Buffer.from([1, 2, 3]); expect(r.bytes(plain)).toBe(plain);
  });
});

describe('.env, prompts and the full dynamic set (FR-035, 036, 038)', () => {
  it('parses .env', () => {
    expect(parseDotEnv('\uFEFF# c\nA=1\r\nexport B="x\\ny" \nC=\'q # z\'\nD=v # comment\nbad line\nE=')).toEqual({ A: '1', B: 'x\ny', C: 'q # z', D: 'v', E: '' });
  });
  it('finds each prompt once and fills it; unanswered prompts stay visible and are not "missing"', () => {
    const t = '{{$prompt User id}} {{$password  Pin }} {{$prompt User id}}';
    expect(promptsIn(t)).toEqual([{ key: '$prompt User id', label: 'User id', password: false }, { key: '$password Pin', label: 'Pin', password: true }]);
    expect(resolve('{{$prompt User id}}/{{$password Pin}}', {}, { prompts: { '$prompt User id': '7', '$password Pin': '99' } }).text).toBe('7/99');
    expect(resolve('{{$prompt User id}}', {})).toMatchObject({ text: '{{$prompt User id}}', missing: [] });
  });
  it('every Faker name has a generator, loaded only through the hook, one value per send', () => {
    expect(Object.keys(FAKER).sort()).toEqual([...FAKER_NAMES].sort()); expect(dynamicNames()).toEqual(expect.arrayContaining(FAKER_NAMES));
    for (const n of FAKER_NAMES) expect(generate(n), n).toBeTypeOf('string');
    let loads = 0; setFaker((n) => { loads++; return generate(n); }); resolve('{{$guid}}', {}); expect(loads).toBe(0);
    const [a, b] = resolve('{{$randomFullName}}|{{$randomFullName}}', {}).text.split('|'); expect(a).toBe(b); expect(a.length).toBeGreaterThan(2); expect(loads).toBe(1);
  });
});

describe('one-shot send parameters (FR-085)', () => {
  const routes: CatalogRoute[] = [{ method: 'GET', path: '/u/{id}', name: 'Get', params: [{ name: 'id', in: 'path', type: 'integer', required: true }, { name: 'q', in: 'query', type: 'string', required: false }] }];
  const req = { method: 'GET', url: '{{base_url}}/u/5?x=1', params: [{ name: 'q', value: 'old' }] } as RequestFile;
  it('puts typed catalog parameters in place and passes the others on as variables', () => {
    const a = applyParams(req, { id: '42', q: 'new', other: 'v' }, routes);
    expect(a.request.url).toBe('{{base_url}}/u/42?x=1'); expect(a.request.params).toEqual([{ name: 'q', value: 'new', enabled: true }]); expect(a.vars).toEqual({ other: 'v' });
  });
  it('refuses a non-integer for an integer parameter', () => { expect(applyParams(req, { id: 'abc' }, routes).error).toMatch(/integer/); });
  it('CLI send prints the status, refuses bad values and applies folder and project scripts', async () => {
    const root = await scratch(); const seen: string[] = [];
    const srv = http.createServer((q, s) => { seen.push(`${q.url} ${q.headers['x-p']} ${q.headers['x-f']} ${q.headers['x-env']}`); s.end('ok'); });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    try {
      const base = `${root}/.entity/postman`; await fs.mkdir(`${base}/items/f`, { recursive: true }); await fs.mkdir(`${base}/catalogs`, { recursive: true });
      const script = (n: string) => ({ enabled: true, preRequest: `pm.request.headers.add({key:'${n}', value:'1'})` });
      await fs.writeFile(`${root}/.env`, `HOST=127.0.0.1:${(srv.address() as { port: number }).port}\n`);
      await fs.writeFile(`${base}/project.json`, JSON.stringify({ schemaVersion: 1, kind: 'project', scripts: script('X-P') }));
      await fs.writeFile(`${base}/items/f/folder.json`, JSON.stringify({ schemaVersion: 1, kind: 'folder', id: 'f', name: 'F', scripts: script('X-F') }));
      await fs.writeFile(`${base}/items/f/a.request.json`, JSON.stringify({ schemaVersion: 1, kind: 'request', id: 'a', name: 'A', method: 'GET', url: 'http://{{HOST}}/u/1', headers: [{ name: 'X-Env', value: '{{$env.HOST}}' }] }));
      await fs.writeFile(`${base}/catalogs/c.catalog.json`, JSON.stringify({ routes }));
      const lines: string[] = [];
      expect(await main(['send', root, '--request', 'A', '--param', 'id=9'], (s) => lines.push(s))).toBe(0);
      expect(lines.join('\n')).toMatch(/200 OK in \d+ ms/); expect(seen[0]).toMatch(/^\/u\/9 1 1 127\.0\.0\.1:/);
      expect(await main(['send', root, '--request', 'A', '--param', 'id=x'], (s) => lines.push(s))).toBe(2); expect(seen).toHaveLength(1);
      expect(await main(['send', root, '--request', 'nope'], () => undefined)).toBe(2);
    } finally { srv.close(); await fs.rm(root, { recursive: true, force: true }); }
  });
});

describe('scripts at three levels and allow-listed packages (FR-097, FR-145)', () => {
  it('runs project, folder, request in order, sharing variables; disabled ones are skipped', async () => {
    const s = (code: string, enabled = true) => ({ scripts: { enabled, preRequest: code } });
    const codes = scriptChain('preRequest', [s("pm.variables.set('t','p')"), s('throw 1', false), s("pm.variables.set('t', pm.variables.get('t') + 'f')"), s("pm.test('order', function(){ pm.expect(pm.variables.get('t')).to.equal('pf') })")]);
    expect(codes).toHaveLength(3);
    const r = await runScripts(codes, {}); expect(r!.tests).toEqual([{ name: 'order', ok: true }]); expect(await runScripts([], {})).toBeUndefined();
  });
  it('loads a real multi-file package and a local one inside the sandbox', async () => {
    const root = path.resolve(__dirname, '../..').replace(/\\/g, '/');
    const packages = await loadPackages(root, ['yaml'], nodeFs);
    const r = await runScripts(["var y = require('yaml'); pm.test('yaml', function(){ pm.expect(y.parse('a: [1, 2]').a.length).to.equal(2) })"], { packages, timeoutMs: 20000 });
    expect(r!.error).toBeUndefined(); expect(r!.tests).toEqual([expect.objectContaining({ name: 'yaml', ok: true })]); expect(r!.tests[0].error).toBeUndefined();
  }, 60000);
  it('refuses packages that are not listed, not installed, native or ES modules; no host access from inside', async () => {
    const root = await scratch();
    try {
      const put = async (name: string, files: Record<string, string>) => { await fs.mkdir(`${root}/node_modules/${name}`, { recursive: true }); for (const [f, t] of Object.entries(files)) await fs.writeFile(`${root}/node_modules/${name}/${f}`, t); };
      await put('ok', { 'package.json': '{}', 'index.js': "var d = require('./data.json'); exports.v = d.v; exports.host = function(){ return Object.keys(process.env).length + typeof fetch; };", 'data.json': '{"v":3}' });
      await put('nat', { 'package.json': '{}', 'binding.gyp': '{}', 'index.js': '' }); await put('esm', { 'package.json': '{"type":"module"}', 'index.js': 'export default 1' }); await put('fsuser', { 'package.json': '{}', 'index.js': "require('fs')" });
      await expect(loadPackages(root, ['missing'], nodeFs)).rejects.toThrow(/not installed/);
      await expect(loadPackages(root, ['nat'], nodeFs)).rejects.toThrow(/native/); await expect(loadPackages(root, ['esm'], nodeFs)).rejects.toThrow(/ES module/);
      const packages = await loadPackages(root, ['ok', 'fsuser'], nodeFs);
      const a = await runScripts(["var m = require('ok'); console.log(m.v, m.host())"], { packages }); expect(a!.console).toEqual(['3 0undefined']);
      expect((await runScripts(["require('other')"], { packages }))!.error).toMatch(/not allowed/);
      expect((await runScripts(["require('fsuser')"], { packages }))!.error).toMatch(/not available/);
      expect((await runScripts(["require('ok')"], {}))!.error).toMatch(/not allowed/);
      expect(requiredNames("require('a'); x.require(\"b\")")).toEqual(['a', 'b']);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
});

describe('extraction into an environment (FR-037)', () => {
  it('writes the gitignored local file only, and leaves a broken one alone', async () => {
    const root = await scratch();
    try {
      const store = new ProjectStore(nodeFs, root); const file = await store.saveEnv({ schemaVersion: 1, kind: 'environment', id: 'e', name: 'dev', variables: [{ name: 'a', value: 'shared' }] });
      await store.setLocalVar(file, 'dev', 'a', 'mine'); await store.setLocalVar(file, 'dev', 't', '1');
      expect((await store.loadEnvs())[0].env.variables).toEqual([{ name: 'a', value: 'mine' }, { name: 't', value: '1' }]); expect(await fs.readFile(file, 'utf8')).toContain('shared');
      const local = file.replace('.env.json', '.env.local.json'); await fs.writeFile(local, '<<<<<<< x'); await store.setLocalVar(file, 'dev', 'a', 'z'); expect(await fs.readFile(local, 'utf8')).toBe('<<<<<<< x');
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
});

describe('GraphQL field completion (FR-130)', () => {
  const t = (name: string) => ({ kind: 'OBJECT', name });
  const schema = parseIntrospection(JSON.stringify({ data: { __schema: { queryType: { name: 'Query' }, types: [{ kind: 'OBJECT', name: 'Query', fields: [{ name: 'user', type: t('User') }, { name: 'users', type: { kind: 'LIST', ofType: t('User') } }] }, { kind: 'OBJECT', name: 'User', fields: [{ name: 'id', type: t('ID') }, { name: 'name', type: t('String') }] }] } } }));
  it('offers the fields of the current type that match the typed word', () => {
    expect(suggestFields(schema, '{ us', 4)).toEqual({ from: 2, items: ['user', 'users'] });
    expect(suggestFields(schema, 'query { user(id: 1) { n } }', 23)).toEqual({ from: 22, items: ['name'] });
    expect(suggestFields(schema, '{ users {  } }', 10).items).toEqual(['id', 'name']);
  });
});

describe('Markdown descriptions (FR-028)', () => {
  interface N { tag: string; text?: string; kids: N[]; attrs: Record<string, string>; textContent?: string; append(...k: N[]): void; setAttribute(k: string, v: string): void }
  const node = (tag: string, text?: string): N => ({ tag, text, kids: [], attrs: {}, append(...k) { this.kids.push(...k); }, setAttribute(k, v) { this.attrs[k] = v; } });
  const doc = { createElement: (t: string) => node(t), createTextNode: (t: string) => node('#text', t), createDocumentFragment: () => node('#frag') };
  const show = (n: N): string => (n.tag === '#text' ? n.text! : `<${n.tag}${n.attrs.href ? ` href=${n.attrs.href}` : ''}>${n.textContent ?? ''}${n.kids.map(show).join('')}</${n.tag}>`);
  it('renders a subset; markup and script links stay text', async () => {
    const render = (await import('../../media/markdown.js' as string)).default as (d: unknown, s: string) => N;
    expect(show(render(doc, '# T\n\na **b** `c`\n\n- x\n- [y](https://e.test)'))).toBe('<#frag><h2>T</h2><p>a <strong>b</strong> <code>c</code></p><ul><li>x</li><li><a href=https://e.test>y</a></li></ul></#frag>');
    const bad = show(render(doc, '<script>alert(1)</script> [z](javascript:alert)'));
    expect(bad).toContain('<p><script>alert(1)</script> <a>z</a></p>'); expect(bad).not.toContain('href');
  });
});

describe('system curl with Negotiate (spike S10)', () => {
  it('answers a Negotiate challenge when the local curl has SPNEGO', async () => {
    const win = process.platform === 'win32'; const bin = win ? `${process.env.SystemRoot}\\System32\\curl.exe` : 'curl';
    const f = await detectCurl(bin); if (!f?.spnego) return;
    const seen: string[] = []; const srv = http.createServer((q, s) => { seen.push(String(q.headers.authorization ?? '-').split(' ')[0]); s.writeHead(401, { 'www-authenticate': 'Negotiate' }); s.end(); });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    const res = await sendViaCurl({ method: 'GET', url: `http://localhost:${(srv.address() as { port: number }).port}/`, headers: [], timeoutMs: 8000, followRedirects: false, maxRedirects: 1, verifyTls: true }, { bin, negotiate: true });
    srv.close(); expect(res.status).toBe(401); console.log(`curl ${f.version}: http3=${f.http3} spnego=${f.spnego} sent: ${seen.join(', ')}`);
  }, 20000);
});

describe('multipart and binary bodies (FR-023)', () => {
  const wire: WireRequest = { method: 'POST', url: 'http://h/', headers: [], timeoutMs: 5000, followRedirects: false, maxRedirects: 1, verifyTls: true };
  const read = async (p: string) => { if (p !== '/w/a.bin') throw new Error('nope'); return Buffer.from([0, 1, 255]); };
  it('sends file bytes and fields over the wire', async () => {
    let got = Buffer.alloc(0); let type = '';
    const srv = http.createServer((q, s) => { const c: Buffer[] = []; type = q.headers['content-type']!; q.on('data', (d) => c.push(d)); q.on('end', () => { got = Buffer.concat(c); s.end(); }); }); await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    const out = await withFileBody({ ...wire, url: `http://127.0.0.1:${(srv.address() as { port: number }).port}/` }, { mode: 'multipart', form: [{ name: 'n', value: '{{v}}' }, { name: 'f', value: '@a.bin;type=image/png' }, { name: 'off', value: 'x', enabled: false }] }, '/w', { runtime: { v: 'hi' } }, read);
    await send(out); srv.close();
    const boundary = /boundary=(.+)$/.exec(type)![1];
    expect(got.toString('latin1')).toBe(`--${boundary}\r\nContent-Disposition: form-data; name="n"\r\n\r\nhi\r\n--${boundary}\r\nContent-Disposition: form-data; name="f"; filename="a.bin"\r\nContent-Type: image/png\r\n\r\n\x00\x01\xff\r\n--${boundary}--\r\n`);
  });
  it('binary body; missing files and untrusted escapes are errors', async () => {
    expect((await withFileBody(wire, { mode: 'binary', file: 'a.bin' }, '/w', {}, read)).body).toEqual(Buffer.from([0, 1, 255]));
    await expect(withFileBody(wire, { mode: 'binary', file: 'b' }, '/w', {}, read)).rejects.toThrow(/not found/);
    await expect(withFileBody(wire, { mode: 'binary', file: '../x' }, '/w', {}, read, false)).rejects.toThrow(/untrusted/);
  });
});
