// Spike S4 / FR-083, 084: run the generated curl in real shells against a raw-byte echo server and compare with our sender.
// Shells that are not installed are skipped; set EAPI_PWSH to a PowerShell 7.3+ executable if it is not on PATH.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as net from 'node:net';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { toCurl, type Shell } from '../../src/core/curl';
import { send } from '../../src/core/send';
import type { WireRequest } from '../../src/core/types';

const win = process.platform === 'win32';
const sys32 = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32`;
const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
const bins: Partial<Record<Shell, string>> = {
  bash: win ? (fs.existsSync(gitBash) ? gitBash : undefined) : 'bash',
  cmd: win ? `${sys32}\\cmd.exe` : undefined,
  powershell5: win ? `${sys32}\\WindowsPowerShell\\v1.0\\powershell.exe` : undefined,
  powershell: process.env.EAPI_PWSH ?? (spawnSync('pwsh', ['-v']).status === 0 ? 'pwsh' : undefined),
};

interface Got { line: string; headers: string[]; body: string }
let got: Got[] = []; let srv: net.Server; let base = ''; let dir = '';
beforeAll(async () => {
  srv = net.createServer((s) => {
    let buf = Buffer.alloc(0); let done = false;
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]); const i = buf.indexOf('\r\n\r\n'); if (i < 0 || done) return;
      const [line, ...headers] = buf.subarray(0, i).toString('latin1').split('\r\n');
      const len = Number(headers.find((h) => /^content-length:/i.test(h))?.split(':')[1] ?? 0);
      if (headers.some((h) => /^expect: 100-continue/i.test(h)) && buf.length === i + 4) s.write('HTTP/1.1 100 Continue\r\n\r\n');
      if (buf.length < i + 4 + len) return;
      done = true; got.push({ line, headers, body: buf.subarray(i + 4).toString('latin1') }); s.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    });
    s.on('error', () => undefined);
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok)); base = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
  dir = fs.mkdtempSync(path.join(fs.existsSync('F:/TrashCache') ? 'F:/TrashCache' : os.tmpdir(), 'eapi-curl-'));
});
afterAll(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function runShell(shell: Shell, text: string): Promise<string> {
  const env = { ...process.env }; const k = Object.keys(env).find((x) => x.toLowerCase() === 'path') ?? 'PATH';
  if (shell !== 'bash' && win) env[k] = `${sys32};${env[k]}`;
  let args: string[]; let stdin: string | undefined;
  if (shell === 'bash') { fs.writeFileSync(path.join(dir, 'c.sh'), text); args = ['c.sh']; }
  // stdin gives cmd the same parsing as a paste at the prompt (percent rules differ inside batch files)
  else if (shell === 'cmd') { args = ['/d', '/q']; stdin = `@chcp 65001>nul\r\n${text.replace(/\n/g, '\r\n')}\r\n`; }
  else { fs.writeFileSync(path.join(dir, 'c.ps1'), `\ufeff${text}`); args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'c.ps1']; }
  return new Promise((ok) => {
    const p = spawn(bins[shell]!, args, { cwd: dir, env, windowsHide: true }); let err = '';
    p.stderr.on('data', (d) => (err += d)); p.stdout.resume(); p.on('close', () => ok(err)); p.stdin.end(stdin);
  });
}

const ignore = /^(user-agent|host|content-length|connection|accept-encoding|expect|accept: \*\/\*)(:|$)/i;
const norm = (g: Got) => ({ line: g.line, headers: g.headers.filter((h) => !ignore.test(h)).map((h) => h.replace(/:\s*$/, ':')), body: g.body });

const H = (...h: [string, string][]) => h;
const ct = H(['Content-Type', 'text/plain']);
const post = (body: string) => ({ method: 'POST', headers: ct, body: Buffer.from(body) });
const corpus: [string, Partial<WireRequest> & { path?: string }][] = [
  ['query', { path: '/a?x=1&y=two%20words&z=%25PATH%25' }],
  ['quotes in header', { headers: H(['X-Q', `it's a "quoted" value`]) }],
  ['backslashes', { headers: H(['X-B', 'a\\b \\"c\\" end\\'], ['X-C', 'noSpace\\']) }],
  ['shell metacharacters', { headers: H(['X-M', '$HOME `x` ! %PATH% ^ & | < > ; * ? [ ] { }']) }],
  ['injection bash and PowerShell', { headers: H(['X-I', `'; echo pwned > canary; ' $(echo pwned > canary)`]) }],
  ['typographic quotes in body', post('\u2018a\u2019; ni canary; \u2019')],
  ['injection cmd', { headers: H(['X-I', `" & echo pwned> canary & "`], ['X-J', `\\" & echo pwned> canary & \\"`]) }],
  ['globbing characters in URL', { path: '/g?a[0]=1&b={x,y}' }],
  ['empty header', { headers: H(['X-Empty', '']) }],
  ['duplicates and mixed case', { headers: H(['x-DuP', '1'], ['x-DuP', '2']) }],
  ['JSON body', post(`{"a":"it's","b":"c d"}`)],
  ['inline body metacharacters', post('a=$HOME %PATH% ^ & ! | x')],
  ['CRLF body', post('line1\r\nline2\nline3')],
  ['non-ASCII body', post('caf\u00e9 \u65e5\u672c \u{1F600}')],
  ['body starting with @', post('@not-a-file')],
  ['body starting with <', post('<not-a-file')],
  ['body over the cmd line limit', post('x'.repeat(9000))],
  ['urlencoded form', { method: 'POST', headers: H(['Content-Type', 'application/x-www-form-urlencoded']), body: Buffer.from('a=1&b=%22q%22') }],
  ['GET with body', { method: 'GET', headers: ct, body: Buffer.from('g') }],
  ['PATCH', { method: 'PATCH', headers: ct, body: Buffer.from('p') }],
  ['redirect, TLS and timeout flags', { followRedirects: true, verifyTls: false, timeoutMs: 5000 }],
];

