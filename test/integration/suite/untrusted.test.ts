import * as assert from 'node:assert';
import * as vscode from 'vscode';
import { api, q, server, restore, messages, fakePanels, put, request } from './helpers';
/* eslint-disable @typescript-eslint/no-explicit-any */

suite('untrusted workspace', () => {
  teardown(restore);
  test('Send is disabled with a message, nothing runs or connects, and curl copy still works (FR-116)', async () => {
    assert.strictEqual(vscode.workspace.isTrusted, false, 'the window must be untrusted');
    let hits = 0; const s = await server((_q, r) => { hits++; r.end('ok'); });
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, '.entity/postman/items'));
    await put('.env', 'S=1'); await put('.entity/postman/items/u.request.json', request('u', { url: s.url }));
    const t = await api(); const c = t.ctx; await t.reload(); const x = c.findReq(c.roots()[0], 'u'); const node = { root: c.roots()[0], item: { type: 'request', path: x.path, data: x.data } };
    const asked = messages(); fakePanels(); await q('entityApi.openRequest', node);
    const panel = c.panels.get(x.path); const posted: any[] = []; panel.onPost = (m: unknown) => posted.push(m);
    await panel.onMsg({ type: 'send', request: x.data }); await panel.refreshCurl(x.data);
    assert.ok(posted.some((m) => m.type === 'banners' && m.banners.some((b: any) => /Sending is disabled/.test(b.text))));
    for (const cmd of ['entityApi.runFolder', 'entityApi.sse', 'entityApi.wsConnect', 'entityApi.loadTest', 'entityApi.snapshot', 'entityApi.runInTerminal']) await q(cmd, node);
    await assert.rejects(Promise.resolve(q('entityApi.send', { request: 'u' })), /untrusted/);
    assert.strictEqual(hits, 0); assert.ok(asked.filter((m) => /disabled in untrusted/.test(m)).length >= 6, asked.join('\n'));
    assert.deepStrictEqual(await c.dotenv(c.roots()[0]), {});
    await q('entityApi.copyCurl', node); assert.ok((await vscode.env.clipboard.readText()).includes(s.url)); s.close();
  });
});
