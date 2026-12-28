import * as assert from 'node:assert';
import * as https from 'node:https';
import * as http from 'node:http';
import * as vscode from 'vscode';
import { throwawayCert } from '../../../src/core/certgen';
import { api, q, sleep, until, stub, restore, messages, picks, inputs, fakePanels, server, rawServer, rootDir, file, put, text, request } from './helpers';
/* eslint-disable @typescript-eslint/no-explicit-any */

const P = '.entity/postman';
const ENV = (name: string, extra: object = {}, variables: object[] = []) => put(`${P}/environments/${name}.env.json`, { schemaVersion: 1, kind: 'environment', id: name, name, variables, ...extra });
let t: any; let c: any; let root: string;
const useEnv = async (name: string) => { await c.ec.workspaceState.update(`env:${root}`, name); c.activeEnv.set(root, name); };
const save = async (dir: string, r: any) => { await vscode.workspace.fs.createDirectory(file(`${P}/${dir}`)); await put(`${P}/${dir}/${r.id}.request.json`, r); await t.reload(); return c.findReq(root, r.id); };
const node = (item: any) => ({ root, item: { type: 'request', path: item.path, data: item.data } });
const panelFor = async (item: any) => { await q('entityApi.openRequest', node(item)); const panel = c.panels.get(item.path); const posted: any[] = []; panel.onPost = (m: unknown) => posted.push(m); return { panel, posted, send: async () => { posted.length = 0; await panel.onMsg({ type: 'send', request: panel.lastReq }); return posted.find((m) => m.type === 'response')?.response; } }; };
const history = async () => JSON.parse(await text(vscode.Uri.joinPath(c.ec.storageUri, 'history.json')));