describe('curl corpus in real shells (FR-083, FR-084)', () => {
  for (const shell of ['bash', 'cmd', 'powershell', 'powershell5'] as Shell[]) {
    it.skipIf(!bins[shell])(`${shell}: ${corpus.length} cases match the sender byte for byte`, async () => {
      const bad: string[] = [];
      for (const [name, o] of corpus) {
        const { path: p = '/', ...rest } = o;
        const req: WireRequest = { method: 'GET', url: base + p, headers: [], timeoutMs: 20000, followRedirects: false, maxRedirects: 3, verifyTls: true, ...rest };
        got = []; await send(req); const want = got[0];
        fs.rmSync(path.join(dir, 'body.bin'), { force: true }); if (req.body) fs.writeFileSync(path.join(dir, 'body.bin'), req.body);
        got = []; const err = await runShell(shell, toCurl(req, { shell }));
        if (!got[0]) bad.push(`${name}: nothing received ${err.slice(0, 300)}`);
        else if (JSON.stringify(norm(got[0])) !== JSON.stringify(norm(want))) bad.push(`${name}: ${JSON.stringify(norm(got[0])).slice(0, 300)} != ${JSON.stringify(norm(want)).slice(0, 300)}`);
        expect(fs.existsSync(path.join(dir, 'canary')), `${shell} executed injected text in "${name}"`).toBe(false);
      }
      expect(bad).toEqual([]);
    }, 180000);
  }
  it('labels what a Windows shell cannot express', () => {
    const notes: string[] = []; const r: WireRequest = { method: 'GET', url: 'http://h/', headers: [['X-N', 'caf\u00e9']], timeoutMs: 1000, followRedirects: false, maxRedirects: 1, verifyTls: true };
    toCurl(r, { shell: 'cmd', note: notes }); expect(notes.join()).toMatch(/non-ASCII/);
    const none: string[] = []; toCurl(r, { shell: 'bash', windows: false, note: none }); expect(none).toEqual([]);
  });
});
