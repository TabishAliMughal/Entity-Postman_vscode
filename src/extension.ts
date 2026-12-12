import * as vscode from 'vscode';
import { ProjectStore, flattenRequests, type FileSystem, type Item } from './core/store';
import { buildWire } from './core/pipeline';
import { send } from './core/send';
import { toCurl, maskHeader, type Shell } from './core/curl';
import { parseCurl } from './core/curlParse';
import { evaluate, extractVars, junit, summarize, type RunRow } from './core/runner';
import { importPostmanCollection, importPostmanEnv, exportPostman, type ImportedNode, type ExportKid } from './core/postman';
import { DEFAULT_LAYOUT, sanitize, type Layout, type Position } from './core/layout';
import type { EnvFile, FolderFile, RequestFile, WireResponse } from './core/types';
import { SCHEMA_VERSION } from './core/types';
import type { Scopes } from './core/vars';
import { uuid } from './core/util';
import { applyAuth, sendWithChallenge, type AuthEnv } from './core/authApply';
import { runScript, type ScriptResult } from './core/sandbox';
import { ingest, cookieHeader, type Jar } from './core/cookies';
import type { Token } from './core/auth';
import type { Auth, WireRequest } from './core/types';
import { registerFeatures } from './features';
import { LogPanel } from './logPanel';
import { detectCurl, sendViaCurl } from './core/syscurl';
import { makeRef, referenced, type StoredResponse } from './core/chain';
import { tableOf, parseDataFile } from './core/misc';
import { dynamicNames } from './core/vars';
import type { VarInfo } from './core/complete';
import { jsonPath } from './core/jsonpath';

const U = (p: string) => vscode.Uri.file(p);
export const fsys: FileSystem = {
  async read(p) { try { return Buffer.from(await vscode.workspace.fs.readFile(U(p))).toString('utf8'); } catch { return undefined; } },
  async write(p, d) { const tmp = `${p}.${process.pid}.tmp`; await vscode.workspace.fs.writeFile(U(tmp), Buffer.from(d)); await vscode.workspace.fs.rename(U(tmp), U(p), { overwrite: true }); },
  async list(d) { return (await vscode.workspace.fs.readDirectory(U(d))).map(([name, t]) => ({ name, dir: !!(t & vscode.FileType.Directory) })); },
  mkdirs: async (d) => vscode.workspace.fs.createDirectory(U(d)),
  rename: async (a, b) => vscode.workspace.fs.rename(U(a), U(b), { overwrite: false }),
  remove: async (p) => vscode.workspace.fs.delete(U(p), { recursive: true, useTrash: true }),
};
export const norm = (p: string) => p.replace(/\\/g, '/');

export class Ctx {
  stores = new Map<string, ProjectStore>();
  items = new Map<string, Item[]>();
  activeEnv = new Map<string, string>();
  runtime: Record<string, string> = {};
  panels = new Map<string, Panel>();
  baseOverride?: string;
  last = new Map<string, StoredResponse>();
  findReq(root: string, key: string) { return flattenRequests(this.items.get(root) ?? []).find((x) => x.data.id === key || x.data.name === key); }
  lastOf(key: string): StoredResponse | undefined { const hit = this.roots().map((r) => this.findReq(r, key)).find(Boolean); return this.last.get(hit?.data.id ?? key) ?? this.ec.workspaceState.get<StoredResponse>(`lastres:${hit?.data.id ?? key}`); }
  private tok = new Map<string, Token>();
  tokens(_root: string) { return { get: (k: string) => this.tok.get(k), set: (k: string, t: Token) => void this.tok.set(k, t) }; }
  jarOn(r: RequestFile) { return r.settings?.sendCookies !== false; }
  async jar(root: string, env?: string): Promise<Jar> { return this.ec.globalState.get<Jar>(`jar:${root}|${env ?? ''}`, []); }
  async setJar(root: string, env: string | undefined, j: Jar) { await this.ec.globalState.update(`jar:${root}|${env ?? ''}`, j); }
  browserAuth!: (url: string) => Promise<string>;
  out = vscode.window.createOutputChannel('Entity API Client');
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  constructor(public ec: vscode.ExtensionContext) {}
  roots() { return (vscode.workspace.workspaceFolders ?? []).map((f) => norm(f.uri.fsPath)); }
  store(root: string) { let s = this.stores.get(root); if (!s) this.stores.set(root, (s = new ProjectStore(fsys, root))); return s; }
  rootOf(path: string) { return this.roots().find((r) => norm(path).toLowerCase().startsWith(r.toLowerCase() + '/')); }
  get layout(): Layout { return sanitize(this.ec.globalState.get('layout')); }
  set layout(l: Layout) { void this.ec.globalState.update('layout', l); }
  get shell(): Shell { const c = vscode.workspace.getConfiguration('entityApi').get<string>('curlShell', 'auto'); if (c !== 'auto') return c as Shell; return process.platform === 'win32' ? 'powershell' : 'bash'; }
  async reload() { for (const r of this.roots()) this.items.set(r, await this.store(r).load()); }
  async envFor(root: string): Promise<{ env?: EnvFile }> {
    const envs = await this.store(root).loadEnvs(); const name = this.activeEnv.get(root) ?? this.ec.workspaceState.get<string>(`env:${root}`);
    return { env: envs.find((e) => e.env.name === name)?.env ?? envs[0]?.env };
  }
  // Names for `{{` completion and hover; secret values are never exposed, only masked (FR-032).
  async varInfos(root: string, folders: FolderFile[] = []): Promise<VarInfo[]> {
    const { env } = await this.envFor(root); const out: VarInfo[] = [];
    for (const v of env?.variables ?? []) out.push({ name: v.name, scope: v.secret ? 'secret' : 'environment', preview: v.secret ? '********' : v.value.length > 60 ? v.value.slice(0, 57) + '...' : v.value });
    for (const fo of folders) for (const v of fo.defaults?.variables ?? []) out.push({ name: v.name, scope: 'folder', preview: v.value.slice(0, 60) });
    for (const [k, v] of Object.entries(this.runtime)) if (!out.some((x) => x.name === k)) out.push({ name: k, scope: 'runtime', preview: String(v).slice(0, 60) });
    for (const n of dynamicNames()) out.push({ name: n, scope: 'dynamic', preview: 'generated per send' });
    return out;
  }
  async scopes(root: string, env: EnvFile | undefined, folders: FolderFile[]): Promise<Scopes> {
    const e: Record<string, string> = {};
    for (const v of env?.variables ?? []) e[v.name] = v.secret ? ((await this.ec.secrets.get(`${root}|${env!.name}|${v.name}`)) ?? '') : v.value;
    const f: Record<string, string> = {}; for (const fo of folders) for (const v of fo.defaults?.variables ?? []) f[v.name] = v.value;
    return { runtime: this.runtime, environment: e, folder: f };
  }
}

