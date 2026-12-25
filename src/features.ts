import * as vscode from 'vscode';
import * as http from 'node:http';
import * as https from 'node:https';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { execFile } from 'node:child_process';
import type { Ctx } from './extension';
import { prepare, execute, approveHost, fsys, norm, tree, historyChanged, type Prepared } from './extension';
import { flattenRequests, type Item } from './core/store';
import { uuid } from './core/util';
import { generate, TARGETS, shellScript, type Target } from './core/codegen';
import { toCurl, maskHeader } from './core/curl';
import { redactor } from './core/redact';
import { importAny, importOpenApi, exportOpenApi, exportHar, exportHttpFile, importPostmanV3, importBruno, syncOpenApi, detect } from './core/importers';
import { importPostmanEnv, type ImportedNode } from './core/postman';
import { startMock, startWebhook, loadTest, k6Script, type Mock, type Webhook } from './core/servers';
import { INTROSPECTION, parseIntrospection } from './core/graphql';
import { snapshotDiff, docsHtml, docsMarkdown, trpcBatchUrl } from './core/misc';
import { throwawayCert } from './core/certgen';
import { removeCookie } from './core/cookies';
import { send } from './core/send';
import { detectCurl } from './core/syscurl';
import { LogPanel, type LogEntry } from './logPanel';
import { checkParam, requestFromRoute, type CatalogRoute } from './core/catalog';
import { complete, varAt, type VarInfo } from './core/complete';
import { connectWs, type WsHandle } from './protocols/ws';
import type { FolderFile, RequestFile } from './core/types';
import { SCHEMA_VERSION } from './core/types';

type Node = { root: string; item?: Item; header?: true };
interface H { refresh(): Promise<void>; pickRoot(): Promise<string | undefined>; open(path: string, d: RequestFile): Promise<void> }
const U = (p: string) => vscode.Uri.file(p);
// Heavy protocol chunks are separate bundles loaded on first use (FR-122).
const lazy = <T>(file: string): T => require(path.join(__dirname, file)) as T;
type Hist = { at: number; env?: string; from?: string; pinned?: boolean; request: RequestFile; status: number; ms: number; response?: { headers: string[][]; body: string } };

