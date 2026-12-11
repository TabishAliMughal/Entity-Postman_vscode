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
});