suite('requirements', () => {
  suiteSetup(async () => {
    t = await api(); c = t.ctx; root = c.roots()[0];
    await vscode.workspace.fs.delete(file(`${P}/items`), { recursive: true }).then(undefined, () => undefined);
    await vscode.workspace.fs.delete(file(`${P}/environments`), { recursive: true }).then(undefined, () => undefined);
    await vscode.workspace.fs.createDirectory(file(`${P}/items`)); await vscode.workspace.fs.createDirectory(file(`${P}/environments`));
    await vscode.workspace.getConfiguration('entityApi').update('correlationHeader', '', vscode.ConfigurationTarget.Global);
    await ENV('main'); await useEnv('main'); await t.reload(); await q('entityApi.clearHistory');
  });
  teardown(async () => { restore(); await vscode.commands.executeCommand('workbench.action.closeAllEditors'); });

  test('tree shows direct and nested requests (1, 2 and 4 levels) with method badges, and each one sends (FR-010)', async () => {
    const s = await server((_q, r) => r.end('ok'));
    const levels = ['items', 'items/l1', 'items/l1/l2', 'items/l1/l2/l3/l4'];
    for (const [i, d] of levels.entries()) await save(d, request(`lvl${i}`, { method: i ? 'POST' : 'GET', url: `${s.url}/${i}` }));
    const walk = (n?: any): string[] => t.prov.getChildren(n).flatMap((k: any) => (k.item?.type === 'request' ? [t.prov.getTreeItem(k).label] : k.item ? walk(k) : []));
    assert.deepStrictEqual(walk().filter((l) => l.includes('lvl')).sort(), ['GET  lvl0', 'POST  lvl1', 'POST  lvl2', 'POST  lvl3']);
    for (let i = 0; i < 4; i++) { const x = c.findReq(root, `lvl${i}`); assert.strictEqual((await t.execute(c, x.path, x.data)).res.status, 200); }
    s.close();
  });

  test('reopen as text opens request, folder and broken files in the normal editor (FR-009)', async () => {
    await put(`${P}/items/bad.request.json`, '<<<<<<< merge'); await t.reload();
    const top = t.prov.getChildren();
    for (const [type, end] of [['request', '.request.json'], ['folder', 'folder.json'], ['broken', 'bad.request.json']]) {
      await q('entityApi.reopenAsText', top.find((n: any) => n.item?.type === type));
      assert.ok(vscode.window.activeTextEditor!.document.uri.fsPath.endsWith(end), type);
    }
    const menu = vscode.extensions.getExtension('TabishAliMughal.entity-api-client')!.packageJSON.contributes.menus['view/item/context'].filter((m: any) => m.command === 'entityApi.reopenAsText');
    assert.strictEqual(menu.length, 2);
    await vscode.workspace.fs.delete(file(`${P}/items/bad.request.json`)); await t.reload();
  });

  test('tree filter narrows while typing by name, URL, method and tag, and clearing restores (FR-012)', async () => {
    await save('items/find', request('needle', { url: 'http://h/haystack', method: 'PATCH', tags: ['zed'] }));
    let change: (v: string) => void = () => {}; let accept = () => {};
    stub(vscode.window, 'createInputBox', () => ({ value: '', onDidChangeValue: (f: any) => (change = f), onDidAccept: (f: any) => (accept = f), onDidHide: () => {}, show: () => {}, hide: () => {}, dispose: () => {} }));
    await q('entityApi.filterTree');
    const labels = (n?: any): string[] => t.prov.getChildren(n).flatMap((k: any) => (k.item?.type === 'folder' ? [`${k.item.data.name}/`, ...labels(k)] : [k.item?.data.name]));
    const all = labels(); const idOf = () => t.prov.getTreeItem(t.prov.getChildren().find((n: any) => n.item?.data.name === 'find')).id;
    const id = idOf();
    for (const v of ['need', 'haystack', 'patch', 'zed']) { change(v); assert.deepStrictEqual(labels(), ['find/', 'needle'], v); }
    assert.notStrictEqual(idOf(), id); change(''); accept(); assert.deepStrictEqual(labels(), all); assert.strictEqual(idOf(), id);
  });

  test('tags filter to exactly the tagged requests; favourites are listed first and stay out of the project (FR-013)', async () => {
    for (const id of ['u1', 'u2', 'u3', 'other']) await save('items/tags', request(id));
    inputs(() => 'users'); picks((_p, items) => items.find((x) => x === 'users'));
    for (const id of ['u1', 'u2', 'u3']) await q('entityApi.addTag', node(c.findReq(root, id)));
    await q('entityApi.filterTag');
    const names = (n?: any): string[] => t.prov.getChildren(n).flatMap((k: any) => (k.item?.type === 'request' ? [k.item.data.name] : names(k)));
    assert.deepStrictEqual(names().sort(), ['u1', 'u2', 'u3']);
    picks(() => '(clear)'); await q('entityApi.filterTag');
    await q('entityApi.toggleFavourite', node(c.findReq(root, 'u2')));
    const first = t.prov.getChildren()[0]; assert.strictEqual(t.prov.getTreeItem(first).label, 'Favourites'); assert.deepStrictEqual(names(first), ['u2']);
    assert.ok(!(await text(file(`${P}/items/tags/u2.request.json`))).includes('avourite'));
  });

  test('a scratch request sends without saving, is kept as a draft and Save to puts it in the chosen folder (FR-015)', async () => {
    const s = await server((_q, r) => r.end('ok')); await save('items/dest', request('seed'));
    const before = new Set<string>(c.panels.keys()); await q('entityApi.newScratch');
    const id = [...c.panels.keys()].find((k: any) => !before.has(k)) as string; const panel = c.panels.get(id); const posted: any[] = []; panel.onPost = (m: unknown) => posted.push(m);
    const files = async () => (await vscode.workspace.findFiles(`${P}/items/**/*.json`)).length; const n = await files();
    const draft = { ...panel.lastReq, url: `${s.url}/scratch`, name: 'kept' };
    await panel.onMsg({ type: 'update', request: draft }); await panel.onMsg({ type: 'send', request: draft });
    assert.strictEqual(posted.find((m) => m.type === 'response').response.status, 200); assert.strictEqual(await files(), n);
    assert.strictEqual(c.ec.workspaceState.get(`draft:${id}`).url, draft.url);
    // left open for the restart phase
    await q('entityApi.newScratch'); const second = [...c.panels.keys()].find((k: any) => !before.has(k) && k !== id) as string;
    await c.panels.get(second).onMsg({ type: 'update', request: { ...draft, name: 'survivor' } });
    picks((p, items) => items.find((x) => x.label === 'dest')); inputs(() => 'Saved scratch');
    await panel.onMsg({ type: 'save', request: draft });
    assert.ok((await text(file(`${P}/items/dest/saved-scratch.request.json`))).includes('/scratch')); assert.strictEqual(c.ec.workspaceState.get(`draft:${id}`), undefined);
    s.close();
  });

  test('HEAD, OPTIONS and a custom method are sent as typed (FR-020)', async () => {
    const got: string[] = []; const raw = await rawServer();
    for (const m of ['HEAD', 'OPTIONS', 'PURGE']) { const x = await save('items/m', request(`m-${m}`, { method: m, url: raw.url })); await t.execute(c, x.path, x.data); got.push(raw.got[raw.got.length - 1].split(' ')[0]); }
    assert.deepStrictEqual(got, ['HEAD', 'OPTIONS', 'PURGE']); raw.close();
  });

  test('switching environment changes URL, identity and certificate of the next send, and nothing else (FR-030)', async () => {
    const cert = throwawayCert('localhost'); await put('a.crt', cert.certPem); await put('a.key', cert.keyPem);
    await put(`${P}/certs.json`, [{ name: 'one', cert: 'a.crt', key: 'a.key' }, { name: 'two', cert: 'a.crt', key: 'a.key' }]);
    for (const [n, cn] of [['dev', 'one'], ['prod', 'two']]) await ENV(n, { defaults: { baseUrl: `https://${n}.test`, certificate: cn, identities: { alt: { id: `${n}-id`, secret: `${n}-sec` } } } });
    const x = await save('items/env', request('sw', { url: '/p', headers: [{ name: 'X-Same', value: '1' }], auth: { type: 'basic', username: 'u', password: 'p' }, authTest: { mode: 'alternate', identity: 'alt' } }));
    const look = async () => { const p = await t.prepare(c, x.path, x.data); return { url: p.out.wire.url, auth: p.out.wire.headers.find(([k]: string[]) => k === 'Authorization')[1], cert: p.out.certUsed, same: p.out.wire.headers.find(([k]: string[]) => k === 'X-Same')[1] }; };
    picks((_p, items) => items.find((i) => i === 'dev')); await q('entityApi.switchEnv'); const dev = await look();
    picks((_p, items) => items.find((i) => i === 'prod')); await q('entityApi.switchEnv'); const prod = await look();
    assert.deepStrictEqual([dev.url, dev.cert, dev.same], ['https://dev.test/p', 'one', '1']); assert.deepStrictEqual([prod.url, prod.cert, prod.same], ['https://prod.test/p', 'two', '1']);
    assert.strictEqual(Buffer.from(dev.auth.split(' ')[1], 'base64').toString(), 'dev-id:dev-sec'); assert.strictEqual(Buffer.from(prod.auth.split(' ')[1], 'base64').toString(), 'prod-id:prod-sec');
    await vscode.workspace.fs.delete(file(`${P}/certs.json`)); await useEnv('main');
  });

  test('an unapproved host gets a prompt and nothing is sent until approved; repository files cannot pre-approve (FR-034)', async () => {
    let hits = 0; const s = await server((_q, r) => { hits++; r.end('ok'); });
    await ENV('hb', { approvedHosts: [s.host], approved: [s.host] }, [{ name: 'pw', value: '', secret: true }]); await useEnv('hb'); await c.ec.secrets.store(`${root}|hb|pw`, 'hunter2-secret');
    const x = await save('items/hb', request('plain', { url: s.url, headers: [{ name: 'X-Custom', value: '{{pw}}' }] }));
    const asked = messages();
    assert.strictEqual((await t.execute(c, x.path, x.data)).res.error, 'Nothing sent: host not approved.');
    const p = await panelFor(x); await p.send();
    picks(() => ({ v: 'once' })); await q('entityApi.runFolder', node(x));
    assert.strictEqual(hits, 0); assert.strictEqual(asked.filter((m) => m.startsWith('Send credentials')).length, 3, asked.join('\n'));
    restore(); messages(() => 'Allow once'); await p.send(); assert.strictEqual(hits, 1); assert.strictEqual(c.ec.globalState.get(`approved:${root}|hb`, []).length, 0);
    restore(); messages(() => 'Always allow'); await p.send(); assert.deepStrictEqual(c.ec.globalState.get(`approved:${root}|hb`), [s.host]);
    const oauth = await save('items/hb', request('oauth', { url: s.url, auth: { type: 'oauth2', grant: 'client_credentials', tokenUrl: 'http://evil.invalid/token', clientId: 'a', clientSecret: '{{pw}}' } }));
    restore(); const q2 = messages(); await t.execute(c, oauth.path, oauth.data); assert.ok(q2.some((m) => m.includes('evil.invalid')), 'the token host is bound too');
    s.close(); await useEnv('main');
  });

  test('certificate auto by host, notice on http, clear errors for a missing file or unknown name, name in the response (FR-052)', async () => {
    const cert = throwawayCert('localhost'); await put('a.crt', cert.certPem); await put('a.key', cert.keyPem);
    const tls = https.createServer({ cert: cert.certPem, key: cert.keyPem }, (_q, r) => r.end('ok')); await new Promise<void>((ok) => tls.listen(0, '127.0.0.1', ok));
    const s = await server((_q, r) => r.end('ok'));
    await put(`${P}/certs.json`, [{ name: 'auto-one', hosts: ['localhost', '127.0.0.1'], cert: 'a.crt', key: 'a.key' }, { name: 'gone', cert: 'missing.crt', key: 'a.key' }]);
    messages(() => 'Always allow');
    const secure = await save('items/c', request('c-auto', { url: `https://localhost:${(tls.address() as any).port}/`, settings: { verifyTls: false } }));
    let p = await panelFor(secure); assert.strictEqual((await p.send()).timeline.certUsed, 'auto-one');
    const plain = await save('items/c', request('c-http', { url: s.url }));
    p = await panelFor(plain); await p.panel.refreshCurl(p.panel.lastReq); assert.ok(p.posted.some((m) => m.type === 'banners' && m.banners.some((b: any) => b.text.includes('URL is http'))));
    assert.strictEqual((await p.send()).status, 200);
    const gone = await save('items/c', request('c-gone', { url: s.url, certificate: 'gone' })); assert.match((await (await panelFor(gone)).send()).error, /Certificate file not found: .*missing\.crt/);
    const none = await save('items/c', request('c-none', { url: s.url, certificate: 'nope' })); assert.match((await (await panelFor(none)).send()).error, /"nope" is not listed in certs\.json/);
    tls.close(); s.close(); await vscode.workspace.fs.delete(file(`${P}/certs.json`));
  });

  test('requests follow the VS Code http.proxy setting and the response names the proxy used (FR-055)', async () => {
    const seen: string[] = []; const proxy = await server((rq, r) => { if (rq.url!.includes('proxied.invalid')) seen.push(rq.url!); r.end('via-proxy'); });
    const x = await save('items/px', request('px', { url: 'http://proxied.invalid/a' }));
    await vscode.workspace.getConfiguration('http').update('proxy', proxy.url, vscode.ConfigurationTarget.Global);
    try { const r = await (await panelFor(x)).send(); assert.strictEqual(r.body, 'via-proxy', r.error); assert.strictEqual(r.timeline.proxy, proxy.url); assert.deepStrictEqual(seen, ['http://proxied.invalid/a']); }
    finally { await vscode.workspace.getConfiguration('http').update('proxy', undefined, vscode.ConfigurationTarget.Global); proxy.close(); }
  });

  test('the output channel lists method, URL, headers and status with secrets masked (FR-064)', async () => {
    const s = await server((_q, r) => r.end('ok')); const lines: string[] = [];
    const x = await save('items/log', request('logged', { method: 'POST', url: `${s.url}/log`, headers: [{ name: 'X-Trace', value: 'abc' }], auth: { type: 'bearer', token: 'literal-token-123' } }));
    messages(() => 'Always allow'); stub(c.out, 'appendLine', (l: string) => lines.push(l));
    await (await panelFor(x)).send();
    const all = lines.join('\n'); for (const want of [`POST ${s.url}/log`, 'X-Trace: abc', 'Authorization: <secret:Authorization>', '-> 200']) assert.ok(all.includes(want), `${want}\n${all}`);
    assert.ok(!all.includes('literal-token-123')); s.close();
  });

  test('server-sent events appear as they arrive, stop closes the socket, long streams go to a file (FR-066)', async () => {
    let closed = false; const at: number[] = []; let big = false;
    const s = await server((rq, r) => {
      r.writeHead(200, { 'content-type': 'text/event-stream' }); rq.socket.on('close', () => (closed = true));
      if (big) return void r.end(`data: ${'z'.repeat(1100 * 1024)}\n\ndata: tail-marker\n\n`);
      let n = 0; const timer = setInterval(() => { at.push(Date.now()); r.write(`id: ${n}\ndata: event-${n}\n\n`); if (++n === 5) clearInterval(timer); }, 200);
    });
    const x = await save('items/sse', request('stream', { url: s.url, headers: [{ name: 'Accept', value: 'text/event-stream' }] }));
    const f = fakePanels(); const seen: number[] = [];
    const entries = () => f.posted.filter((m) => m.type === 'entry' && m.e.dir === 'in');
    await q('entityApi.sse', node(x));
    for (let n = 1; n <= 5; n++) { await until(() => entries().length >= n); seen.push(Date.now()); }
    seen.forEach((t2, i) => assert.ok(t2 - at[i] < 300, `event ${i} took ${t2 - at[i]} ms`));
    await q('entityApi.sseClose'); await until(() => closed);
    assert.ok(t.prepare && (await (await import('../../../src/core/curl')).toCurl((await t.prepare(c, x.path, x.data)).out.wire)).includes(' -N'));
    big = true; f.posted.length = 0;
    await vscode.workspace.getConfiguration('entityApi').update('responseCapMB', 1, vscode.ConfigurationTarget.Global);
    try {
      await q('entityApi.sse', node(x)); let spill = '';
      await until(() => (spill = f.posted.map((m) => /continues in (.*)$/.exec(m.e?.text ?? '')?.[1]).find(Boolean) ?? ''));
      await until(async () => (await text(vscode.Uri.file(spill))).includes('tail-marker'));
    } finally { await vscode.workspace.getConfiguration('entityApi').update('responseCapMB', undefined, vscode.ConfigurationTarget.Global); await q('entityApi.sseClose'); s.close(); }
  });

  test('the raw request shown equals the bytes the server received, apart from masked values (FR-072)', async () => {
    const raw = await rawServer();
    const x = await save('items/raw', request('raw', { method: 'POST', url: `${raw.url}/p?a=1`, headers: [{ name: 'X-Two', value: 'a' }, { name: 'X-Two', value: 'b' }], auth: { type: 'bearer', token: 'raw-token-999' }, body: { mode: 'text', text: 'hello body' } }));
    messages(() => 'Always allow'); const r = await (await panelFor(x)).send();
    assert.strictEqual(r.raw, raw.got[0].replace('Bearer raw-token-999', '<secret:Authorization>')); assert.ok(r.headers.length); assert.ok(r.timeline.totalMs >= 0); raw.close();
  });

  test('copy, save to file and open in editor give the response as displayed (FR-073)', async () => {
    const s = await server((_q, r) => { r.writeHead(200, { 'content-type': 'application/json', 'x-h': 'v' }); r.end('{"a":1}'); });
    const x = await save('items/copy', request('copyme', { url: `${s.url}/c` })); const p = await panelFor(x); await p.send();
    const clip = async (m: object) => { await p.panel.onMsg(m); return vscode.env.clipboard.readText(); };
    assert.strictEqual(await clip({ type: 'copy', what: 'shown', text: '{\n  "a": 1\n}' }), '{\n  "a": 1\n}');
    assert.ok((await clip({ type: 'copy', what: 'headers' })).includes('x-h: v')); assert.strictEqual(await clip({ type: 'copy', what: 'url' }), `${s.url}/c`);
    assert.ok((await clip({ type: 'copyCurl' })).startsWith('curl'));
    const to = file('saved-response.json'); stub(vscode.window, 'showSaveDialog', async () => to); await p.panel.onMsg({ type: 'saveResponse' }); assert.strictEqual(await text(to), '{"a":1}');
    await p.panel.onMsg({ type: 'openResponse' }); assert.strictEqual(vscode.window.activeTextEditor!.document.getText(), '{"a":1}'); s.close();
  });

  test('the response filter evaluates JSONPath and XPath and rejects code; audio and PDF are prepared for viewing (FR-075)', async () => {
    let type = 'application/json'; let body = '{"data":[{"id":7}]}';
    const s = await server((_q, r) => { r.writeHead(200, { 'content-type': type }); r.end(body); });
    const p = await panelFor(await save('items/flt', request('flt', { url: s.url }))); await p.send();
    const filter = async (path: string) => { p.posted.length = 0; await p.panel.onMsg({ type: 'filter', path }); return p.posted[0].text; };
    assert.strictEqual(await filter('$.data[0].id'), '7'); assert.match(await filter('$..[?(@.x)]'), /not supported/); assert.match(await filter('$.data[0].id;alert(1)'), /not supported|bad JSONPath/);
    type = 'application/xml'; body = '<r><i k="1">one</i></r>'; let r = await p.send(); assert.strictEqual(await filter('/r/i/@k'), '1'); assert.match(await filter('//i[position()=1]'), /not supported/); assert.strictEqual(r.xml, true);
    type = 'audio/wav'; body = 'RIFF'; r = await p.send(); assert.strictEqual(r.audio, `data:audio/wav;base64,${Buffer.from('RIFF').toString('base64')}`); assert.strictEqual(r.base64, Buffer.from('RIFF').toString('base64'));
    type = 'application/pdf'; body = '%PDF-1.4'; r = await p.send(); assert.strictEqual(r.pdf, true);
    let opened: vscode.Uri | undefined; stub(vscode.env, 'openExternal', async (u: vscode.Uri) => ((opened = u), true)); await p.panel.onMsg({ type: 'openPdf' }); assert.strictEqual(await text(opened!), '%PDF-1.4'); s.close();
  });

  test('timeline phases add up to the total, with remote address, protocol and certificate expiry (FR-076)', async () => {
    const cert = throwawayCert('localhost');
    const tls = https.createServer({ cert: cert.certPem, key: cert.keyPem }, (_q, r) => { setTimeout(() => { r.write('a'); setTimeout(() => r.end('b'), 40); }, 40); }); await new Promise<void>((ok) => tls.listen(0, '127.0.0.1', ok));
    const x = await save('items/tl', request('tl', { url: `https://localhost:${(tls.address() as any).port}/`, settings: { verifyTls: false } }));
    const r = (await t.execute(c, x.path, x.data)).res; const m = r.timings; tls.close();
    const sum = m.dnsMs + m.connectMs + m.tlsMs + m.firstByteMs + m.downloadMs;
    assert.ok(Math.abs(sum - m.totalMs) <= m.totalMs * 0.05, `${sum} vs ${m.totalMs}`); assert.ok(m.downloadMs >= 30 && m.firstByteMs >= 30);
    assert.match(r.remoteIp, /127\.0\.0\.1|::1/); assert.match(r.protocol, /HTTP\/1\.1 TLS/); assert.ok(r.cert.validTo);
  });

  test('comparing two history entries opens a diff, and identical responses say there is none (FR-077)', async () => {
    let body = 'one'; const s = await server((_q, r) => { r.sendDate = false; r.end(body); });
    const x = await save('items/cmp', request('cmp', { url: s.url })); await t.execute(c, x.path, x.data); await t.execute(c, x.path, x.data); body = 'two'; await t.execute(c, x.path, x.data);
    const asked = messages(); let diff: any[] = []; const real = vscode.commands.executeCommand;
    stub(vscode.commands, 'executeCommand', (cmd: string, ...a: unknown[]) => (cmd === 'vscode.diff' ? ((diff = a), Promise.resolve()) : real(cmd, ...a)));
    await q('entityApi.compareHistory', 0, [1, 2]); assert.ok(asked.includes('No differences.'));
    await real('entityApi.compareHistory', 0, [0, 1]); await until(() => diff.length); assert.strictEqual(diff[2], 'Response comparison'); s.close();
  });

  test('a saved example has secrets replaced, is listed in the editor and is served by the mock (FR-078)', async () => {
    await ENV('ex', {}, [{ name: 'pw', value: '', secret: true }]); await useEnv('ex'); await c.ec.secrets.store(`${root}|ex|pw`, 'topsecret-value');
    const s = await server((_q, r) => { r.writeHead(201, { 'content-type': 'application/json', 'x-echo': 'topsecret-value' }); r.end('{"note":"it is topsecret-value","access_token":"abc"}'); });
    const x = await save('items/exm', request('exm', { url: `${s.url}/thing`, headers: [{ name: 'X-P', value: '{{pw}}' }] }));
    for (const k of [...c.panels.values()]) (k as any).dispose();
    messages(() => 'Always allow'); const p = await panelFor(x); await p.send(); inputs(() => 'good'); await q('entityApi.saveExample', node(x));
    const stored = await text(vscode.Uri.file(x.path)); assert.ok(!stored.includes('topsecret-value') && !stored.includes('"abc"'), stored);
    const e = JSON.parse(stored).examples[0]; assert.deepStrictEqual([e.name, e.status], ['good', 201]);
    assert.strictEqual(p.posted.find((m) => m.type === 'examples').examples[0].name, 'good');
    stub(vscode.window, 'showInputBox', async () => ''); const asked = messages(); await q('entityApi.mockStart');
    const port = /127\.0\.0\.1:(\d+)/.exec(asked.join())![1];
    const mocked = await new Promise<number>((ok) => http.get(`http://127.0.0.1:${port}/thing`, (r) => { r.resume(); ok(r.statusCode!); }));
    assert.strictEqual(mocked, 201); await q('entityApi.mockStop'); s.close(); await useEnv('main');
  });

  test('copy as curl works from the tree without opening the request (FR-088)', async () => {
    const x = await save('items/cc', request('cc', { url: 'http://h.test/cc' })); for (const k of [...c.panels.values()]) (k as any).dispose();
    const fp = fakePanels(); messages(); await q('entityApi.copyCurl', node(x));
    assert.ok((await vscode.env.clipboard.readText()).includes('http://h.test/cc')); assert.strictEqual(c.panels.size, 0); assert.strictEqual(fp.panels.filter((p) => !p.title.includes('cc')).length, 0);
  });

  test('the runner runs one request, a folder or the project with live rows, section filter, stop and a locked environment (FR-093)', async function () {
    this.timeout(240000); // 52 sequential sends; a busy machine needs more than the 60 s default
    await vscode.workspace.fs.delete(file(`${P}/items`), { recursive: true });
    const hits: string[] = []; let onHit = (_u: string) => {}; const s = await server((rq, r) => { hits.push(rq.url!); onHit(rq.url!); r.end('ok'); });
    for (let i = 0; i < 50; i++) await put(`${P}/items/n${i}.request.json`, request(`n${i}`, { url: `${s.url}/n${i}` })).catch(async () => { await vscode.workspace.fs.createDirectory(file(`${P}/items`)); });
    for (const sec of ['sa', 'sb']) { await vscode.workspace.fs.createDirectory(file(`${P}/items/all/${sec}`)); await put(`${P}/items/all/folder.json`, { schemaVersion: 1, kind: 'folder', id: 'all', name: 'all' }); await put(`${P}/items/all/${sec}/folder.json`, { schemaVersion: 1, kind: 'folder', id: sec, name: sec }); await put(`${P}/items/all/${sec}/${sec}.request.json`, request(sec, { url: `${s.url}/${sec}` })); }
    await put(`${P}/items/all/skip.request.json`, request('skipped', { url: `${s.url}/skipped`, skipIf: [{ when: 'schemeIs', value: 'http', reason: 'plain http' }] }));
    await ENV('other'); await t.reload();
    const f = fakePanels(); const rows = () => f.posted.filter((m) => m.type === 'row').map((m) => m.r); const status = () => f.posted.filter((m) => m.type === 'status').pop()?.text as string;
    const asked = messages(); let mode = 'once'; let sections: string[] = [];
    picks((p, items) => (p === 'Runner' ? { v: mode } : p === 'Sections to run' ? items.filter((i) => sections.includes(i.label)) : p === 'Active environment' ? 'other' : 'Continue after failures'));
    let locked = ''; let live = 0; onHit = (u) => { if (u === '/n10') { live = rows().length; void q('entityApi.switchEnv'); } };
    await q('entityApi.runFolder'); locked = asked.find((m) => m.startsWith('A run is in progress')) ?? '';
    assert.strictEqual(hits.length, 52); assert.ok(live >= 1 && live < 52, `rows while running: ${live}`); assert.ok(locked, 'switch blocked'); assert.match(status(), /done: PASS 52 of 52, 1 skipped|done: .*52.*1 skip/i);
    onHit = () => {}; hits.length = 0; f.posted.length = 0; await q('entityApi.runFolder', node(c.findReq(root, 'n3'))); assert.deepStrictEqual(hits, ['/n3']);
    const all = t.prov.getChildren().find((n: any) => n.item?.data.name === 'all');
    hits.length = 0; mode = 'opts'; sections = ['sb']; stub(vscode.window, 'showOpenDialog', async () => undefined); inputs(() => '1'); await q('entityApi.runFolder', all); assert.deepStrictEqual(hits, ['/sb']);
    const tok = new vscode.CancellationTokenSource(); stub(vscode.window, 'withProgress', (_o: unknown, task: any) => task({ report: () => {} }, tok.token));
    hits.length = 0; f.posted.length = 0; mode = 'once'; onHit = () => tok.cancel(); await q('entityApi.runFolder');
    assert.strictEqual(hits.length, 1); assert.match(status(), /^Run stopped after 1 of 53/);
    assert.ok((await history()).length >= 50, 'runner steps are in history'); s.close();
  });

  test('history is private, searchable, pinnable, capped and clearable, and restore then send repeats the bytes (FR-094)', async () => {
    await q('entityApi.clearHistory');
    const raw = await rawServer();
    await vscode.workspace.fs.createDirectory(file(`${P}/items/h`));
    await put(`${P}/items/h/folder.json`, { schemaVersion: 1, kind: 'folder', id: 'h', name: 'h', defaults: { headers: [{ name: 'X-Folder', value: 'yes' }], auth: { type: 'bearer', token: '{{tok}}' } } });
    await ENV('histenv', {}, [{ name: 'tok', value: 'T-9' }]); await useEnv('histenv'); messages(() => 'Always allow');
    const x = await save('items/h', request('orig', { method: 'PUT', url: `${raw.url}/h?q=1`, auth: { type: 'inherit' }, body: { mode: 'json', text: '{"v":1}' }, settings: { verifyTls: false } }));
    await (await panelFor(x)).send();
    assert.ok(!c.ec.storageUri.fsPath.toLowerCase().startsWith(rootDir().fsPath.toLowerCase()));
    await useEnv('main'); await q('entityApi.historyRestore', 0);
    const restored = c.findReq(root, 'orig (history)'); assert.ok(restored, 'restored'); assert.ok(restored.path.includes('/items/h/'), restored.path);
    const panel = c.panels.get(restored.path); await panel.onMsg({ type: 'send', request: panel.lastReq });
    assert.strictEqual(raw.got[1], raw.got[0]);
    await q('entityApi.historyPin', 1);
    await vscode.workspace.getConfiguration('entityApi').update('historyLimit', 3, vscode.ConfigurationTarget.Global);
    try {
      for (let i = 0; i < 5; i++) await t.execute(c, x.path, x.data);
      let h = await history(); assert.strictEqual(h.length, 3); assert.ok(h.some((e: any) => e.pinned));
      inputs(() => 'nothing-matches'); await q('entityApi.historyFilter'); inputs(() => ''); await q('entityApi.historyFilter');
      await q('entityApi.clearHistory'); h = await history(); assert.deepStrictEqual(h.map((e: any) => !!e.pinned), [true]);
    } finally { await vscode.workspace.getConfiguration('entityApi').update('historyLimit', undefined, vscode.ConfigurationTarget.Global); raw.close(); await useEnv('main'); }
  });

  test('Test Explorer lists folders and requests and gives the runner results, with skip and cancel (FR-099)', async () => {
    await vscode.workspace.fs.delete(file(`${P}/items`), { recursive: true });
    let hits = 0; const s = await server((rq, r) => { hits++; r.statusCode = rq.url === '/bad' ? 500 : 200; r.end(); });
    await save('items/te', request('good', { url: `${s.url}/good`, assertions: [{ type: 'status', equals: 200 }] }));
    await save('items/te', request('bad', { url: `${s.url}/bad`, assertions: [{ type: 'status', equals: 200 }] }));
    await save('items/te', request('skip', { url: `${s.url}/skip`, skipIf: [{ when: 'schemeIs', value: 'http', reason: 'plain http' }] }));
    const { controller, rebuild, run } = t.tests; await rebuild();
    const top: any[] = []; controller.items.forEach((i: any) => top.push(i)); const kids: string[] = []; top[0].children.forEach((i: any) => kids.push(i.label)); assert.strictEqual(top[0].label, 'te'); assert.deepStrictEqual(kids.sort(), ['bad', 'good', 'skip']);
    const got: string[] = []; const fake = { started: () => {}, passed: (i: any) => got.push(`${i.label}:PASS`), failed: (i: any) => got.push(`${i.label}:FAIL`), skipped: (i: any) => got.push(`${i.label}:SKIP`), end: () => {} };
    stub(controller, 'createTestRun', () => fake);
    await run(new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token); assert.deepStrictEqual(got.sort(), ['bad:FAIL', 'good:PASS', 'skip:SKIP']); assert.strictEqual(hits, 2);
    const tok = new vscode.CancellationTokenSource(); tok.cancel(); got.length = 0; await run(new vscode.TestRunRequest(), tok.token); assert.deepStrictEqual(got, []); assert.strictEqual(hits, 2); s.close();
  });

  test('every empty and error state of ux-spec section 9 has its message and next action (FR-112)', async () => {
    const pk = vscode.extensions.getExtension('TabishAliMughal.entity-api-client')!.packageJSON;
    const welcome = pk.contributes.viewsWelcome.map((w: any) => w.contents).join('\n');
    for (const s of ['No requests yet.', 'command:entityApi.newRequest', 'command:entityApi.importCurl', 'Open a folder']) assert.ok(welcome.includes(s), s);
    await put(`${P}/items/newer.request.json`, request('newer', { schemaVersion: 99 })); await put(`${P}/items/broken.request.json`, '{'); await t.reload();
    const items = t.prov.getChildren().filter((n: any) => n.item?.type === 'broken').map((n: any) => t.prov.getTreeItem(n));
    assert.ok(items.some((i: any) => /newer schema 99 \(read-only\)/.test(i.description))); assert.ok(items.every((i: any) => i.command.command === 'vscode.open' && /never changed/.test(i.tooltip)));
    await ENV('es', {}, [{ name: 'client_secret', value: '', secret: true }]); await useEnv('es');
    const p = await panelFor(await save('items/es', request('es', { url: 'http://h.test/', headers: [{ name: 'X', value: '{{client_secret}}' }] })));
    await p.panel.refreshCurl(p.panel.lastReq); const banners = p.posted.filter((m) => m.type === 'banners').pop().banners;
    assert.ok(banners.some((b: any) => b.text === 'client_secret has no value on this machine.' && b.action === 'setSecret'));
    const status = c.status.text; assert.ok(status); await useEnv('main');
    await vscode.workspace.fs.delete(file(`${P}/items/newer.request.json`)); await vscode.workspace.fs.delete(file(`${P}/items/broken.request.json`)); await t.reload();
  });

  test('the external secret command comes from user settings only, is not stored and times out after 10 s (FR-143)', async function () {
    this.timeout(60000);
    await vscode.workspace.fs.createDirectory(file('.vscode')); await put('.vscode/settings.json', { 'entityApi.secretCommand': [process.execPath, '-e', 'console.log("from-workspace")'] }); await sleep(500);
    const asked = messages(); await q('entityApi.externalSecret'); assert.ok(asked[0].startsWith('Set entityApi.secretCommand in your user settings'), asked.join());
    const cfg = () => vscode.workspace.getConfiguration('entityApi'); const node2 = (code: string) => cfg().update('secretCommand', [process.execPath, '-e', code], vscode.ConfigurationTarget.Global);
    const old = process.env.ELECTRON_RUN_AS_NODE; process.env.ELECTRON_RUN_AS_NODE = '1';
    try {
      await node2('console.log("cmd-" + "output-42")'); await q('entityApi.externalSecret'); await until(() => asked.length >= 2);
      const raw = await rawServer(); const x = await save('items/ext', request('ext', { url: raw.url, headers: [{ name: 'X-S', value: '{{external_secret}}' }] })); messages(() => 'Always allow');
      await t.execute(c, x.path, x.data); assert.ok(raw.got[0].includes('X-S: cmd-output-42'), raw.got[0]); raw.close();
      for (const u of await vscode.workspace.findFiles('**/*')) assert.ok(!(await text(u)).includes('cmd-output-42'), u.fsPath);
      assert.ok(!(await text(vscode.Uri.joinPath(c.ec.storageUri, 'history.json'))).includes('cmd-output-42'));
      restore(); const asked2 = messages(); const t0 = Date.now(); await node2('setTimeout(()=>{}, 60000)'); await q('entityApi.externalSecret'); await until(() => asked2.some((m) => m.startsWith('Secret command failed')), 20000);
      assert.ok(Date.now() - t0 >= 9000 && Date.now() - t0 < 18000, `${Date.now() - t0}`);
    } finally { if (old === undefined) delete process.env.ELECTRON_RUN_AS_NODE; else process.env.ELECTRON_RUN_AS_NODE = old; await cfg().update('secretCommand', undefined, vscode.ConfigurationTarget.Global); await vscode.workspace.fs.delete(file('.vscode'), { recursive: true }); }
  });
});
