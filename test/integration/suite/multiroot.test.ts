import * as assert from 'node:assert';
import * as vscode from 'vscode';
import { api, q, server, stub, restore, inputs } from './helpers';
/* eslint-disable @typescript-eslint/no-explicit-any */

suite('two workspace folders', () => {
  teardown(restore);
  test('activation is under 200 ms and a plain request loads none of the heavy chunks (FR-122)', async () => {
    const t = await api(); console.log('EAPIMS', Math.round(t.activationMs)); assert.ok(t.activationMs < 200, `${t.activationMs} ms`);
    const s = await server((_q, r) => r.end('ok')); const c = t.ctx; const r = await c.store(c.roots()[0]).newRequest(undefined, 'plain', { url: s.url }); await t.reload();
    assert.strictEqual((await t.execute(c, r.path, r.data)).res.status, 200); s.close();
    const loaded = Object.keys(require.cache).filter((f) => /[\\/]dist[\\/](faker|grpc|mqtt|socketio|mcp|sandbox)\.js$/.test(f));
    assert.deepStrictEqual(loaded, []); assert.ok(Object.keys(require.cache).some((f) => /dist[\\/]extension\.js$/.test(f)), 'the bundle is what runs');
  });
  test('each folder is its own root and a save goes to the folder the request belongs to (FR-003)', async () => {
    const t = await api(); const c = t.ctx; const [a, b] = c.roots();
    assert.deepStrictEqual(t.prov.getChildren().map((n: any) => t.prov.getTreeItem(n).label), ['alpha', 'beta']);
    stub(vscode.window, 'showQuickPick', async () => b); inputs(() => 'in beta'); await q('entityApi.newRequest');
    const r = c.findReq(b, 'in beta'); assert.ok(r.path.startsWith(`${b}/.entity/postman/`)); assert.strictEqual(c.findReq(a, 'in beta'), undefined);
    const panel = c.panels.get(r.path); await panel.onMsg({ type: 'save', request: { ...r.data, url: 'http://h/changed' } });
    assert.ok(Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file(r.path))).toString().includes('changed'));
    assert.strictEqual(c.findReq(a, 'in beta'), undefined);
  });
});
