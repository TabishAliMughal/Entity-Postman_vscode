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

const U = (p: string) => vscode.Uri.file(p);
const fsys: FileSystem = {
  async read(p) { try { return Buffer.from(await vscode.workspace.fs.readFile(U(p))).toString('utf8'); } catch { return undefined; } },
  async write(p, d) { const tmp = `${p}.${process.pid}.tmp`; await vscode.workspace.fs.writeFile(U(tmp), Buffer.from(d)); await vscode.workspace.fs.rename(U(tmp), U(p), { overwrite: true }); },
  async list(d) { return (await vscode.workspace.fs.readDirectory(U(d))).map(([name, t]) => ({ name, dir: !!(t & vscode.FileType.Directory) })); },
  mkdirs: async (d) => vscode.workspace.fs.createDirectory(U(d)),
  rename: async (a, b) => vscode.workspace.fs.rename(U(a), U(b), { overwrite: false }),
  remove: async (p) => vscode.workspace.fs.delete(U(p), { recursive: true, useTrash: true }),
};
const norm = (p: string) => p.replace(/\\/g, '/');

class Ctx {
  stores = new Map<string, ProjectStore>();
  items = new Map<string, Item[]>();
  activeEnv = new Map<string, string>();
  runtime: Record<string, string> = {};
  panels = new Map<string, Panel>();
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
  async scopes(root: string, env: EnvFile | undefined, folders: FolderFile[]): Promise<Scopes> {
    const e: Record<string, string> = {};
    for (const v of env?.variables ?? []) e[v.name] = v.secret ? ((await this.ec.secrets.get(`${root}|${env!.name}|${v.name}`)) ?? '') : v.value;
    const f: Record<string, string> = {}; for (const fo of folders) for (const v of fo.defaults?.variables ?? []) f[v.name] = v.value;
    return { runtime: this.runtime, environment: e, folder: f };
  }
}

function logWire(c: Ctx, w: { method: string; url: string; headers: [string, string][] }, r?: WireResponse) {
  c.out.appendLine(`${w.method} ${w.url}`); for (const [n, v] of w.headers) c.out.appendLine(`  ${n}: ${maskHeader(n, v)}`);
  if (r) c.out.appendLine(r.error ? `  ERR ${r.error}` : `  -> ${r.status} in ${r.timeMs} ms`);
}

async function prepare(c: Ctx, path: string, req: RequestFile) {
  const root = c.rootOf(path) ?? c.roots()[0]; const items = c.items.get(root) ?? []; const flat = flattenRequests(items).find((x) => x.path === path);
  const folders = flat?.folders ?? []; const { env } = await c.envFor(root);
  const scopes = await c.scopes(root, env, folders);
  const out = buildWire({ request: req, folders, scopes, baseUrl: env?.defaults?.baseUrl, correlationHeader: vscode.workspace.getConfiguration('entityApi').get('correlationHeader', 'X-Request-Id'), defaults: { timeoutSeconds: vscode.workspace.getConfiguration('entityApi').get('timeoutSeconds', 60) }, env: process.env });
  if (env?.defaults?.verifyTls === false && req.settings?.verifyTls === undefined) out.wire.verifyTls = false;
  return { root, out, env };
}

class Panel {
  abort?: AbortController; lastRes?: WireResponse; lastReq!: RequestFile; private p: vscode.WebviewPanel;
  constructor(private c: Ctx, public path: string, private req: RequestFile) {
    this.p = vscode.window.createWebviewPanel('entityApi.request', req.name, vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(c.ec.extensionUri, 'media')] });
    this.p.onDidDispose(() => { this.abort?.abort(); c.panels.delete(path); });
    this.p.webview.html = this.html(); this.p.webview.onDidReceiveMessage((m) => this.onMsg(m));
    this.lastReq = req;
  }
  reveal() { this.p.reveal(); }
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
      case 'ready': this.post({ type: 'init', request: this.req, layout: c.layout, shell: c.shell }); await this.refreshCurl(this.req); break;
      case 'update': await this.refreshCurl(m.request!); break;
      case 'layout': c.layout = sanitize(m.layout); break;
      case 'shell': await vscode.workspace.getConfiguration('entityApi').update('curlShell', m.shell, vscode.ConfigurationTarget.Global); await this.refreshCurl(this.lastReq); break;
      case 'save': { const root = c.rootOf(this.path)!; await c.store(root).saveRequest(this.path, m.request!); this.post({ type: 'saved', ok: true }); await c.reload(); tree.fire(); break; }
      case 'copyCurl': await vscode.env.clipboard.writeText((await this.curl(this.lastReq)).text); void vscode.window.showInformationMessage('curl copied (secrets redacted).'); break;
      case 'copyCurlRunnable': {
        const ok = await vscode.window.showWarningMessage('The runnable curl contains secret values. Copy it?', { modal: true }, 'Copy');
        if (ok) await vscode.env.clipboard.writeText((await this.curl(this.lastReq, false)).text); break;
      }
      case 'cancel': this.abort?.abort(); break;
      case 'openResponse': if (this.lastRes) await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: this.lastRes.body.toString('utf8'), language: 'json' })); break;
      case 'send': await this.doSend(m.request!); break;
    }
  }
  async doSend(req: RequestFile) {
    const c = this.c;
    if (!vscode.workspace.isTrusted) { void vscode.window.showWarningMessage('Sending is disabled in untrusted workspaces.'); return; }
    const { root, out, env } = await prepare(c, this.path, req);
    if (out.cycle) { void vscode.window.showErrorMessage(`Variable cycle: ${out.cycle.join(' -> ')}. Nothing sent.`); return; }
    if (out.missing.length) { const a = await vscode.window.showWarningMessage(`Undefined variables: ${out.missing.join(', ')}`, 'Send anyway', 'Cancel'); if (a !== 'Send anyway') return; }
    this.abort = new AbortController(); this.post({ type: 'sending', value: true });
    const cap = vscode.workspace.getConfiguration('entityApi').get('responseCapMB', 5) * 1024 * 1024;
    const res = await send(out.wire, this.abort.signal, cap); this.lastRes = res; logWire(c, out.wire, res);
    for (const x of extractVars(req.extract, res)) c.runtime[x.variable] = x.value;
    const row = evaluate(req, res, { correlationSent: out.correlationId, correlationHeader: vscode.workspace.getConfiguration('entityApi').get('correlationHeader', 'X-Request-Id') });
    const body = res.body.toString('utf8');
    await addHistory(c, { at: Date.now(), env: env?.name, request: req, status: res.status, error: res.error, ms: res.timeMs });
    this.post({ type: 'response', response: { status: res.status, statusText: res.statusText, headers: res.headers, body, size: res.body.length, timeMs: res.timeMs, truncated: res.truncated, error: res.error, pretty: /json/i.test(res.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? ''), raw: toCurl(out.wire, { shell: 'bash', redact: maskHeader }), checks: row.results?.map((r) => ({ ok: r.ok, reason: r.reason })) } });
    void root;
  }
}