export function registerFeatures(c: Ctx, reg: (id: string, fn: (...a: never[]) => unknown) => void, h: H) {
  let sseClose: (() => void) | undefined; let mock: Mock | undefined; let hook: Webhook | undefined; let ws: WsHandle | undefined;
  const mkLog = (title: string, o: { onSend?: (t: string) => void; sendHint?: string; clean?: (t: string) => string } = {}) => new LogPanel(c.ec.extensionUri, { title, mode: 'log', ...o });
  const lineEntry = (l: string): LogEntry => (l.startsWith('<- ') ? { dir: 'in', text: l.slice(3) } : l.startsWith('-> ') ? { dir: 'out', text: l.slice(3) } : /^(ERR|error)/i.test(l) ? { dir: 'error', text: l } : { dir: 'info', text: l });
  let wsLog: LogPanel | undefined;
  const wsOut = vscode.window.createOutputChannel('Entity API: WebSocket'); const protoOut = vscode.window.createOutputChannel('Entity API: Protocols');
  c.ec.subscriptions.push(wsOut, protoOut, { dispose: () => { void mock?.stop(); void hook?.stop(); ws?.close(); } });
  const reqOf = async (n?: Node): Promise<{ path: string; data: RequestFile } | undefined> => {
    if (n?.item?.type === 'request') return { path: n.item.path, data: n.item.data };
    const p = c.active ?? [...c.panels.values()][0]; if (p) return { path: p.path, data: p.lastReq };
    const root = await h.pickRoot(); if (!root) return; await c.reload();
    const pick = await vscode.window.showQuickPick(flattenRequests(c.items.get(root) ?? []).map((x) => ({ label: x.data.name, description: x.data.method, x })), { placeHolder: 'Request' });
    return pick && { path: pick.x.path, data: pick.x.data };
  };
  // Workspace Trust and host binding for the senders that do not go through execute() (FR-116, FR-034)
  const untrusted = () => { if (vscode.workspace.isTrusted) return false; void vscode.window.showWarningMessage('Sending is disabled in untrusted workspaces.'); return true; };
  const approved = async (p: Prepared) => { if (await approveHost(c, p)) return true; void vscode.window.showInformationMessage('Nothing sent: host not approved.'); return false; };
  const show = async (content: string, language: string) => vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content, language }));
  const readHistory = async (): Promise<Hist[]> => { if (!c.ec.storageUri) return []; try { return JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(c.ec.storageUri, 'history.json'))).toString()); } catch { return []; } };

  reg('entityApi.codegen', async (n?: Node) => {
    const r = await reqOf(n); if (!r) return; const t = await vscode.window.showQuickPick(TARGETS, { placeHolder: 'Language' }); if (!t) return;
    const p = await prepare(c, r.path, r.data); const reveal = await vscode.window.showQuickPick(['Redacted (default)', 'Reveal secrets'], { placeHolder: 'Secrets' });
    await show(generate(t as Target, p.out.wire, reveal === 'Reveal secrets' ? undefined : maskHeader), t === 'fetch' || t === 'node' ? 'javascript' : t);
  });
  reg('entityApi.exportScript', async (n?: Node) => {
    const root = n?.root ?? (await h.pickRoot()); if (!root) return; await c.reload(); const items = n?.item?.type === 'folder' ? n.item.children : c.items.get(root) ?? [];
    const sh = await vscode.window.showQuickPick(['bash', 'powershell'], { placeHolder: 'Script type' }); if (!sh) return;
    const list = await Promise.all(flattenRequests(items).map(async (x) => ({ name: x.data.name, wire: (await prepare(c, x.path, x.data)).out.wire })));
    const envName = (nm: string) => (sh === 'bash' ? '$' : '$env:') + nm.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    await show(shellScript(list, sh as 'bash' | 'powershell', (w) => toCurl(w, { shell: sh === 'bash' ? 'bash' : 'powershell', redact: (nm, v) => (maskHeader(nm, v) !== v ? envName(nm) : v) })), sh === 'bash' ? 'shellscript' : 'powershell');
  });

  const writeNode = async (root: string, parent: string | undefined, n: ImportedNode) => {
    const s = c.store(root); const d = await s.newFolder(parent, n.folder.name); await s.saveFolder(d, { ...n.folder, order: undefined } as FolderFile);
    for (const r of n.requests) await s.newRequest(d, r.name, r); for (const ch of n.children) await writeNode(root, d, ch);
  };
  const readText = async (u: vscode.Uri) => Buffer.from(await vscode.workspace.fs.readFile(u)).toString('utf8');
  reg('entityApi.importAny', async () => {
    const root = await h.pickRoot(); if (!root) return;
    const f = await vscode.window.showOpenDialog({ canSelectMany: true, filters: { 'API files': ['json', 'yaml', 'yml', 'har', 'http', 'rest', 'wsdl', 'xml', 'bru'] } }); if (!f) return;
    try {
      const names = f.map((x) => x.fsPath.split(/[\\/]/).pop()!); let res; let kind: string;
      if (f.every((x) => x.fsPath.endsWith('.bru'))) { kind = 'bruno'; res = importBruno(await Promise.all(f.map(async (x, i) => ({ name: names[i], text: await readText(x) })))); }
      else {
        const text = await readText(f[0]);
        if (/\.ya?ml$/.test(f[0].fsPath) && /\$kind:\s*http-request/.test(text)) { kind = 'postman-v3'; res = importPostmanV3(await Promise.all(f.map(async (x, i) => ({ path: names[i], text: await readText(x) })))); }
        else if (detect(text) === 'unknown' && /"values"\s*:/.test(text)) { await c.store(root).saveEnv(importPostmanEnv(text)); await h.refresh(); return void vscode.window.showInformationMessage('Environment imported. Set secret values with "Entity API: Set Secret Variable".'); }
        else {
          kind = detect(text); res = importAny(text);
          if (kind === 'openapi') { const o = importOpenApi(text); await c.store(root).ensure(); await fsys.mkdirs(`${c.store(root).base}/catalogs`); await fsys.write(`${c.store(root).base}/catalogs/${o.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.catalog.json`, JSON.stringify({ schemaVersion: SCHEMA_VERSION, kind: 'catalog', name: o.name, baseUrl: o.baseUrl, routes: o.catalog }, null, 2)); }
        }
      }
      await writeNode(root, undefined, res.root); res.report.unmapped.forEach((u) => c.out.appendLine(`import: ${u}`));
      void vscode.window.showInformationMessage(`Imported ${res.report.requests} requests (${kind}).${res.report.unmapped.length ? ` ${res.report.unmapped.length} items not mapped, see Output.` : ''}`);
    } catch (e) { void vscode.window.showErrorMessage(`Import failed: ${(e as Error).message}`); }
    await h.refresh();
  });
  const allReqs = async (root: string) => { await c.reload(); return flattenRequests(c.items.get(root) ?? []).map((x) => x.data); };
  reg('entityApi.exportOpenApi', async () => { const root = await h.pickRoot(); if (root) await show(exportOpenApi(root.split('/').pop() ?? 'API', await allReqs(root)), 'json'); });
  reg('entityApi.exportHttp', async () => { const root = await h.pickRoot(); if (root) await show(exportHttpFile(await allReqs(root)), 'http'); });
  reg('entityApi.exportHar', async () => {
    const hist = await readHistory();
    await show(exportHar(hist.filter((x) => x.request).map((x) => ({ name: x.request.name, method: x.request.method, url: x.request.url, headers: (x.request.headers ?? []).map((k) => [k.name, maskHeader(k.name, k.value)] as [string, string]), status: x.status, resBody: x.response?.body }))), 'json');
  });
  reg('entityApi.exportDocs', async () => {
    const root = await h.pickRoot(); if (!root) return; await c.reload(); const fmt = await vscode.window.showQuickPick(['html', 'markdown']); if (!fmt) return;
    const ex = (r: RequestFile) => ({ name: r.name, method: r.method, url: r.url, description: r.description, example: r.examples?.[0]?.body });
    const items = c.items.get(root) ?? []; const top = items.filter((i) => i.type === 'request').map((i) => ex((i as { data: RequestFile }).data));
    const t = [...(top.length ? [{ name: 'Requests', requests: top }] : []), ...items.flatMap((i) => (i.type === 'folder' ? [{ name: i.data.name, description: i.data.description, requests: flattenRequests(i.children).map((x) => ex(x.data)) }] : []))];
    const f = await vscode.window.showSaveDialog({ defaultUri: U(`${root}/api-docs.${fmt === 'html' ? 'html' : 'md'}`) }); if (f) await vscode.workspace.fs.writeFile(f, Buffer.from(fmt === 'html' ? docsHtml(root.split('/').pop()!, t) : docsMarkdown(root.split('/').pop()!, t)));
  });
  reg('entityApi.syncOpenApi', async () => {
    const root = await h.pickRoot(); if (!root) return; const f = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { OpenAPI: ['json', 'yaml', 'yml'] } }); if (!f) return;
    const inc = importOpenApi(await readText(f[0])); await c.reload(); const flat = flattenRequests(c.items.get(root) ?? []); const incAll = [...inc.root.requests, ...inc.root.children.flatMap((x) => x.requests)];
    const r = syncOpenApi(flat.map((x) => x.data), incAll);
    for (const u of r.updated) { const hit = flat.find((x) => x.data.id === u.id); if (hit) await c.store(root).saveRequest(hit.path, u); }
    if (r.added.length) await writeNode(root, undefined, { type: 'folder', folder: { schemaVersion: 1, kind: 'folder', id: 'new', name: 'New operations' }, children: [], requests: r.added });
    await h.refresh(); void vscode.window.showInformationMessage(`OpenAPI sync: ${r.updated.length} updated, ${r.added.length} added, ${r.removed.length} no longer in the spec${r.removed.length ? ` (${r.removed.join(', ')})` : ''}.`);
  });

  reg('entityApi.curlFeatures', async () => { const f = await detectCurl(); void vscode.window.showInformationMessage(f ? `System curl ${f.version}: HTTP/3 ${f.http3 ? 'yes' : 'no'}, Kerberos/SPNEGO ${f.spnego ? 'yes' : 'no'}, HTTP/2 ${f.http2 ? 'yes' : 'no'}, Unix sockets ${f.unixSocket ? 'yes' : 'no'}` : 'No system curl found.'); });
  reg('entityApi.baseUrl', async () => {
    const v = await vscode.window.showInputBox({ prompt: 'Base URL override for this session (empty clears)', value: c.baseOverride ?? '' }); c.baseOverride = v ? v.replace(/\/+$/, '') : undefined;
    void vscode.window.setStatusBarMessage(c.baseOverride ? `Base URL override: ${c.baseOverride}` : 'Base URL override cleared', 3000); c.panels.forEach((p) => void p.refreshCurl(p.lastReq));
  });
  reg('entityApi.externalSecret', async () => {
    const user = vscode.workspace.getConfiguration('entityApi').inspect<string[]>('secretCommand')?.globalValue;
    if (!user?.length) return void vscode.window.showWarningMessage('Set entityApi.secretCommand in your user settings (workspace settings are refused).');
    execFile(user[0], user.slice(1), { timeout: 10000 }, (e, out) => { if (e) return void vscode.window.showErrorMessage(`Secret command failed: ${e.message}`); c.extSecret = c.runtime['external_secret'] = out.trim(); void vscode.window.showInformationMessage('Secret loaded for this session as {{external_secret}} (not stored).'); });
  });
  reg('entityApi.throwawayCert', async () => {
    const root = await h.pickRoot(); if (!root) return; const t = throwawayCert(); const dir = c.ec.storageUri ?? c.ec.globalStorageUri; await vscode.workspace.fs.createDirectory(dir);
    const asPfx = (await vscode.window.showQuickPick(['PEM certificate and key', 'PFX (.pfx, no passphrase)'], { placeHolder: 'Format' })) === 'PFX (.pfx, no passphrase)';
    const cert = vscode.Uri.joinPath(dir, 'throwaway.crt.pem'); const key = vscode.Uri.joinPath(dir, 'throwaway.key.pem'); const pfx = vscode.Uri.joinPath(dir, 'throwaway.pfx');
    if (asPfx) await vscode.workspace.fs.writeFile(pfx, t.pfx); else { await vscode.workspace.fs.writeFile(cert, Buffer.from(t.certPem)); await vscode.workspace.fs.writeFile(key, Buffer.from(t.keyPem)); }
    const f = `${c.store(root).base}/certs.json`; const list = (JSON.parse((await fsys.read(f)) ?? '[]') as { name: string }[]).filter((x) => x.name !== 'throwaway');
    await c.store(root).ensure(); await fsys.write(f, JSON.stringify([...list, asPfx ? { name: 'throwaway', pfx: norm(pfx.fsPath) } : { name: 'throwaway', cert: norm(cert.fsPath), key: norm(key.fsPath) }], null, 2));
    void vscode.window.showInformationMessage('Throwaway certificate (valid 30 days) ready as certificate "throwaway". The files are deleted when VS Code closes or starts next.');
  });
  reg('entityApi.setCertSecret', async () => {
    const root = await h.pickRoot(); if (!root) return; const name = await vscode.window.showInputBox({ prompt: 'Certificate name from certs.json' }); if (!name) return;
    const pw = await vscode.window.showInputBox({ prompt: 'Passphrase', password: true }); if (pw !== undefined) await c.ec.secrets.store(`${root}|cert|${name}`, pw);
  });
  reg('entityApi.cookies', async () => {
    const root = await h.pickRoot(); if (!root) return; const { env } = await c.envFor(root); const jar = await c.jar(root, env?.name); if (!jar.length) return void vscode.window.showInformationMessage('Cookie jar is empty.');
    const pick = await vscode.window.showQuickPick([{ label: '$(trash) Clear all', k: undefined }, ...jar.map((k) => ({ label: k.name, description: `${k.domain}${k.path}`, detail: k.value.replace(/./g, (ch, i) => (i < 4 ? ch : '*')), k }))], { placeHolder: 'Select a cookie to delete' });
    if (pick) await c.setJar(root, env?.name, pick.k ? removeCookie(jar, pick.k.name, pick.k.domain) : []);
  });
  let histFilter = '';
  const matches = (x: Hist) => !histFilter || [x.request?.name, x.request?.method, x.request?.url, String(x.status), x.env].some((v) => String(v ?? '').toLowerCase().includes(histFilter));
  const saveHistory = async (list: Hist[]) => { if (c.ec.storageUri) await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(c.ec.storageUri, 'history.json'), Buffer.from(JSON.stringify(list))); historyChanged.fire(); };
  reg('entityApi.historyFilter', async () => { const v = await vscode.window.showInputBox({ prompt: 'Search history by name, method, URL, status or environment (empty clears)', value: histFilter }); if (v !== undefined) { histFilter = v.toLowerCase(); historyChanged.fire(); } });
  reg('entityApi.historyPin', async (i?: number) => { const list = await readHistory(); const e = list[i ?? -1]; if (!e) return; e.pinned = !e.pinned; await saveHistory(list); });
  const histView = vscode.window.createTreeView<number>('entityApi.history', {
    canSelectMany: true, treeDataProvider: {
      onDidChangeTreeData: historyChanged.event,
      getChildren: async (n) => (n === undefined ? (await readHistory()).flatMap((x, i) => (matches(x) ? [i] : [])) : []),
      getTreeItem: async (i) => { const x = (await readHistory())[i]; const t = new vscode.TreeItem(`${x.request?.method} ${x.request?.name}`); t.id = `${x.at}:${i}`; t.description = `${x.status || 'ERR'}  ${x.ms} ms  ${new Date(x.at).toLocaleString()}`; t.tooltip = `${x.request?.url}${x.env ? `\nenvironment ${x.env}` : ''}`; t.contextValue = x.pinned ? 'hist.pinned' : 'hist'; t.iconPath = new vscode.ThemeIcon(x.pinned ? 'pinned' : x.status >= 200 && x.status < 400 ? 'pass' : 'error'); t.command = { command: 'entityApi.historyOpen', title: 'Open response', arguments: [i] }; return t; },
    },
  }); c.ec.subscriptions.push(histView);
  const fmtHist = (x: Hist) => `${x.status}\n${(x.response?.headers ?? []).map((k) => k.join(': ')).join('\n')}\n\n${x.response?.body ?? ''}`;
  reg('entityApi.historyOpen', async (i: number) => { const x = (await readHistory())[i]; if (x) await show(fmtHist(x), 'plaintext'); });
  reg('entityApi.historyRestore', async (i?: number) => {
    const hist = await readHistory(); const e = hist[i ?? (await vscode.window.showQuickPick(hist.map((x, k) => ({ label: `${x.request?.method} ${x.request?.name}`, description: `${x.status || 'ERR'} ${x.ms} ms`, k })), { placeHolder: 'Restore as a request' }))?.k ?? -1]; if (!e) return;
    const root = (e.from && c.rootOf(e.from)) || (await h.pickRoot()); if (!root) return;
    // same folder as the original, so inherited headers, auth, variables and scripts apply again (FR-094)
    const dir = e.from && flattenRequests(c.items.get(root) ?? []).find((x) => x.path === e.from)?.folders.length ? e.from.slice(0, e.from.lastIndexOf('/')) : undefined;
    const r = await c.store(root).newRequest(dir, `${e.request.name} (history)`, { ...e.request, id: uuid(), name: `${e.request.name} (history)`, order: undefined } as Partial<RequestFile>);
    if (e.env && (await c.store(root).loadEnvs()).some((x) => x.env.name === e.env)) { await c.ec.workspaceState.update(`env:${root}`, e.env); c.activeEnv.set(root, e.env); }
    await h.refresh(); await h.open(r.path, r.data);
  });
  reg('entityApi.history', async () => { await vscode.commands.executeCommand('entityApi.history.focus'); });
  reg('entityApi.clearHistory', async () => { await saveHistory((await readHistory()).filter((x) => x.pinned)); });
  reg('entityApi.compareHistory', async (_first?: number, sel?: number[]) => {
    const hist = await readHistory(); let two = sel && sel.length === 2 ? sel : histView.selection.length === 2 ? [...histView.selection] : undefined;
    if (!two) { const items = hist.map((x, i) => ({ label: `${x.request?.name} ${x.status}`, description: new Date(x.at).toLocaleString(), i })); const a = await vscode.window.showQuickPick(items, { placeHolder: 'First response (or select two in the History view)' }); const b = a && (await vscode.window.showQuickPick(items, { placeHolder: 'Second response' })); if (!a || !b) return; two = [a.i, b.i]; }
    if (fmtHist(hist[two[0]]) === fmtHist(hist[two[1]])) return void vscode.window.showInformationMessage('No differences.');
    const d1 = await vscode.workspace.openTextDocument({ content: fmtHist(hist[two[0]]) }); const d2 = await vscode.workspace.openTextDocument({ content: fmtHist(hist[two[1]]) }); await vscode.commands.executeCommand('vscode.diff', d1.uri, d2.uri, 'Response comparison');
  });
  const jsonSel: vscode.DocumentSelector = [{ language: 'json', pattern: '**/.entity/postman/**' }, { language: 'jsonc', pattern: '**/.entity/postman/**' }, { pattern: '**/*.http' }];
  const rootFor = (d: vscode.TextDocument) => c.rootOf(norm(d.uri.fsPath)) ?? c.roots()[0];
  c.ec.subscriptions.push(
    vscode.languages.registerCompletionItemProvider(jsonSel, { async provideCompletionItems(d, pos) {
      const line = d.lineAt(pos.line).text; const r = complete(line, pos.character, await c.varInfos(rootFor(d))); if (!r) return undefined;
      const range = new vscode.Range(pos.line, r.from, pos.line, pos.character); return r.items.map((v) => { const it = new vscode.CompletionItem(v.name, vscode.CompletionItemKind.Variable); it.detail = v.scope; it.documentation = v.preview; it.range = range; it.insertText = `${v.name}}}`; return it; });
    } }, '{'),
    vscode.languages.registerHoverProvider(jsonSel, { async provideHover(d, pos) {
      const n = varAt(d.lineAt(pos.line).text, pos.character); if (!n) return undefined; const v = (await c.varInfos(rootFor(d))).find((x) => x.name === n);
      return new vscode.Hover(v ? new vscode.MarkdownString(`**${v.name}** (${v.scope})\n\n\`${v.preview.replace(/`/g, "'")}\``) : new vscode.MarkdownString(`**${n}** is not defined in the active environment`));
    } }),
  );
  reg('entityApi.newFromCatalog', async () => {
    const root = await h.pickRoot(); if (!root) return; const dir = `${c.store(root).base}/catalogs`; const files = (await fsys.list(dir).catch(() => [])).filter((e) => e.name.endsWith('.catalog.json'));
    if (!files.length) return void vscode.window.showInformationMessage('No catalog yet. Import an OpenAPI or Swagger file first.');
    const routes: { label: string; description: string; r: CatalogRoute }[] = []; for (const f of files) { const cat = JSON.parse((await fsys.read(`${dir}/${f.name}`)) ?? '{}') as { routes?: CatalogRoute[] }; for (const r of cat.routes ?? []) routes.push({ label: `${r.method} ${r.path}`, description: r.name, r }); }
    const pick = await vscode.window.showQuickPick(routes, { placeHolder: 'Operation', matchOnDescription: true }); if (!pick) return; const values: Record<string, string> = {};
    const optional = pick.r.params.filter((p) => !p.required); const chosen = optional.length ? await vscode.window.showQuickPick(optional.map((p) => ({ label: p.name, description: `${p.in}, ${p.type}`, picked: false, p })), { canPickMany: true, placeHolder: 'Optional parameters to include' }) : [];
    if (!chosen) return;
    for (const p of [...pick.r.params.filter((x) => x.required), ...chosen.map((x) => x.p)]) {
      const v = p.enum?.length ? await vscode.window.showQuickPick(p.enum.map(String), { placeHolder: `${p.name} (${p.in})` }) : await vscode.window.showInputBox({ prompt: `${p.name} (${p.in}, ${p.type}${p.required ? ', required' : ''})`, value: p.example === undefined ? '' : String(p.example), validateInput: (x) => checkParam(p, x) });
      if (v === undefined) return; values[p.name] = v;
    }
    const r = await c.store(root).newRequest(undefined, pick.r.name, requestFromRoute(pick.r, values)); await h.refresh(); await h.open(r.path, r.data);
  });
  reg('entityApi.saveExample', async () => {
    const p = [...c.panels.values()].find((x) => x.lastRes); if (!p?.lastRes) return void vscode.window.showInformationMessage('Send the request first.');
    const res = p.lastRes; const name = await vscode.window.showInputBox({ prompt: 'Example name', value: String(res.status) }); if (!name) return;
    const known = redactor(await c.secretsOf(c.rootOf(p.path)!, (await c.envFor(c.rootOf(p.path)!)).env)).text;
    const redact = (s: string) => known(s).replace(/("(?:[^"]*(?:token|secret|password|authorization)[^"]*)"\s*:\s*)"[^"]*"/gi, '$1"<redacted>"');
    const req = p.lastReq; req.examples = [...(req.examples ?? []), { name, status: res.status, headers: res.headers.filter(([k]) => !/^(set-cookie|authorization)$/i.test(k)).map(([n, v]) => ({ name: n, value: known(v) })), body: redact(res.body.toString('utf8').slice(0, 1048576)) }];
    await c.store(c.rootOf(p.path)!).saveRequest(p.path, req); p.post({ type: 'examples', examples: req.examples }); void vscode.window.showInformationMessage('Example saved (secret-looking values redacted).');
  });
  reg('entityApi.snapshot', async (n?: Node) => {
    if (untrusted()) return; const r = await reqOf(n); if (!r) return; const ex = r.data.examples?.[0]; if (!ex) return void vscode.window.showWarningMessage('Save an example first (Entity API: Save Response as Example).');
    const x = await execute(c, r.path, r.data); const d = snapshotDiff(ex, x.res, (r.data as { snapshotIgnore?: string[] }).snapshotIgnore ?? []);
    if (!d.length) return void vscode.window.showInformationMessage('Snapshot matches.');
    if ((await vscode.window.showWarningMessage(`Snapshot differs:\n${d.slice(0, 5).join('\n')}`, { modal: true }, 'Update snapshot')) === 'Update snapshot') { r.data.examples = [{ ...ex, status: x.res.status, body: x.res.body.toString('utf8') }, ...(r.data.examples ?? []).slice(1)]; await c.store(c.rootOf(r.path)!).saveRequest(r.path, r.data); }
  });

  reg('entityApi.mockStart', async () => {
    if (mock) return void vscode.window.showInformationMessage(`Mock already running on 127.0.0.1:${mock.port}`); const root = await h.pickRoot(); if (!root) return;
    const port = await vscode.window.showInputBox({ prompt: 'Port (empty = random)', validateInput: (v) => (v && !/^\d+$/.test(v) ? 'digits only' : undefined) });
    try { mock = await startMock(await allReqs(root), { port: port ? Number(port) : 0 }); void vscode.window.showInformationMessage(`Mock server on http://127.0.0.1:${mock.port} (saved examples)`); } catch (e) { void vscode.window.showErrorMessage((e as Error).message); }
  });
  reg('entityApi.mockStop', async () => { await mock?.stop(); mock?.log.forEach((l) => protoOut.appendLine(`mock ${l.method} ${l.url} -> ${l.matched ?? '404'}`)); mock = undefined; });
  reg('entityApi.webhookStart', async () => {
    if (hook) return void vscode.window.showInformationMessage(`Listener on 127.0.0.1:${hook.port}`); const port = await vscode.window.showInputBox({ prompt: 'Port (empty = random)' });
    try { hook = await startWebhook({ port: port ? Number(port) : 0 }); void vscode.window.showInformationMessage(`Webhook listener on http://127.0.0.1:${hook.port}`); } catch (e) { void vscode.window.showErrorMessage((e as Error).message); }
  });
  reg('entityApi.webhookStop', async () => { await hook?.stop(); hook?.log.forEach((l) => protoOut.appendLine(`webhook ${l.method} ${l.url} ${l.body.slice(0, 200)}`)); protoOut.show(true); hook = undefined; });
  reg('entityApi.loadTest', async (n?: Node) => {
    if (untrusted()) return; const r = await reqOf(n); if (!r) return; const p = await prepare(c, r.path, r.data); if (!(await approved(p))) return; const host = new URL(p.out.wire.url).hostname; const local = ['localhost', '127.0.0.1', '::1'].includes(host);
    if (!local && (await vscode.window.showWarningMessage(`Run a load test against ${host}? This sends many requests to a non-local host.`, { modal: true }, 'Run')) !== 'Run') return;
    const vus = Number(await vscode.window.showInputBox({ prompt: 'Virtual users (max 200)', value: '10' })); const dur = Number(await vscode.window.showInputBox({ prompt: 'Duration seconds', value: '10' })); if (!vus || !dur) return;
    const ac = new AbortController();
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Load test', cancellable: true }, async (_p, tok) => {
      tok.onCancellationRequested(() => ac.abort()); const res = await loadTest(async () => { const x = await send(p.out.wire, ac.signal); return { status: x.status, error: x.error }; }, { vus, durationMs: dur * 1000, signal: ac.signal });
      protoOut.appendLine(`load: ${res.total} requests, ${res.rps.toFixed(1)} rps, p50 ${res.p50} ms, p95 ${res.p95} ms, p99 ${res.p99} ms, errors ${(res.errorRate * 100).toFixed(1)}%`); protoOut.show(true);
    });
    if ((await vscode.window.showInformationMessage('Export as k6 script?', 'Export')) === 'Export') await show(k6Script(p.out.wire.method, p.out.wire.url, p.out.wire.headers.map(([a, b]) => [a, maskHeader(a, b)] as [string, string]), p.out.wire.body?.toString(), vus, `${dur}s`), 'javascript');
  });

  reg('entityApi.graphqlIntrospect', async (n?: Node) => {
    if (untrusted()) return; const r = await reqOf(n); if (!r) return; const x = await execute(c, r.path, { ...r.data, method: 'POST', body: { mode: 'graphql', query: INTROSPECTION } });
    try {
      const s = parseIntrospection(x.res.body.toString()); const cache = c.ec.storageUri; if (cache) { await vscode.workspace.fs.createDirectory(cache); await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(cache, `schema-${r.data.id}.json`), Buffer.from(x.res.body)); }
      await show([...s.types.values()].filter((t) => !t.name.startsWith('__') && t.fields?.length).map((t) => `type ${t.name} {\n${t.fields!.map((f) => `  ${f.name}`).join('\n')}\n}`).join('\n\n'), 'graphql');
    } catch (e) { void vscode.window.showErrorMessage((e as Error).message); }
  });
  reg('entityApi.wsConnect', async (n?: Node) => {
    const r = await reqOf(n); if (!r) return; if (untrusted()) return; const p = await prepare(c, r.path, r.data); if (!(await approved(p))) return; ws?.close(); wsLog?.dispose();
    const lg = mkLog(`WebSocket: ${r.data.name}`, { clean: redactor(p.secrets).text, sendHint: 'Message (prefix hex: for binary), Enter to send', onSend: (t) => { if (!ws) return lg.add({ dir: 'error', text: 'not connected' }); if (t.startsWith('hex:')) ws.send(Buffer.from(t.slice(4), 'hex'), true); else ws.send(t); } }); wsLog = lg;
    try { ws = await connectWs(p.out.wire.url.replace(/^http/, 'ws'), { headers: Object.fromEntries(p.out.wire.headers.filter(([k]) => !/^(content-|host|x-request-id)/i.test(k))), rejectUnauthorized: p.out.wire.verifyTls }, (m) => lg.add({ dir: m.dir === 'in' ? 'in' : m.dir === 'out' ? 'out' : 'info', text: `${m.binary ? '[binary] ' : ''}${m.data}`, at: m.at })); lg.add({ dir: 'info', text: 'connected' }); lg.onClose = () => { ws?.close(1000); ws = undefined; }; }
    catch (e) { lg.add({ dir: 'error', text: `WebSocket: ${(e as Error).message}` }); }
  });
  reg('entityApi.wsSend', async () => { if (!ws || !wsLog) return void vscode.window.showWarningMessage('Connect first.'); wsLog.reveal(); });
  reg('entityApi.wsClose', async () => { ws?.close(1000); ws = undefined; wsLog?.add({ dir: 'info', text: 'closed by you' }); });
  reg('entityApi.sse', async (n?: Node) => {
    if (untrusted()) return; const r = await reqOf(n); if (!r) return; const p = await prepare(c, r.path, r.data); if (!(await approved(p))) return; const u = new URL(p.out.wire.url); const lg = mkLog(`SSE: ${r.data.name}`, { clean: redactor(p.secrets).text }); const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method: p.out.wire.method, headers: Object.fromEntries([...p.out.wire.headers, ['Accept', 'text/event-stream']]), rejectUnauthorized: p.out.wire.verifyTls, ...p.out.wire.tls }, (res) => {
      lg.add({ dir: 'info', text: `HTTP ${res.statusCode}` }); res.setEncoding('utf8'); let buf = '';
      // past the response cap the whole stream continues in a file, not in the panel (FR-066)
      const cap = vscode.workspace.getConfiguration('entityApi').get('responseCapMB', 5) * 1024 * 1024; const clean = redactor(p.secrets).text; let size = 0; let spill: string | undefined; const seen: string[] = [];
      res.on('data', (d: string) => {
        size += Buffer.byteLength(d);
        if (spill) return fs.appendFileSync(spill, clean(d));
        seen.push(d);
        if (size > cap) { const dir = (c.ec.storageUri ?? c.ec.globalStorageUri).fsPath; fs.mkdirSync(dir, { recursive: true }); spill = path.join(dir, `stream-${Date.now()}.log`); fs.writeFileSync(spill, clean(seen.join(''))); seen.length = 0; return lg.add({ dir: 'info', text: `over ${cap / 1048576} MB: the stream continues in ${spill}` }); }
        buf += d; let i: number; while ((i = buf.search(/\r?\n\r?\n/)) >= 0) { const block = buf.slice(0, i); buf = buf.slice(i).replace(/^\r?\n\r?\n/, ''); lg.add(sseEntry(block)); } });
      res.on('end', () => lg.add({ dir: 'info', text: 'stream ended' }));
    });
    req.on('error', (e) => lg.add({ dir: 'error', text: e.message })); req.end(); sseClose = () => { req.destroy(); lg.dispose(); }; lg.onClose = () => req.destroy(); const t = setTimeout(() => req.destroy(), 10 * 60 * 1000); c.ec.subscriptions.push({ dispose: () => { clearTimeout(t); req.destroy(); } });
  });
  reg('entityApi.sseClose', () => sseClose?.());
  reg('entityApi.trpc', async () => {
    const base = await vscode.window.showInputBox({ prompt: 'tRPC base URL' }); const procs = base && (await vscode.window.showInputBox({ prompt: 'Procedures, comma separated' })); if (!base || !procs) return;
    await vscode.env.clipboard.writeText(trpcBatchUrl(base, procs.split(',').map((x) => ({ path: x.trim() })))); void vscode.window.showInformationMessage('tRPC batch URL copied.');
  });
  const sseEntry = (block: string): LogEntry => { const f: Record<string, string[]> = {}; for (const l of block.split(/\r?\n/)) { if (l.startsWith(':')) continue; const k = l.indexOf(':'); const n = k < 0 ? l : l.slice(0, k); (f[n] ??= []).push(k < 0 ? '' : l.slice(k + 1).replace(/^ /, '')); } return { dir: 'in', label: [f.event?.[0] ?? 'message', f.id ? `#${f.id[0]}` : ''].join(' ').trim(), text: (f.data ?? []).join('\n') }; };
  const proto = async (file: string, fn: string, arg: unknown) => { try { return await lazy<Record<string, (a: unknown) => Promise<unknown>>>(file)[fn](arg); } catch (e) { void vscode.window.showErrorMessage(`${fn}: ${(e as Error).message}`); } };
  reg('entityApi.grpcCall', async () => {
    if (untrusted()) return;
    const target = await vscode.window.showInputBox({ prompt: 'gRPC target host:port' }); if (!target) return;
    const pf = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { Proto: ['proto'] }, title: 'Select a .proto file (cancel to use server reflection)' });
    const method = await vscode.window.showInputBox({ prompt: 'Method, e.g. pkg.Service/Method' }); const body = method && (await vscode.window.showInputBox({ prompt: 'Request JSON (an array sends several messages for streaming calls)', value: '{}' })); if (!method || body === undefined) return;
    const tls = (await vscode.window.showQuickPick(['Plaintext', 'TLS'], { placeHolder: 'Transport' })) === 'TLS';
    const out = await proto('grpc.js', 'grpcCall', { target, protoFile: pf?.[0].fsPath, method, messages: body.trim().startsWith('[') ? JSON.parse(body) : [JSON.parse(body || '{}')], insecure: !tls });
    const lg = mkLog(`gRPC ${method}`); const o = out as { responses?: unknown[]; status?: { name: string; details: string }; grpcurl?: string } | undefined; if (!o) return lg.add({ dir: 'error', text: 'call failed, see the error message' });
    (body.trim().startsWith('[') ? JSON.parse(body) : [JSON.parse(body || '{}')]).forEach((m: unknown) => lg.add({ dir: 'out', text: JSON.stringify(m) })); (o.responses ?? []).forEach((m) => lg.add({ dir: 'in', text: JSON.stringify(m, null, 2) }));
    lg.add({ dir: o.status?.name === 'OK' ? 'info' : 'error', text: `status ${o.status?.name}${o.status?.details ? ': ' + o.status.details : ''}` }); if (o.grpcurl) lg.add({ dir: 'info', label: 'grpcurl', text: o.grpcurl });
  });
  reg('entityApi.grpcServices', async () => {
    if (untrusted()) return;
    const target = await vscode.window.showInputBox({ prompt: 'gRPC target host:port (reflection)' }); if (!target) return; const out = await proto('grpc.js', 'grpcServices', { target, insecure: true }); protoOut.appendLine(JSON.stringify(out, null, 2)); protoOut.show(true);
  });
  reg('entityApi.mqtt', async () => {
    if (untrusted()) return;
    const url = await vscode.window.showInputBox({ prompt: 'Broker URL (mqtt://, mqtts://, ws://)' }); const topic = url && (await vscode.window.showInputBox({ prompt: 'Topic' })); if (!url || !topic) return;
    const payload = await vscode.window.showInputBox({ prompt: 'Publish payload (empty = subscribe only)' }); const qos = Number((await vscode.window.showQuickPick(['0', '1', '2'], { placeHolder: 'QoS' })) ?? 0); const retain = (await vscode.window.showQuickPick(['No', 'Retain'], { placeHolder: 'Retained message?' })) === 'Retain';
    const lg = mkLog(`MQTT ${topic}`); await proto('mqtt.js', 'mqttSession', { url, topic, payload: payload || undefined, qos, retain, listenMs: 5000, log: (l: string) => lg.add(lineEntry(l)) });
  });
  reg('entityApi.socketio', async () => {
    if (untrusted()) return;
    const url = await vscode.window.showInputBox({ prompt: 'Socket.IO URL (add the namespace to the path)' }); const ev = url && (await vscode.window.showInputBox({ prompt: 'Event to emit' })); if (!url || !ev) return;
    const data = await vscode.window.showInputBox({ prompt: 'JSON data', value: '{}' }); const lg = mkLog(`Socket.IO ${ev}`); await proto('socketio.js', 'socketSession', { url, event: ev, data: JSON.parse(data || '{}'), listenMs: 5000, log: (l: string) => lg.add(lineEntry(l)) });
  });
  reg('entityApi.mcp', async () => {
    if (untrusted()) return; const mode = await vscode.window.showQuickPick(['stdio', 'http']); if (!mode) return; const target = await vscode.window.showInputBox({ prompt: mode === 'stdio' ? 'Command line to start the MCP server' : 'MCP HTTP endpoint URL' }); if (!target) return;
    if (mode === 'stdio') { if ((await vscode.window.showWarningMessage(`Start this command?\n\n${target}`, { modal: true }, 'Start')) !== 'Start') return; }
    const out = await proto('mcp.js', 'mcpList', { mode, target }); protoOut.appendLine(JSON.stringify(out, null, 2)); protoOut.show(true);
  });

  const tc = vscode.tests.createTestController('entityApi', 'Entity API Client'); c.ec.subscriptions.push(tc);
  const rebuild = async () => {
    await c.reload(); tc.items.replace([]);
    const add = (parent: vscode.TestItemCollection, items: Item[]) => { for (const i of items) { if (i.type === 'folder') { const t = tc.createTestItem(i.dir, i.data.name); parent.add(t); add(t.children, i.children); } else if (i.type === 'request') parent.add(tc.createTestItem(i.path, i.data.name, U(i.path))); } };
    for (const r of c.roots()) add(tc.items, c.items.get(r) ?? []);
  };
  void rebuild(); c.ec.subscriptions.push(tree.event(() => void rebuild()));
  const runTests = async (rq: vscode.TestRunRequest, tok: vscode.CancellationToken) => {
    if (untrusted()) return;
    const run = tc.createTestRun(rq); const ac = new AbortController(); tok.onCancellationRequested(() => ac.abort());
    const leaves: vscode.TestItem[] = []; const walk = (t: vscode.TestItem) => { if (t.children.size) t.children.forEach(walk); else leaves.push(t); }; (rq.include ?? [...tc.items].map(([, t]) => t)).forEach(walk);
    for (const t of leaves) {
      if (tok.isCancellationRequested) break; const f = flattenRequests(c.items.get(c.rootOf(t.id) ?? '') ?? []).find((x) => x.path === t.id); if (!f) continue; run.started(t);
      if ((await prepare(c, f.path, f.data)).out.skip) { run.skipped(t); continue; } // skip rules, as in the runner
      const x = await execute(c, f.path, f.data, ac.signal); if (x.row.status === 'PASS') run.passed(t, x.res.timeMs); else if (x.row.status === 'SKIP') run.skipped(t); else run.failed(t, new vscode.TestMessage(x.row.reason), x.res.timeMs);
    }
    run.end();
  };
  tc.createRunProfile('Run', vscode.TestRunProfileKind.Run, runTests);
  return { tests: { controller: tc, rebuild, run: runTests } };
}