export function logWire(c: Ctx, w: { method: string; url: string; headers: [string, string][] }, r?: WireResponse) {
  c.out.appendLine(`${w.method} ${w.url}`); for (const [n, v] of w.headers) c.out.appendLine(`  ${n}: ${maskHeader(n, v)}`);
  if (r) c.out.appendLine(r.error ? `  ERR ${r.error}` : `  -> ${r.status} in ${r.timeMs} ms`);
}

export interface Prepared { root: string; out: ReturnType<typeof buildWire>; env?: EnvFile; folders: FolderFile[]; auth?: Auth; sensitive: boolean }
export async function prepare(c: Ctx, path: string, req: RequestFile): Promise<Prepared> {
  const root = c.rootOf(path) ?? c.roots()[0]; const items = c.items.get(root) ?? []; const flat = flattenRequests(items).find((x) => x.path === path);
  const folders = flat?.folders ?? []; const { env } = await c.envFor(root);
  const scopes = await c.scopes(root, env, folders); const cfg = vscode.workspace.getConfiguration('entityApi');
  const out = buildWire({ request: req, folders, scopes, baseUrl: c.baseOverride ?? env?.defaults?.baseUrl, correlationHeader: cfg.get('correlationHeader', 'X-Request-Id'), defaults: { timeoutSeconds: cfg.get('timeoutSeconds', 60) }, env: vscode.workspace.isTrusted ? process.env : {}, ref: makeRef((k) => c.lastOf(k)), identities: (env?.defaults as { identities?: Record<string, { id?: string; secret?: string }> } | undefined)?.identities });
  const d = (env?.defaults ?? {}) as Record<string, unknown>;
  if (d.verifyTls === false && req.settings?.verifyTls === undefined) out.wire.verifyTls = false;
  const tlsOpt: NonNullable<WireRequest['tls']> = {};
  if (typeof d.caFile === 'string') tlsOpt.ca = Buffer.from(await vscode.workspace.fs.readFile(U(d.caFile.match(/^([a-zA-Z]:|\/)/) ? d.caFile : `${root}/${d.caFile}`)));
  if (d.minTls) tlsOpt.minVersion = d.minTls as never; if (d.maxTls) tlsOpt.maxVersion = d.maxTls as never; if (typeof d.ciphers === 'string') tlsOpt.ciphers = d.ciphers;
  // certificates: certs.json lists name, hosts, cert/key or pfx paths; passphrase lives in SecretStorage
  const certName = String(req.certificate ?? d.certificate ?? 'auto'); let sensitive = false;
  if (certName !== 'none') {
    const certs = JSON.parse((await fsys.read(`${c.store(root).base}/certs.json`)) ?? '[]') as { name: string; hosts?: string[]; cert?: string; key?: string; pfx?: string }[]; const host = new URL(out.wire.url.startsWith('http') ? out.wire.url : 'http://x').hostname;
    const pick = certName === 'auto' ? certs.find((x) => x.hosts?.includes(host)) : certs.find((x) => x.name === certName);
    if (certName !== 'auto' && !pick) throw new Error(`certificate "${certName}" is not listed in certs.json`);
    if (pick) { const rd = async (f: string) => Buffer.from(await vscode.workspace.fs.readFile(U(f.match(/^([a-zA-Z]:|\/)/) ? f : `${root}/${f}`)));
      if (!out.wire.url.startsWith('https')) out.generated.push({ name: 'notice', value: 'certificate chosen with an http URL', locked: true });
      try { if (pick.pfx) tlsOpt.pfx = await rd(pick.pfx); if (pick.cert) tlsOpt.cert = await rd(pick.cert); if (pick.key) tlsOpt.key = await rd(pick.key); } catch (e) { throw new Error(`certificate file missing: ${(e as Error).message}`); }
      tlsOpt.passphrase = (await c.ec.secrets.get(`${root}|cert|${pick.name}`)) ?? undefined; sensitive = true; (out as { certUsed?: string }).certUsed = pick.name; }
  }
  if (Object.keys(tlsOpt).length) out.wire.tls = tlsOpt;
  const px = (d.proxy as { url: string; noProxy?: string[]; username?: string } | undefined) ?? (req as { proxy?: { url: string; noProxy?: string[]; username?: string } }).proxy; const sys = cfg.get<string>('proxy') || vscode.workspace.getConfiguration('http').get<string>('proxy');
  if (px?.url) out.wire.proxy = { ...px, password: px.username ? await c.ec.secrets.get(`${root}|proxy|${px.username}`) : undefined }; else if (sys) out.wire.proxy = { url: sys };
  if (c.jarOn(req)) { const h = cookieHeader(await c.jar(root, env?.name), out.wire.url); if (h && !out.wire.headers.some(([k]) => k.toLowerCase() === 'cookie')) out.wire.headers.push(['Cookie', h]); }
  const auth = (out.inheritedAuth?.auth ?? req.auth) as Auth | undefined; if (auth && auth.type !== 'none' && auth.type !== 'inherit') sensitive = true;
  return { root, out, env, folders, auth, sensitive };
}

// Host binding: the first send of credentials, secrets or a certificate to a new host asks once (FR-034). Approvals are private (globalState).
export async function approveHost(c: Ctx, p: Prepared): Promise<boolean> {
  if (!p.sensitive) return true; const host = new URL(p.out.wire.url).host; const key = `approved:${p.root}|${p.env?.name ?? ''}`; const list = c.ec.globalState.get<string[]>(key, []);
  if (list.includes(host)) return true;
  const a = await vscode.window.showWarningMessage(`Send credentials of environment "${p.env?.name ?? 'none'}" to ${host}?`, { modal: true }, 'Approve'); if (a !== 'Approve') return false;
  await c.ec.globalState.update(key, [...list, host]); return true;
}

