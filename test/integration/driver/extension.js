// Extension tests keep storage in memory, so "survives a restart" is checked from two ordinary windows:
// the first one leaves state behind, the second reads it. The result goes to EAPI_RESULT.
const vscode = require('vscode');
const fs = require('node:fs');
const assert = require('node:assert');

const TITLE = 'state survives a restart: scratch draft, favourite and last result (FR-015, 013, 095)';

exports.activate = async () => {
  try {
    const t = (await vscode.extensions.getExtension('TabishAliMughal.entity-api-client').activate())._test;
    const c = t.ctx; await c.ready; const root = c.roots()[0];
    if (process.env.EAPI_RESTART === 'setup') {
      const r = await c.store(root).newRequest(undefined, 'kept', { url: 'http://127.0.0.1:1/' }); await t.reload();
      await vscode.commands.executeCommand('entityApi.toggleFavourite', { root, item: { type: 'request', path: r.path, data: r.data } });
      await vscode.commands.executeCommand('entityApi.send', { request: 'kept' }); // refused connection: the result is ERR, and stored
      await vscode.commands.executeCommand('entityApi.newScratch');
      const panel = [...c.panels.values()].find((p) => p.path.startsWith('scratch:'));
      await panel.onMsg({ type: 'update', request: { ...panel.lastReq, name: 'survivor' } });
    } else {
      const drafts = [...c.panels.values()].map((p) => p.lastReq.name); assert.ok(drafts.includes('survivor'), `drafts: ${drafts}`);
      const x = c.findReq(root, 'kept'); assert.deepStrictEqual(c.ec.globalState.get(`favs:${root}`), [x.data.id]);
      assert.ok(c.ec.workspaceState.get(`last:${x.path}`)?.status, 'last result kept');
    }
    console.log(TITLE); fs.writeFileSync(process.env.EAPI_RESULT, 'ok');
  } catch (e) { fs.writeFileSync(process.env.EAPI_RESULT, String(e.stack ?? e)); }
  await vscode.commands.executeCommand('workbench.action.quit');
};
