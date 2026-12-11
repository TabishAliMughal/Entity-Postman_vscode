import * as assert from 'node:assert';
import * as http from 'node:http';
import * as vscode from 'vscode';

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
    const ctx = api._test.ctx; await ctx.ec.workspaceState.update(`env:${ctx.roots()[0]}`, 'e2e'); await ctx.reload();
    const path = ctx.roots()[0] + '/.entity/postman/items/f/a.request.json'; const data = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file(path))).toString());
    const r = await api._test.execute(ctx, path, data); srv2.close();
    assert.strictEqual(r.row.status, 'PASS', r.row.reason); assert.strictEqual(seen[0], 'Bearer T0K'); assert.strictEqual(ctx.runtime.uid, '9'); assert.ok(r.row.results.some((k: { reason: string }) => /test "ok" passed/.test(k.reason)));
  });
});