export interface ExecResult { p: Prepared; res: WireResponse; pre?: ScriptResult; post?: ScriptResult; row: RunRow; wire: WireRequest }
export async function execute(c: Ctx, path: string, req: RequestFile, signal?: AbortSignal, iteration?: Record<string, string>, p0?: Prepared): Promise<ExecResult> {
  const trusted = vscode.workspace.isTrusted; const cfg = vscode.workspace.getConfiguration('entityApi');
  if (cfg.get('chainRunFirst', false) && !p0) {
    const root0 = c.rootOf(path) ?? c.roots()[0]; const seen = new Set<string>([req.id]); const pending = referenced(JSON.stringify(req));
    for (let k = pending.shift(); k; k = pending.shift()) { const dep = c.findReq(root0, k); if (!dep || seen.has(dep.data.id)) continue; seen.add(dep.data.id); pending.push(...referenced(JSON.stringify(dep.data))); await execute(c, dep.path, dep.data, signal, iteration); }
  }
  let p = p0 ?? await prepare(c, path, req);
  const scr = (req.scripts as { enabled?: boolean; preRequest?: string; postResponse?: string } | undefined);
  let pre: ScriptResult | undefined; const vars = () => ({ environment: { ...c.runtime }, variables: { ...(iteration ?? {}) }, globals: {}, collection: {} });
  if (trusted && scr?.enabled && scr.preRequest) {
    pre = await runScript({ code: scr.preRequest, vars: vars(), request: { method: p.out.wire.method, url: p.out.wire.url, headers: p.out.wire.headers }, info: { requestName: req.name } });
    Object.assign(c.runtime, pre.vars.environment, pre.vars.variables); if (pre.ok) { p = await prepare(c, path, req); p.out.wire.headers = mergeHeaders(p.out.wire.headers, pre.requestHeaders); }
  }
  const env: AuthEnv = { secretValue: (v) => String(v ?? ''), tokenCache: c.tokens(p.root), netrc: undefined, openBrowser: (u) => c.browserAuth(u), prompt: async (m) => { await vscode.window.showInformationMessage(m, { modal: true }); return ''; } };
  const sec = async (v: unknown) => { const m = /^\{\{(\w+)\}\}$/.exec(String(v ?? '')); if (!m) return String(v ?? ''); const sc = await c.scopes(p.root, p.env, p.folders); return sc.environment?.[m[1]] ?? sc.runtime?.[m[1]] ?? ''; };
  if (p.auth) { const a: Auth = { ...p.auth }; for (const k of Object.keys(a)) if (typeof a[k] === 'string') a[k] = await sec(a[k]); p.auth = a; }
  env.secretValue = (v) => String(v ?? '');
  let wire = p.out.wire; const sender = (r: WireRequest) => send(r, signal, cfg.get('responseCapMB', 5) * 1024 * 1024);
  try { wire = await applyAuth(wire, p.auth, sender, env); } catch (e) { const res: WireResponse = { status: 0, statusText: 'ERR', headers: [], body: Buffer.alloc(0), truncated: false, timeMs: 0, error: (e as Error).message }; return { p, res, pre, wire, row: evaluate(req, res) }; }
  const st = req.settings as { transport?: string; http3?: boolean } | undefined; const kerberos = p.auth?.type === 'kerberos';
  let res: WireResponse;
  if (st?.transport === 'curl' || kerberos || st?.http3) {
    const f = await detectCurl();
    if (!f) res = { status: 0, statusText: 'ERR', headers: [], body: Buffer.alloc(0), truncated: false, timeMs: 0, error: 'system curl was not found on this machine' };
    else if ((kerberos && !f.spnego) || (st?.http3 && !f.http3)) res = { status: 0, statusText: 'ERR', headers: [], body: Buffer.alloc(0), truncated: false, timeMs: 0, error: `${kerberos && !f.spnego ? 'Kerberos/SPNEGO' : 'HTTP/3'} needs a system curl that supports it; curl ${f.version} lacks it` };
    else res = await sendViaCurl(wire, { http3: st?.http3, negotiate: kerberos, user: p.auth?.user as string | undefined, signal });
  } else res = await sendWithChallenge(wire, p.auth, sender, env);
  { const st = { status: res.status, headers: res.headers, body: res.body.toString('utf8').slice(0, 1048576), at: Date.now() }; c.last.set(req.id, st); void c.ec.workspaceState.update(`lastres:${req.id}`, st); }
  for (const x of extractVars(req.extract, res)) c.runtime[x.variable] = x.value;
  const sc = res.headers.filter(([k]) => k.toLowerCase() === 'set-cookie').map(([, v]) => v);
  if (sc.length && c.jarOn(req)) await c.setJar(p.root, p.env?.name, ingest(await c.jar(p.root, p.env?.name), new URL(wire.url).hostname, sc));
  let post: ScriptResult | undefined;
  if (trusted && scr?.enabled && scr.postResponse) { post = await runScript({ code: scr.postResponse, vars: vars(), request: { method: wire.method, url: wire.url, headers: wire.headers }, response: { code: res.status, status: res.statusText, headers: res.headers, body: res.body.toString('utf8'), responseTime: res.timeMs }, info: { requestName: req.name } }); Object.assign(c.runtime, post.vars.environment, post.vars.variables); }
  const row = evaluate(req, res, { correlationSent: p.out.correlationId, correlationHeader: cfg.get('correlationHeader', 'X-Request-Id') });
  if (post) { for (const t of post.tests) { row.results = [...(row.results ?? []), { assertion: { type: 'status' } as never, ok: t.ok, reason: t.ok ? `test "${t.name}" passed` : `test "${t.name}" failed: ${t.error}` }]; if (!t.ok && row.status === 'PASS') { row.status = 'FAIL'; row.reason = `test "${t.name}" failed: ${t.error}`; } } if (!post.ok) { row.status = 'FAIL'; row.reason = `script error: ${post.error}${post.line ? ` (line ${post.line})` : ''}`; } }
  return { p, res, pre, post, row, wire };
}
const mergeHeaders = (a: [string, string][], b: [string, string][]) => { const m = new Map(b.map(([k, v]) => [k.toLowerCase(), [k, v] as [string, string]])); const out = a.filter(([k]) => !m.has(k.toLowerCase())); return [...out, ...m.values()]; };

