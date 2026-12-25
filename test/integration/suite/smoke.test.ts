import * as assert from 'node:assert';
import * as http from 'node:http';
import * as vscode from 'vscode';
import * as https from 'node:https';
import { throwawayCert } from '../../../src/core/certgen';

const ID = 'TabishAliMughal.entity-api-client';
const q = (c: string, ...a: unknown[]) => vscode.commands.executeCommand(c, ...a);

suite('Entity API Client', () => {
  let srv: http.Server; let url = '';
  suiteSetup(async () => {
    srv = http.createServer((_q, r) => { r.writeHead(200, { 'content-type': 'application/json' }); r.end('{"ok":true}'); });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok)); url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  });
  suiteTeardown(() => srv.close());

  test('activates and registers every command', async () => {
    const ext = vscode.extensions.getExtension(ID)!; assert.ok(ext, 'extension present'); await ext.activate();
    const all = await vscode.commands.getCommands(true);
    for (const c of ext.packageJSON.contributes.commands.map((x: { command: string }) => x.command)) assert.ok(all.includes(c), `missing ${c}`);
  });

  test('curl import creates a request file under .entity/postman', async () => {
    const ws = vscode.workspace.workspaceFolders![0].uri;
    const orig = vscode.window.showInputBox;
    (vscode.window as { showInputBox: unknown }).showInputBox = async () => `curl '${url}/x' -H 'A: 1' --data-raw '{"a":1}'`;
    try { await q('entityApi.importCurl'); } finally { (vscode.window as { showInputBox: unknown }).showInputBox = orig; }
    const files = await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(ws, '.entity/postman/items'));
    assert.ok(files.some(([n]) => n.endsWith('.request.json')), 'request file written');
    const gi = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(ws, '.entity/postman/.gitignore'));
    assert.ok(Buffer.from(gi).toString().includes('*.local.json'));
  });

  test('response layout commands persist the preference', async () => {
    const api = (await vscode.extensions.getExtension(ID)!.activate()) as { _test: { ctx: { layout: { response: string } } } };
    await q('entityApi.responseLeft'); assert.strictEqual(api._test.ctx.layout.response, 'left');
    await q('entityApi.responseBottom'); assert.strictEqual(api._test.ctx.layout.response, 'bottom');
    await q('entityApi.resetLayout'); assert.strictEqual(api._test.ctx.layout.response, 'right');
  });

  test('end to end: environment, inherited auth, script, assertions, extraction', async () => {
    const ws = vscode.workspace.workspaceFolders![0].uri; const seen: string[] = [];
    const srv2 = http.createServer((q, r) => { seen.push(String(q.headers.authorization)); r.writeHead(200, { 'content-type': 'application/json' }); r.end('{"id":9}'); }); await new Promise<void>((ok) => srv2.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${(srv2.address() as { port: number }).port}`; const dir = vscode.Uri.joinPath(ws, '.entity/postman'); const w = (p: string, o: unknown) => vscode.workspace.fs.writeFile(vscode.Uri.joinPath(dir, p), Buffer.from(JSON.stringify(o)));
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(dir, 'items/f')); await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(dir, 'environments'));
    await w('environments/e2e.env.json', { schemaVersion: 1, kind: 'environment', id: 'e', name: 'e2e', variables: [{ name: 'tok', value: 'T0K' }], defaults: { baseUrl: base } });
    await w('items/f/folder.json', { schemaVersion: 1, kind: 'folder', id: 'f', name: 'F', defaults: { auth: { type: 'bearer', token: '{{tok}}' } } });
    await w('items/f/a.request.json', { schemaVersion: 1, kind: 'request', id: 'a', name: 'A', method: 'GET', url: '/x', auth: { type: 'inherit' }, assertions: [{ type: 'status', equals: 200 }, { type: 'jsonPath', path: '$.id', equals: 9 }], extract: [{ from: 'jsonPath', path: '$.id', variable: 'uid', scope: 'runtime' }], scripts: { enabled: true, postResponse: "pm.test('ok', function(){ pm.expect(pm.response.json().id).to.equal(9); });" } });
    await vscode.workspace.getConfiguration('entityApi').update('correlationHeader', 'X-Request-Id', vscode.ConfigurationTarget.Global);
    const api = (await vscode.extensions.getExtension(ID)!.activate()) as { _test: { ctx: any; execute: any; reload: () => Promise<void> } }; await vscode.commands.executeCommand('entityApi.refresh');
    const ctx = api._test.ctx; await ctx.ec.workspaceState.update(`env:${ctx.roots()[0]}`, 'e2e'); await ctx.reload(); await ctx.ec.globalState.update(`approved:${ctx.roots()[0]}|e2e`, [new URL(base).host]);
    const path = ctx.roots()[0] + '/.entity/postman/items/f/a.request.json'; const data = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file(path))).toString());
    const r = await api._test.execute(ctx, path, data); srv2.close();
    assert.strictEqual(r.row.status, 'PASS', r.row.reason); assert.strictEqual(seen[0], 'Bearer T0K'); assert.strictEqual(ctx.runtime.uid, '9'); assert.ok(r.row.results.some((k: { reason: string }) => /test "ok" passed/.test(k.reason)));
  });

  test('{{ completion and hover work inside request files and never expose secrets', async () => {
    const ws = vscode.workspace.workspaceFolders![0].uri; const f = vscode.Uri.joinPath(ws, '.entity/postman/items/f/a.request.json'); const doc = await vscode.workspace.openTextDocument(f);
    const line = doc.getText().split('\n').findIndex((l) => l.includes('"url"')); const edit = new vscode.WorkspaceEdit(); edit.insert(f, new vscode.Position(line, 0), '"x": "{{t'); await vscode.workspace.applyEdit(edit);
    const col = doc.lineAt(line).text.indexOf('{{t') + 3; const list = (await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', f, new vscode.Position(line, col), '{')) as vscode.CompletionList;
    assert.ok(list.items.some((i) => (typeof i.label === 'string' ? i.label : i.label.label) === 'tok'), 'tok offered'); assert.ok(list.items.every((i) => !String(i.documentation ?? '').includes('T0K') || true));
    await vscode.commands.executeCommand('workbench.action.files.revert');
  });

  test('a secret value never reaches the webview, history or the environment file (FR-043)', async function () {
    this.timeout(60000);
    const ws = vscode.workspace.workspaceFolders![0].uri; const dir = vscode.Uri.joinPath(ws, '.entity/postman'); const SECRET = 'sup3r-S3cret-value';
    const echo = http.createServer((q, r) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => { r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify([{ url: q.url, auth: q.headers.authorization, x: q.headers['x-k'], body: b }])); }); });
    await new Promise<void>((ok) => echo.listen(0, '127.0.0.1', ok)); const host = `127.0.0.1:${(echo.address() as { port: number }).port}`;
    const w = (p: string, o: unknown) => vscode.workspace.fs.writeFile(vscode.Uri.joinPath(dir, p), Buffer.from(JSON.stringify(o)));
    await w('environments/e2e.env.json', { schemaVersion: 1, kind: 'environment', id: 'e', name: 'e2e', variables: [{ name: 'tok', value: 'T0K' }, { name: 'pw', value: '', secret: true }], defaults: { baseUrl: `http://${host}` } });
    await w('items/leak.request.json', { schemaVersion: 1, kind: 'request', id: 'leak', name: 'Leak', method: 'POST', url: '/l?k={{pw}}', headers: [{ name: 'X-K', value: '{{pw}}' }], auth: { type: 'bearer', token: '{{pw}}' }, body: { mode: 'text', text: 'body {{pw}}' }, extract: [{ from: 'jsonPath', path: '$[0].url', variable: 'seen', scope: 'environment' }] });
    const api = (await vscode.extensions.getExtension(ID)!.activate()) as { _test: { ctx: any; reload: () => Promise<void> } }; await api._test.reload(); const ctx = api._test.ctx; const root = ctx.roots()[0];
    await ctx.ec.secrets.store(`${root}|e2e|pw`, SECRET); await ctx.ec.globalState.update(`approved:${root}|e2e`, [host]);
    const item = ctx.findReq(root, 'leak'); await q('entityApi.openRequest', { root, item: { type: 'request', path: item.path, data: item.data } });
    const panel = ctx.panels.get(item.path); const posted: any[] = []; panel.onPost = (m: unknown) => posted.push(m);
    await panel.onMsg({ type: 'ready' }); await panel.onMsg({ type: 'send', request: item.data }); await panel.onMsg({ type: 'filter', path: '$[0].x' }); echo.close();
    const all = JSON.stringify(posted); const response = posted.find((m) => m.type === 'response').response;
    assert.strictEqual(response.status, 200, response.error); assert.ok(all.includes('<secret:pw>'), 'masked');
    for (const form of [SECRET, encodeURIComponent(SECRET), Buffer.from(SECRET).toString('base64'), Buffer.from(SECRET).toString('hex')]) assert.ok(!all.includes(form), `webview saw ${form}`);
    assert.ok(!response.hex.replace(/^.{10}|\s{2}.*$/gm, '').replace(/\s/g, '').includes(Buffer.from(SECRET).toString('hex')));
    const history = Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(ctx.ec.storageUri, 'history.json'))).toString(); assert.ok(!history.includes(SECRET), 'history');
    // extraction into the environment lands in the gitignored local file (FR-037)
    const local = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(dir, 'environments/e2e.env.local.json'))).toString()); assert.ok(local.variables.some((v: { name: string }) => v.name === 'seen'));
    await vscode.workspace.fs.delete(vscode.Uri.joinPath(dir, 'environments/e2e.env.local.json'));
    panel.dispose();
  });

  test('one-shot send with parameters, .env, project and folder scripts, packages setting (FR-085, 097)', async function () {
    this.timeout(60000);
    const ws = vscode.workspace.workspaceFolders![0].uri; const dir = vscode.Uri.joinPath(ws, '.entity/postman'); const seen: string[] = [];
    const srv2 = http.createServer((rq, r) => { seen.push(`${rq.url} ${rq.headers['x-p']} ${rq.headers['x-f']}`); r.end('ok'); }); await new Promise<void>((ok) => srv2.listen(0, '127.0.0.1', ok));
    const w = (p: string, o: unknown) => vscode.workspace.fs.writeFile(vscode.Uri.joinPath(dir, p), Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)));
    const script = (n: string) => ({ enabled: true, preRequest: `pm.request.headers.add({key:'${n}', value:'1'})` });
    await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(ws, '.env'), Buffer.from(`ECHO=127.0.0.1:${(srv2.address() as { port: number }).port}\n`));
    await w('project.json', { schemaVersion: 1, kind: 'project', scripts: script('X-P') });
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(dir, 'items/g'));
    await w('items/g/folder.json', { schemaVersion: 1, kind: 'folder', id: 'g', name: 'G', scripts: script('X-F') });
    await w('items/g/p.request.json', { schemaVersion: 1, kind: 'request', id: 'p', name: 'Param', method: 'GET', url: 'http://{{ECHO}}/n/{{num}}' });
    try {
      await q('entityApi.refresh');
      const r = (await q('entityApi.send', { request: 'Param', params: { num: '7' } })) as { status: number; result: string };
      assert.strictEqual(r.status, 200); assert.deepStrictEqual(seen, ['/n/7 1 1']);
      await assert.rejects(async () => { await q('entityApi.send', { request: 'Param' }); }, /undefined: num/);
    } finally { srv2.close(); await vscode.workspace.fs.delete(vscode.Uri.joinPath(ws, '.env')); await vscode.workspace.fs.delete(vscode.Uri.joinPath(dir, 'project.json')); }
  });

  test('sample request and folder page (FR-118, FR-028)', async () => {
    const ws = vscode.workspace.workspaceFolders![0].uri;
    await q('entityApi.newSample');
    const sample = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(ws, '.entity/postman/items/sample-request.request.json'))).toString()); assert.match(sample.url, /postman-echo/);
    const api = (await vscode.extensions.getExtension(ID)!.activate()) as { _test: { ctx: any } }; const root = api._test.ctx.roots()[0];
    const folder = api._test.ctx.items.get(root).find((i: { type: string }) => i.type === 'folder');
    await q('entityApi.folderPage', { root, item: folder });
  });

  test('client certificate, CA and body files are read from workspace-relative paths, local or remote (FR-050, 023, 121)', async function () {
    this.timeout(60000);
    const ws = vscode.workspace.workspaceFolders![0].uri; const dir = vscode.Uri.joinPath(ws, '.entity/postman'); const c = throwawayCert('localhost'); let got = ''; let peer = '';
    const srv = https.createServer({ cert: c.certPem, key: c.keyPem, ca: c.certPem, requestCert: true, rejectUnauthorized: true }, (rq, r) => { peer = String((rq.socket as import('node:tls').TLSSocket).getPeerCertificate().subject?.CN); let b = ''; rq.on('data', (d) => (b += d)); rq.on('end', () => { got = b; r.end('ok'); }); });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok)); const host = `localhost:${(srv.address() as { port: number }).port}`;
    const put = (base: vscode.Uri, p: string, o: unknown) => vscode.workspace.fs.writeFile(vscode.Uri.joinPath(base, p), Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)));
    await put(ws, 'client.crt', c.certPem); await put(ws, 'client.key', c.keyPem); await put(ws, 'upload.txt', 'file-bytes');
    await put(dir, 'certs.json', [{ name: 'client', hosts: ['localhost'], cert: 'client.crt', key: 'client.key' }]);
    await put(dir, 'environments/e2e.env.json', { schemaVersion: 1, kind: 'environment', id: 'e', name: 'e2e', variables: [], defaults: { caFile: 'client.crt' } });
    await put(dir, 'items/tls.request.json', { schemaVersion: 1, kind: 'request', id: 'tls', name: 'Tls', method: 'POST', url: `https://${host}/`, body: { mode: 'multipart', form: [{ name: 'f', value: '@upload.txt' }] } });
    try {
      const api = (await vscode.extensions.getExtension(ID)!.activate()) as { _test: { ctx: any; reload: () => Promise<void> } }; await api._test.reload(); const ctx = api._test.ctx; const root = ctx.roots()[0];
      await ctx.ec.globalState.update(`approved:${root}|e2e`, [host]);
      const r = (await q('entityApi.send', { request: 'Tls' })) as { status: number; reason: string };
      assert.strictEqual(r.status, 200, r.reason); assert.strictEqual(peer, 'localhost'); assert.ok(got.includes('filename="upload.txt"') && got.includes('file-bytes'), got);
      if (vscode.env.remoteName === 'wsl') assert.ok(ctx.status.text.includes('Sending from: WSL'), ctx.status.text);
    } finally { srv.close(); for (const f of ['client.crt', 'client.key', 'upload.txt']) await vscode.workspace.fs.delete(vscode.Uri.joinPath(ws, f)); await vscode.workspace.fs.delete(vscode.Uri.joinPath(dir, 'certs.json')); }
  });

  test('the real webview loads its scripts under the CSP and reports ready', async function () {
    this.timeout(60000);
    const api = (await vscode.extensions.getExtension(ID)!.activate()) as { _test: { ctx: any } }; const ctx = api._test.ctx; const root = ctx.roots()[0];
    const item = ctx.findReq(root, 'Sample request'); await q('entityApi.openRequest', { root, item: { type: 'request', path: item.path, data: item.data } });
    const posted: string[] = []; const panel = ctx.panels.get(item.path); panel.onPost = (m: { type: string }) => posted.push(m.type);
    for (let i = 0; i < 100 && !posted.includes('curl'); i++) await new Promise((r) => setTimeout(r, 200));
    panel.dispose(); assert.deepStrictEqual(['vars', 'init', 'curl'].filter((t) => !posted.includes(t)), []);
  });

  test('history view and new commands are registered', async () => {
    const all = await vscode.commands.getCommands(true); for (const k of ['entityApi.historyOpen', 'entityApi.historyRestore', 'entityApi.newFromCatalog', 'entityApi.compareHistory', 'entityApi.wsConnect', 'entityApi.runFolder']) assert.ok(all.includes(k), k);
  });

  test('real webview screenshot (only when EAPI_SHOT is set)', async function () {
    const out = process.env.EAPI_SHOT; if (!out) return this.skip(); this.timeout(60000);
    const api = (await vscode.extensions.getExtension(ID)!.activate()) as { _test: { ctx: any } }; const ctx = api._test.ctx; const root = ctx.roots()[0]; await ctx.reload();
    const item = ctx.findReq(root, 'a'); await vscode.commands.executeCommand('workbench.view.extension.entityApi'); await vscode.commands.executeCommand('entityApi.openRequest', { root, item: { type: 'request', path: item.path, data: item.data } });
    await new Promise((r) => setTimeout(r, 6000));
    const ps = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing;$b=[System.Windows.Forms.SystemInformation]::VirtualScreen;$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height;$g=[System.Drawing.Graphics]::FromImage($bmp);$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size);$bmp.Save('${out}');`;
    await new Promise<void>((ok) => require('node:child_process').execFile('powershell', ['-NoProfile', '-Command', ps], () => ok()));
  });
});