async function addHistory(c: Ctx, entry: Record<string, unknown>) {
  const dir = c.ec.storageUri; if (!dir) return; const file = vscode.Uri.joinPath(dir, 'history.json');
  let list: unknown[] = []; try { list = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(file)).toString()); } catch { /* first entry */ }
  list.unshift(entry); list.length = Math.min(list.length, vscode.workspace.getConfiguration('entityApi').get('historyLimit', 500));
  await vscode.workspace.fs.createDirectory(dir); await vscode.workspace.fs.writeFile(file, Buffer.from(JSON.stringify(list)));
}

const tree = new vscode.EventEmitter<void>();
type Node = { root: string; item?: Item } | { root: string; header: true };
class TreeProv implements vscode.TreeDataProvider<Node> {
  onDidChangeTreeData = tree.event;
  constructor(private c: Ctx) {}
  getTreeItem(n: Node): vscode.TreeItem {
    if ('header' in n) { const t = new vscode.TreeItem(n.root.split('/').pop() ?? n.root, vscode.TreeItemCollapsibleState.Expanded); t.contextValue = 'root'; return t; }
    const i = n.item!;
    if (i.type === 'folder') { const t = new vscode.TreeItem(i.data.name, vscode.TreeItemCollapsibleState.Collapsed); t.contextValue = 'folder'; t.iconPath = new vscode.ThemeIcon('folder'); return t; }
    if (i.type === 'broken') { const t = new vscode.TreeItem(i.path.split('/').pop()!, vscode.TreeItemCollapsibleState.None); t.description = i.reason; t.iconPath = new vscode.ThemeIcon('warning'); t.contextValue = 'broken'; return t; }
    const t = new vscode.TreeItem(`${i.data.method}  ${i.data.name}`, vscode.TreeItemCollapsibleState.None); t.contextValue = 'request'; t.tooltip = i.data.url; t.command = { command: 'entityApi.openRequest', title: 'Open', arguments: [n] }; return t;
  }
  getChildren(n?: Node): Node[] {
    const roots = this.c.roots();
    if (!n) return roots.length === 1 ? (this.c.items.get(roots[0]) ?? []).map((item) => ({ root: roots[0], item })) : roots.map((root) => ({ root, header: true as const }));
    if ('header' in n) return (this.c.items.get(n.root) ?? []).map((item) => ({ root: n.root, item }));
    return n.item?.type === 'folder' ? n.item.children.map((item) => ({ root: n.root, item })) : [];
  }
}

export async function activate(ec: vscode.ExtensionContext) {
  const c = new Ctx(ec); await c.reload();
  const prov = new TreeProv(c); const view = vscode.window.createTreeView('entityApi.tree', { treeDataProvider: prov, dragAndDropController: undefined });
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
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Running requests', cancellable: true }, async (prog, tok) => {
      const ac = new AbortController(); tok.onCancellationRequested(() => ac.abort());
      for (const f of flat) {
        if (tok.isCancellationRequested) break; prog.report({ message: f.data.name });
        const { out } = await prepare(c, f.path, f.data);
        if (out.skip) { rows.push({ id: f.data.id, name: f.data.name, status: 'SKIP', reason: out.skip }); continue; }
        const res = await send(out.wire, ac.signal); logWire(c, out.wire, res);
        for (const x of extractVars(f.data.extract, res)) c.runtime[x.variable] = x.value;
        rows.push(evaluate(f.data, res, { correlationSent: out.correlationId }));
      }
    });
    const s = summarize(rows); c.out.appendLine(s.text); rows.forEach((r) => c.out.appendLine(`${r.status}  ${r.name}  ${r.reason}`)); c.out.show(true);
    const a = await vscode.window.showInformationMessage(s.text, 'Save JUnit report'); if (a) { const f = await vscode.window.showSaveDialog({ filters: { XML: ['xml'] }, defaultUri: U(`${root}/report.xml`) }); if (f) await vscode.workspace.fs.writeFile(f, Buffer.from(junit(s))); }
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
  return { _test: { ctx: c } };
}
export function deactivate() {}