class Panel {
  abort?: AbortController; lastRes?: WireResponse; lastRow?: RunRow; lastReq!: RequestFile; private p: vscode.WebviewPanel;
  constructor(private c: Ctx, public path: string, private req: RequestFile) {
    this.p = vscode.window.createWebviewPanel('entityApi.request', req.name, vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(c.ec.extensionUri, 'media')] });
    this.p.onDidDispose(() => { this.abort?.abort(); c.panels.delete(path); });
    this.p.webview.html = this.html(); this.p.webview.onDidReceiveMessage((m) => this.onMsg(m));
    this.lastReq = req;
  }
  reveal() { this.p.reveal(); }
  dispose() { this.p.dispose(); }
  post(m: unknown) { void this.p.webview.postMessage(m); }
  html() {
    const w = this.p.webview, nonce = uuid().replace(/-/g, ''), m = (f: string) => w.asWebviewUri(vscode.Uri.joinPath(this.c.ec.extensionUri, 'media', f));
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${w.cspSource}; script-src 'nonce-${nonce}';"><link rel="stylesheet" href="${m('webview.css')}"></head><body>
<div id="bar"><strong id="title"></strong><select id="method" aria-label="Method">${['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((x) => `<option>${x}</option>`).join('')}</select><input id="url" aria-label="URL"><button id="send" class="primary">Send</button><button id="save">Save</button><span id="saveState"></span>
<label>Response <select id="layoutSel" aria-label="Response card position"><option>right</option><option>left</option><option>top</option><option>bottom</option></select></label><button id="resetLayout">Reset layout</button></div>
<div id="warn" class="warn" role="status"></div>
<div id="cards" data-pos="right"><section class="card" id="reqCard" aria-label="Request"><header id="reqHead">Request</header><div class="content"><div id="tabs" class="tabs"></div><div id="pane"></div></div></section>
<div class="splitter" id="splitter" role="separator" tabindex="0" aria-label="Resize cards"></div>
<section class="card" id="resCard" aria-label="Response"><header id="resHead">Response <span id="status" role="status"></span></header><div class="content" id="resBody"></div></section></div>
<div id="curl"><div><strong>curl</strong> <select id="shell" aria-label="Shell"><option value="bash">bash</option><option value="cmd">cmd</option><option value="powershell">PowerShell 7</option><option value="powershell5">Windows PowerShell 5.1</option></select> <button id="copyCurl">Copy (redacted)</button> <button id="reveal">Copy runnable</button> <span id="curlNote"></span></div><pre id="curlText"></pre></div>
<div id="live" class="sr" aria-live="polite"></div><script nonce="${nonce}" src="${m('webview.js')}"></script></body></html>`;
  }
  async curl(req: RequestFile, redact = true) {
    const { out } = await prepare(this.c, this.path, req);
    const note = ['dynamic values are shown as the snapshot resolved now']; if (req.body?.mode === 'multipart' || req.body?.mode === 'binary') note.push('file bodies are not included');
    return { text: toCurl(out.wire, { shell: this.c.shell, redact: redact ? maskHeader : undefined }), out, note: note.join('; ') };
  }
  async refreshCurl(req: RequestFile) {
    try { const { text, out, note } = await this.curl(req); this.post({ type: 'curl', text, note, missing: out.missing, generated: out.generated }); }
    catch (e) { this.post({ type: 'curl', text: String((e as Error).message), missing: [], generated: [] }); }
  }
  async onMsg(m: { type: string; request?: RequestFile; layout?: Layout; shell?: string }) {
    const c = this.c;
    if (m.request) this.lastReq = m.request;
    switch (m.type) {
      case 'ready': this.post({ type: 'vars', vars: await c.varInfos(c.rootOf(this.path) ?? c.roots()[0] ?? '') }); this.post({ type: 'init', request: this.req, layout: c.layout, shell: c.shell, last: c.ec.workspaceState.get(`last:${this.path}`) }); await this.refreshCurl(this.req); break;
      case 'update': if (this.path.startsWith('scratch:')) await c.ec.workspaceState.update(`draft:${this.path}`, m.request); await this.refreshCurl(m.request!); break;
      case 'layout': c.layout = sanitize(m.layout); break;
      case 'shell': await vscode.workspace.getConfiguration('entityApi').update('curlShell', m.shell, vscode.ConfigurationTarget.Global); await this.refreshCurl(this.lastReq); break;
      case 'save': if (this.path.startsWith('scratch:')) { await saveScratch(c, this, m.request!); break; } { const root = c.rootOf(this.path)!; await c.store(root).saveRequest(this.path, m.request!); this.post({ type: 'saved', ok: true }); await c.reload(); tree.fire(); break; }
      case 'copyCurl': await vscode.env.clipboard.writeText((await this.curl(this.lastReq)).text); void vscode.window.showInformationMessage('curl copied (secrets redacted).'); break;
      case 'copyCurlRunnable': {
        const ok = await vscode.window.showWarningMessage('The runnable curl contains secret values. Copy it?', { modal: true }, 'Copy');
        if (ok) await vscode.env.clipboard.writeText((await this.curl(this.lastReq, false)).text); break;
      }
      case 'cancel': this.abort?.abort(); break;
      case 'filter': { const path = (m as { path?: string }).path ?? ''; try { const r = jsonPath(JSON.parse(this.lastRes?.body.toString('utf8') ?? 'null'), path); this.post({ type: 'filterResult', text: JSON.stringify(r.length === 1 ? r[0] : r, null, 2) }); } catch (e) { this.post({ type: 'filterResult', text: (e as Error).message }); } break; }
      case 'openResponse': if (this.lastRes) await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: this.lastRes.body.toString('utf8'), language: 'json' })); break;
      case 'send': await this.doSend(m.request!); break;
    }
  }
  async doSend(req: RequestFile) {
    const c = this.c;
    if (!vscode.workspace.isTrusted) { void vscode.window.showWarningMessage('Sending is disabled in untrusted workspaces.'); return; }
    const p = await prepare(c, this.path, req);
    if (p.out.cycle) { void vscode.window.showErrorMessage(`Variable cycle: ${p.out.cycle.join(' -> ')}. Nothing sent.`); return; }
    if (p.out.missing.length) { const a = await vscode.window.showWarningMessage(`Undefined variables: ${p.out.missing.join(', ')}`, 'Send anyway', 'Cancel'); if (a !== 'Send anyway') return; }
    if (!(await approveHost(c, p))) { void vscode.window.showInformationMessage('Nothing sent: host not approved.'); return; }
    this.abort = new AbortController(); this.post({ type: 'sending', value: true });
    const r = await execute(c, this.path, req, this.abort.signal, undefined, p); const res = r.res; this.lastRes = res; logWire(c, r.wire, res);
    for (const l of [...(r.pre?.console ?? []), ...(r.post?.console ?? [])]) c.out.appendLine(`script: ${l}`);
    await addHistory(c, { at: Date.now(), env: r.p.env?.name, request: req, status: res.status, error: res.error, ms: res.timeMs, response: { headers: res.headers, body: res.body.toString('utf8').slice(0, 200000) } });
    await c.ec.workspaceState.update(`last:${this.path}`, { status: r.row.status, reason: r.row.reason, at: Date.now() });
    this.lastRow = r.row;
    const body = res.body.toString('utf8'); const ct = res.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
    this.post({ type: 'response', response: { status: res.status, statusText: res.statusText, headers: res.headers, body, hex: hexDump(res.body.subarray(0, 4096)), size: res.body.length, timeMs: res.timeMs, truncated: res.truncated, error: res.error, pretty: /json/i.test(ct), image: /^image\/(png|jpeg|gif|webp)/.test(ct) ? `data:${ct.split(';')[0]};base64,${res.body.toString('base64')}` : undefined, html: /html/i.test(ct) ? body.slice(0, 500000) : undefined, table: tableOf(body), raw: toCurl(r.wire, { shell: 'bash', redact: maskHeader }), timeline: { ...res.timings, remoteIp: res.remoteIp, protocol: res.protocol, cert: res.cert, proxy: res.proxyUsed, certUsed: (r.p.out as { certUsed?: string }).certUsed }, correlation: corr(r.p.out.correlationId, res), checks: r.row.results?.map((k) => ({ ok: k.ok, reason: k.reason })), status2: r.row.status, reason: r.row.reason } });
  }
}

async function saveScratch(c: Ctx, p: Panel, req: RequestFile) {
  const roots = c.roots(); if (!roots.length) { void vscode.window.showInformationMessage('Open a folder to save requests.'); return; }
  const root = roots.length === 1 ? roots[0] : await vscode.window.showQuickPick(roots, { placeHolder: 'Workspace folder' }); if (!root) return;
  const dirs: { label: string; dir?: string }[] = [{ label: '(top level, direct request)' }]; const walk = (items: Item[], pre: string) => { for (const i of items) if (i.type === 'folder') { dirs.push({ label: pre + i.data.name, dir: i.dir }); walk(i.children, pre + i.data.name + ' / '); } }; walk(c.items.get(root) ?? [], '');
  const where = await vscode.window.showQuickPick(dirs, { placeHolder: 'Save to...' }); if (!where) return; const name = await vscode.window.showInputBox({ prompt: 'Request name', value: req.name }); if (!name) return;
  const r = await c.store(root).newRequest(where.dir, name, { ...req, name, id: uuid() }); await c.ec.workspaceState.update(`draft:${p.path}`, undefined); p.dispose(); await c.reload(); tree.fire(); c.panels.set(r.path, new Panel(c, r.path, r.data));
}
const corr = (sent: string | undefined, res: WireResponse) => { const e = res.headers.find(([k]) => k.toLowerCase() === 'x-request-id')?.[1]; return !sent ? undefined : e === undefined ? 'none' : e === sent ? 'same' : 'replaced'; };
export const hexDump = (b: Buffer) => { const out: string[] = []; for (let i = 0; i < b.length; i += 16) { const c = b.subarray(i, i + 16); out.push(`${i.toString(16).padStart(8, '0')}  ${[...c].map((x) => x.toString(16).padStart(2, '0')).join(' ').padEnd(47)}  ${[...c].map((x) => (x >= 32 && x < 127 ? String.fromCharCode(x) : '.')).join('')}`); } return out.join('\n'); };

export async function addHistory(c: Ctx, entry: Record<string, unknown>) {
  const dir = c.ec.storageUri; if (!dir) return; const file = vscode.Uri.joinPath(dir, 'history.json');
  let list: unknown[] = []; try { list = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(file)).toString()); } catch { /* first entry */ }
  list.unshift(entry); list.length = Math.min(list.length, vscode.workspace.getConfiguration('entityApi').get('historyLimit', 500));
  await vscode.workspace.fs.createDirectory(dir); await vscode.workspace.fs.writeFile(file, Buffer.from(JSON.stringify(list))); historyChanged.fire();
}

export const tree = new vscode.EventEmitter<void>();
export const historyChanged = new vscode.EventEmitter<void>();
type Node = { root: string; item?: Item } | { root: string; header: true } | { root: string; favs: true };
class TreeProv implements vscode.TreeDataProvider<Node>, vscode.TreeDragAndDropController<Node> {
  onDidChangeTreeData = tree.event; filter = ''; tag = '';
  dropMimeTypes = ['application/vnd.code.tree.entityapitree']; dragMimeTypes = ['application/vnd.code.tree.entityapitree'];
  constructor(private c: Ctx) {}
  favs(root: string): string[] { return this.c.ec.globalState.get<string[]>(`favs:${root}`, []); }
  match(i: Item): boolean {
    if (i.type === 'broken') return !this.filter && !this.tag; if (i.type === 'folder') return i.children.some((x) => this.match(x));
    const d = i.data; const f = this.filter.toLowerCase(); return (!this.tag || (d.tags ?? []).includes(this.tag)) && (!f || [d.name, d.url, d.method, ...(d.tags ?? [])].some((x) => String(x).toLowerCase().includes(f)));
  }
  getTreeItem(n: Node): vscode.TreeItem {
    if ('favs' in n) { const t = new vscode.TreeItem('Favourites', vscode.TreeItemCollapsibleState.Expanded); t.iconPath = new vscode.ThemeIcon('star-full'); t.contextValue = 'favs'; return t; }
    if ('header' in n) { const t = new vscode.TreeItem(n.root.split('/').pop() ?? n.root, vscode.TreeItemCollapsibleState.Expanded); t.contextValue = 'root'; return t; }
    const i = n.item!;
    if (i.type === 'folder') { const t = new vscode.TreeItem(i.data.name, this.filter || this.tag ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed); t.contextValue = 'folder'; t.iconPath = new vscode.ThemeIcon('folder'); t.id = i.dir; return t; }
    if (i.type === 'broken') { const t = new vscode.TreeItem(i.path.split('/').pop()!, vscode.TreeItemCollapsibleState.None); t.description = i.reason; t.iconPath = new vscode.ThemeIcon('warning'); t.contextValue = 'broken'; return t; }
    const fav = this.favs(n.root).includes(i.data.id); const last = this.c.ec.workspaceState.get<{ status: string }>(`last:${i.path}`);
    const t = new vscode.TreeItem(`${i.data.method}  ${i.data.name}`, vscode.TreeItemCollapsibleState.None); t.contextValue = fav ? 'request.fav' : 'request'; t.tooltip = `${i.data.url}${i.data.tags?.length ? `\nTags: ${i.data.tags.join(', ')}` : ''}`; t.description = [last?.status, ...(i.data.tags ?? []).map((x) => `#${x}`)].filter(Boolean).join(' '); t.id = `${n.root}|${i.path}`;
    t.command = { command: 'entityApi.openRequest', title: 'Open', arguments: [n] }; return t;
  }
  getChildren(n?: Node): Node[] {
    const roots = this.c.roots(); const kids = (root: string, items: Item[]): Node[] => items.filter((i) => this.match(i)).map((item) => ({ root, item }));
    const favNodes = (root: string): Node[] => { const f = this.favs(root); if (!f.length) return []; return [{ root, favs: true }]; };
    if (!n) return roots.length === 1 ? [...favNodes(roots[0]), ...kids(roots[0], this.c.items.get(roots[0]) ?? [])] : roots.map((root) => ({ root, header: true as const }));
    if ('header' in n) return [...favNodes(n.root), ...kids(n.root, this.c.items.get(n.root) ?? [])];
    if ('favs' in n) { const f = this.favs(n.root); return flattenRequests(this.c.items.get(n.root) ?? []).filter((x) => f.includes(x.data.id) && this.match({ type: 'request', path: x.path, data: x.data })).map((x) => ({ root: n.root, item: { type: 'request' as const, path: x.path, data: x.data } })); }
    return n.item?.type === 'folder' ? kids(n.root, n.item.children) : [];
  }
  handleDrag(src: readonly Node[], dt: vscode.DataTransfer) { dt.set(this.dragMimeTypes[0], new vscode.DataTransferItem(src.filter((x) => 'item' in x && x.item && x.item.type !== 'broken').map((x) => ({ root: x.root, path: (x as { item: Item }).item.type === 'folder' ? ((x as { item: { dir: string } }).item.dir) : (x as { item: { path: string } }).item.path })))); }
  async handleDrop(target: Node | undefined, dt: vscode.DataTransfer) {
    const raw = dt.get(this.dropMimeTypes[0]); if (!raw) return; const moved = raw.value as { root: string; path: string }[]; const root = target?.root ?? this.c.roots()[0]; if (!root) return;
    const dest = target && 'item' in target && target.item?.type === 'folder' ? target.item.dir : target && 'item' in target && target.item?.type === 'request' ? target.item.path.slice(0, target.item.path.lastIndexOf('/')) : `${this.c.store(root).base}/items`;
    for (const m of moved) {
      if (m.root !== root || dest === m.path || dest.startsWith(m.path + '/')) continue; const name = m.path.slice(m.path.lastIndexOf('/') + 1); const parent = m.path.slice(0, m.path.lastIndexOf('/')); if (parent === dest) continue;
      const taken = (await fsys.list(dest).catch(() => [])).map((e) => e.name.toLowerCase()); let to = name; for (let k = 2; taken.includes(to.toLowerCase()); k++) to = name.replace(/(\.request\.json)?$/, `-${k}$1`);
      await fsys.rename(m.path, `${dest}/${to}`);
    }
    await this.c.reload(); tree.fire();
  }
}

export async function activate(ec: vscode.ExtensionContext) {
  const c = new Ctx(ec); throwDir = ec.storageUri ?? ec.globalStorageUri; cleanupThrowaway(); await c.reload();
  const prov = new TreeProv(c); const view = vscode.window.createTreeView('entityApi.tree', { treeDataProvider: prov, dragAndDropController: prov, showCollapseAll: true });
  ec.subscriptions.push(view, c.out, c.status);
  const refresh = async () => { await c.reload(); tree.fire(); await updateStatus(); };
  const updateStatus = async () => { const r = c.roots()[0]; if (!r) return c.status.hide(); const { env } = await c.envFor(r); c.status.text = `$(globe) ${env?.name ?? 'no environment'}${vscode.env.remoteName ? ` (${vscode.env.remoteName})` : ''}`; c.status.command = 'entityApi.switchEnv'; c.status.show(); };
  const w = vscode.workspace.createFileSystemWatcher('**/.entity/postman/**'); w.onDidChange(refresh); w.onDidCreate(refresh); w.onDidDelete(refresh); ec.subscriptions.push(w);
  await updateStatus();

  const pickRoot = async (): Promise<string | undefined> => { const r = c.roots(); if (!r.length) { void vscode.window.showInformationMessage('Open a folder to save requests (scratch requests are not stored).'); return; } return r.length === 1 ? r[0] : vscode.window.showQuickPick(r, { placeHolder: 'Workspace folder' }); };
  const dirOf = (n?: Node) => (n && 'item' in n && n.item?.type === 'folder' ? n.item.dir : undefined);
  const open = async (path: string, data: RequestFile) => { const ex = c.panels.get(path); if (ex) return ex.reveal(); c.panels.set(path, new Panel(c, path, data)); };
  const reg = (id: string, fn: (...a: never[]) => unknown) => ec.subscriptions.push(vscode.commands.registerCommand(id, fn as never));

  reg('entityApi.refresh', refresh);
  reg('entityApi.filterTree', async () => { const v = await vscode.window.showInputBox({ prompt: 'Filter by name, URL, method or tag (empty clears)', value: prov.filter }); if (v !== undefined) { prov.filter = v; tree.fire(); } });
  reg('entityApi.filterTag', async () => { const tags = new Set<string>(); for (const r of c.roots()) for (const x of flattenRequests(c.items.get(r) ?? [])) (x.data.tags ?? []).forEach((t) => tags.add(t)); const pick = await vscode.window.showQuickPick(['(clear)', ...tags], { placeHolder: 'Tag' }); if (pick) { prov.tag = pick === '(clear)' ? '' : pick; tree.fire(); } });
  reg('entityApi.addTag', async (n?: Node) => { if (!n || !('item' in n) || n.item?.type !== 'request') return; const t = await vscode.window.showInputBox({ prompt: 'Tag' }); if (!t) return; n.item.data.tags = [...new Set([...(n.item.data.tags ?? []), t.trim()])]; await c.store(n.root).saveRequest(n.item.path, n.item.data); await refresh(); });
  reg('entityApi.toggleFavourite', async (n?: Node) => { if (!n || !('item' in n) || n.item?.type !== 'request') return; const id = n.item.data.id; const k = `favs:${n.root}`; const l = ec.globalState.get<string[]>(k, []); await ec.globalState.update(k, l.includes(id) ? l.filter((x) => x !== id) : [...l, id]); tree.fire(); });
  reg('entityApi.newScratch', async () => { const id = `scratch:${uuid()}`; const r: RequestFile = { schemaVersion: SCHEMA_VERSION, kind: 'request', id: uuid(), name: 'Scratch request', method: 'GET', url: 'https://httpbin.org/get' } as RequestFile; c.panels.set(id, new Panel(c, id, r)); });
  for (const k of ec.workspaceState.keys().filter((x) => x.startsWith('draft:scratch:'))) { const d = ec.workspaceState.get<RequestFile>(k); const id = k.slice(6); if (d) c.panels.set(id, new Panel(c, id, d)); }
  reg('entityApi.newRequest', async (n?: Node) => {
    const root = n?.root ?? (await pickRoot()); if (!root) return;
    const name = await vscode.window.showInputBox({ prompt: 'Request name', value: 'New request' }); if (!name) return;
    const { env } = await c.envFor(root);
    const r = await c.store(root).newRequest(dirOf(n), name, { url: env?.defaults?.baseUrl ? '/' : 'https://httpbin.org/get' }); await refresh(); await open(r.path, r.data);
  });
  reg('entityApi.newFolder', async (n?: Node) => { const root = n?.root ?? (await pickRoot()); if (!root) return; const name = await vscode.window.showInputBox({ prompt: 'Folder name' }); if (name) { await c.store(root).newFolder(dirOf(n), name); await refresh(); } });
  reg('entityApi.openRequest', async (n: Node) => { if ('item' in n && n.item?.type === 'request') await open(n.item.path, n.item.data); });
  reg('entityApi.send', async () => { const p = [...c.panels.values()].find((x) => x); if (p) await p.doSend(p.lastReq); });
  reg('entityApi.cancel', () => c.panels.forEach((p) => p.abort?.abort()));
  reg('entityApi.copyCurl', async (n: Node) => { if ('item' in n && n.item?.type === 'request') { const p = new Panel(c, n.item.path, n.item.data); const t = (await p.curl(n.item.data)).text; await vscode.env.clipboard.writeText(t); void vscode.window.showInformationMessage('curl copied (secrets redacted).'); } });
  reg('entityApi.rename', async (n: Node) => { if (!('item' in n) || !n.item || n.item.type === 'broken') return; const name = await vscode.window.showInputBox({ prompt: 'New name', value: n.item.data.name }); if (name) { await c.store(n.root).rename(n.item, name); await refresh(); } });
  reg('entityApi.duplicate', async (n: Node) => { if ('item' in n && n.item?.type === 'request') { await c.store(n.root).duplicate(n.item.path); await refresh(); } });
  reg('entityApi.delete', async (n: Node) => { if (!('item' in n) || !n.item) return; const p = n.item.type === 'folder' ? n.item.dir : n.item.path; if (await vscode.window.showWarningMessage(`Move "${p.split('/').pop()}" to trash?`, { modal: true }, 'Delete')) { await c.store(n.root).remove(p); await refresh(); } });
  reg('entityApi.reopenAsText', async (n: Node) => { if ('item' in n && n.item && n.item.type !== 'folder') await vscode.window.showTextDocument(U(n.item.path)); });
  reg('entityApi.newEnv', async () => {
    const root = await pickRoot(); if (!root) return; const name = await vscode.window.showInputBox({ prompt: 'Environment name', value: 'local' }); if (!name) return;
    const base = await vscode.window.showInputBox({ prompt: 'Base URL', value: 'http://localhost:8000' });
    const env: EnvFile = { schemaVersion: SCHEMA_VERSION, kind: 'environment', id: uuid(), name, variables: [{ name: 'base_url', value: base ?? '' }], defaults: { baseUrl: base } };
    await c.store(root).saveEnv(env); await ec.workspaceState.update(`env:${root}`, name); await refresh();
  });
  reg('entityApi.switchEnv', async () => {
    const root = await pickRoot(); if (!root) return; const envs = await c.store(root).loadEnvs();
    if (!envs.length) { await vscode.commands.executeCommand('entityApi.newEnv'); return; }
    const pick = await vscode.window.showQuickPick(envs.map((e) => e.env.name), { placeHolder: 'Active environment' }); if (pick) { await ec.workspaceState.update(`env:${root}`, pick); c.activeEnv.set(root, pick); await updateStatus(); }
  });
  reg('entityApi.setSecret', async () => {
    const root = await pickRoot(); if (!root) return; const { env } = await c.envFor(root); if (!env) return;
    const name = await vscode.window.showInputBox({ prompt: 'Secret variable name' }); if (!name) return; const val = await vscode.window.showInputBox({ prompt: `Value for ${name}`, password: true }); if (val === undefined) return;
    await ec.secrets.store(`${root}|${env.name}|${name}`, val);
    if (!env.variables.some((v) => v.name === name)) { env.variables.push({ name, value: '', secret: true }); await c.store(root).saveEnv(env); }
  });
  reg('entityApi.runFolder', async (n?: Node) => {
    if (!vscode.workspace.isTrusted) return void vscode.window.showWarningMessage('Running is disabled in untrusted workspaces.');
    const root = n?.root ?? (await pickRoot()); if (!root) return; await c.reload();
    const items = n && 'item' in n && n.item?.type === 'folder' ? n.item.children : c.items.get(root) ?? [];
    const flat = flattenRequests(items, n && 'item' in n && n.item?.type === 'folder' ? [n.item.data] : []); const rows: RunRow[] = [];
    // runner extras (FR-096): iterations from a CSV/JSON data file, delay, stop on failure
    const opts = await vscode.window.showQuickPick([{ label: 'Run once', v: 'once' }, { label: 'Run with options (iterations, delay, data file, stop on failure)', v: 'opts' }], { placeHolder: 'Runner' }); if (!opts) return;
    let iterations = 1; let delay = 0; let stopOnFail = false; let data: Record<string, string>[] = [{}];
    if (opts.v === 'opts') {
      const it = await vscode.window.showInputBox({ prompt: 'Iterations (ignored when a data file is chosen)', value: '1' }); iterations = Math.max(1, Number(it) || 1); delay = Number(await vscode.window.showInputBox({ prompt: 'Delay between requests (ms)', value: '0' })) || 0;
      stopOnFail = (await vscode.window.showQuickPick(['Continue after failures', 'Stop on first failure'])) === 'Stop on first failure';
      const df = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { Data: ['csv', 'json'] }, title: 'Data file (cancel to skip)' });
      if (df) { const outside = !norm(df[0].fsPath).toLowerCase().startsWith(root.toLowerCase()); if (outside && !vscode.workspace.isTrusted) return void vscode.window.showWarningMessage('Data files outside the workspace are blocked in untrusted workspaces.'); data = parseDataFile(Buffer.from(await vscode.workspace.fs.readFile(df[0])).toString('utf8')); } else data = Array.from({ length: iterations }, () => ({}));
    }
    const ac = new AbortController(); let stopped = false; const live = new LogPanel(ec.extensionUri, { title: `Run: ${root.split('/').pop()}`, mode: 'run', onStop: () => { stopped = true; ac.abort(); live.status('stopping...'); } });
    const push = (r: RunRow, iter: number) => live.row({ iter: iter + 1, name: r.name, status: r.status, reason: r.reason, httpStatus: r.httpStatus, ms: r.ms });
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Running requests', cancellable: true }, async (prog, tok) => {
      tok.onCancellationRequested(() => { stopped = true; ac.abort(); });
      outer: for (const [iter, row] of data.entries()) for (const f of flat) {
        if (stopped || tok.isCancellationRequested) break outer; prog.report({ message: `${f.data.name}${data.length > 1 ? ` (#${iter + 1})` : ''}` });
        const saved = { ...c.runtime }; Object.assign(c.runtime, row);
        const out = (await prepare(c, f.path, f.data)).out; const nm = data.length > 1 ? `${f.data.name} #${iter + 1}` : f.data.name;
        if (out.skip) { rows.push({ id: f.data.id, name: nm, status: 'SKIP', reason: out.skip }); push(rows[rows.length - 1], iter); Object.keys(row).forEach((k) => (k in saved ? (c.runtime[k] = saved[k]) : delete c.runtime[k])); continue; }
        const r = await execute(c, f.path, f.data, ac.signal, row); logWire(c, r.wire, r.res); r.row.name = nm; rows.push(r.row); push(r.row, iter);
        Object.keys(row).forEach((k) => (k in saved ? (c.runtime[k] = saved[k]) : delete c.runtime[k]));
        if (stopOnFail && r.row.status !== 'PASS') break outer; if (delay) await new Promise((ok) => setTimeout(ok, delay));
      }
    });
    const s = summarize(rows); live.status(`${stopped ? 'stopped: ' : 'done: '}${s.text}`); c.out.appendLine(s.text); rows.forEach((r) => c.out.appendLine(`${r.status}  ${r.name}  ${r.reason}`)); c.out.show(true);
    const a = await vscode.window.showInformationMessage(s.text, 'Save report'); if (!a) return;
    const fmt = await vscode.window.showQuickPick(['JUnit XML', 'JSON', 'HTML']); if (!fmt) return; const f = await vscode.window.showSaveDialog({ defaultUri: U(`${root}/report.${fmt === 'JUnit XML' ? 'xml' : fmt === 'JSON' ? 'json' : 'html'}`) }); if (!f) return;
    const esc = (x: string) => x.replace(/[<>&"]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[ch]!);
    await vscode.workspace.fs.writeFile(f, Buffer.from(fmt === 'JUnit XML' ? junit(s) : fmt === 'JSON' ? JSON.stringify({ summary: s.text, rows: s.rows.map(({ results: _r, ...x }) => x) }, null, 2) : `<!doctype html><meta charset="utf-8"><title>Run report</title><h1>${esc(s.text)}</h1><table border="1">${s.rows.map((r) => `<tr><td>${r.status}</td><td>${esc(r.name)}</td><td>${esc(r.reason)}</td></tr>`).join('')}</table>`));
  });
  const writeNode = async (root: string, parent: string | undefined, n: ImportedNode) => {
    const store = c.store(root); const d = await store.newFolder(parent, n.folder.name);
    await store.saveFolder(d, { ...n.folder, order: undefined } as FolderFile);
    for (const r of n.requests) await store.newRequest(d, r.name, r);
    for (const ch of n.children) await writeNode(root, d, ch);
  };
  reg('entityApi.importPostman', async () => {
    const root = await pickRoot(); if (!root) return; const f = await vscode.window.showOpenDialog({ filters: { JSON: ['json'] }, canSelectMany: false }); if (!f) return;
    const text = Buffer.from(await vscode.workspace.fs.readFile(f[0])).toString('utf8');
    try {
      if (JSON.parse(text).values) { await c.store(root).saveEnv(importPostmanEnv(text)); void vscode.window.showInformationMessage('Environment imported. Set secret values with "Entity API: Set Secret".'); }
      else { const r = importPostmanCollection(text); await writeNode(root, undefined, r.root); void vscode.window.showInformationMessage(`Imported ${r.report.requests} requests in ${r.report.folders} folders.${r.report.unmapped.length ? ` ${r.report.unmapped.length} items not mapped (see Output).` : ''}`); r.report.unmapped.forEach((u) => c.out.appendLine(`import: ${u}`)); }
    } catch (e) { void vscode.window.showErrorMessage(`Import failed: ${(e as Error).message}`); }
    await refresh();
  });
  reg('entityApi.importCurl', async () => {
    const root = await pickRoot(); if (!root) return; const text = await vscode.window.showInputBox({ prompt: 'Paste a curl command', value: await vscode.env.clipboard.readText() }); if (!text) return;
    const p = parseCurl(text); if (p.unknown.length) c.out.appendLine(`curl import: unknown flags ${p.unknown.join(' ')}`);
    const headers = [...p.headers]; if (p.user) headers.push({ name: 'Authorization', value: `Basic ${Buffer.from(p.user).toString('base64')}`, enabled: true });
    let host = p.url; try { host = new URL(p.url).host; } catch { /* keep raw */ }
    const r = await c.store(root).newRequest(undefined, `${p.method} ${host}`, { method: p.method, url: p.url, headers, body: p.body !== undefined ? { mode: /^\s*[{[]/.test(p.body) ? 'json' : 'text', text: p.body } : p.form ? { mode: 'multipart', form: p.form } : undefined, settings: { verifyTls: !p.insecure, followRedirects: p.follow } });
    await refresh(); await open(r.path, r.data);
    if (p.unknown.length) void vscode.window.showWarningMessage(`Unknown curl flags ignored: ${p.unknown.join(' ')}`);
  });
  reg('entityApi.exportPostman', async () => {
    const root = await pickRoot(); if (!root) return; await c.reload();
    const kids = (items: Item[]): ExportKid[] => items.flatMap((i): ExportKid[] => (i.type === 'request' ? [{ type: 'request', r: i.data }] : i.type === 'folder' ? [{ type: 'folder', f: i.data, kids: kids(i.children) }] : []));
    const f = await vscode.window.showSaveDialog({ filters: { JSON: ['json'] }, defaultUri: U(`${root}/collection.postman_collection.json`) }); if (f) await vscode.workspace.fs.writeFile(f, Buffer.from(exportPostman(root.split('/').pop() ?? 'Collection', kids(c.items.get(root) ?? []))));
  });
  const move = (pos: Position) => () => { c.layout = { ...c.layout, response: pos }; c.panels.forEach((p) => p.post({ type: 'layout', layout: c.layout })); };
  reg('entityApi.responseLeft', move('left')); reg('entityApi.responseRight', move('right')); reg('entityApi.responseTop', move('top')); reg('entityApi.responseBottom', move('bottom'));
  reg('entityApi.resetLayout', () => { c.layout = DEFAULT_LAYOUT; c.panels.forEach((p) => p.post({ type: 'layout', layout: DEFAULT_LAYOUT })); });
  registerFeatures(c, reg, { refresh, pickRoot, open });
  return { _test: { ctx: c, execute, prepare, reload: refresh } };
}
export function deactivate() { cleanupThrowaway(); }
let throwDir: vscode.Uri | undefined;
function cleanupThrowaway() { if (!throwDir) return; for (const f of ['throwaway.crt.pem', 'throwaway.key.pem', 'throwaway.pfx']) { try { require('node:fs').rmSync(vscode.Uri.joinPath(throwDir, f).fsPath, { force: true }); } catch { /* already gone */ } } }
