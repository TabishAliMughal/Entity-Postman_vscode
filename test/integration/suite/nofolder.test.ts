import * as assert from 'node:assert';
import * as vscode from 'vscode';
import { api, q, server, restore, messages, stub } from './helpers';
/* eslint-disable @typescript-eslint/no-explicit-any */

suite('no folder open', () => {
  teardown(restore);
  test('a scratch request sends, and saving asks to open a folder and writes nothing (FR-004)', async () => {
    const t = await api(); const c = t.ctx; assert.strictEqual(c.roots().length, 0);
    const s = await server((_q, r) => r.end('ok')); await q('entityApi.newScratch');
    const panel: any = [...c.panels.values()][0]; const posted: any[] = []; panel.onPost = (m: unknown) => posted.push(m);
    const req = { ...panel.lastReq, url: s.url };
    await panel.onMsg({ type: 'send', request: req }); const res = posted.find((m) => m.type === 'response').response; assert.strictEqual(res.status, 200, res.error);
    await panel.onMsg({ type: 'update', request: req }); assert.ok(posted.some((m) => m.type === 'banners' && m.banners.some((b: any) => b.action === 'openFolder')));
    const asked = messages(); let wrote = false; stub(vscode.window, 'showSaveDialog', async () => ((wrote = true), undefined));
    await panel.onMsg({ type: 'save', request: req }); assert.ok(asked.includes('Open a folder to save requests.')); assert.strictEqual(wrote, false); s.close();
  });
});
