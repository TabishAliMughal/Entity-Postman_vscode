import * as vscode from 'vscode';
import * as http from 'node:http';
import * as net from 'node:net';
/* eslint-disable @typescript-eslint/no-explicit-any */

export const ID = 'TabishAliMughal.entity-api-client';
export const q = (c: string, ...a: unknown[]) => vscode.commands.executeCommand(c, ...a);
export const api = async () => { const t = ((await vscode.extensions.getExtension(ID)!.activate()) as any)._test; await t.ctx.ready; return t; };
export const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
export async function until(cond: () => unknown, ms = 8000) { const end = Date.now() + ms; while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out waiting for ${cond}`); await sleep(25); } }

// Replace a VS Code API function for the length of one test.
const undo: (() => void)[] = [];
export function stub(obj: any, name: string, fn: unknown) { const orig = obj[name]; obj[name] = fn; undo.push(() => (obj[name] = orig)); }
export const restore = () => { while (undo.length) undo.pop()!(); };
// Every message box is answered by `answer(message, items)`; returns what was asked.
export function messages(answer: (m: string, items: string[]) => string | undefined = () => undefined) {
  const asked: string[] = [];
  for (const n of ['showInformationMessage', 'showWarningMessage', 'showErrorMessage']) stub(vscode.window, n, async (m: string, ...rest: unknown[]) => { asked.push(m); return answer(m, rest.filter((x) => typeof x === 'string') as string[]); });
  return asked;
}
export function picks(answer: (placeHolder: string, items: any[]) => unknown) { stub(vscode.window, 'showQuickPick', async (items: any, o: any) => answer(o?.placeHolder ?? '', await items)); }
export function inputs(answer: (prompt: string) => string | undefined) { stub(vscode.window, 'showInputBox', async (o: any) => answer(o?.prompt ?? '')); }
// Webview panels that only record what is posted to them.
export function fakePanels() {
  const posted: any[] = []; const panels: { send: (m: unknown) => void; close: () => void; title: string }[] = [];
  stub(vscode.window, 'createWebviewPanel', (_type: string, title: string) => {
    let receive: (m: unknown) => void = () => {}; let disposed: () => void = () => {};
    const panel = { webview: { html: '', cspSource: 'x', asWebviewUri: (u: unknown) => u, onDidReceiveMessage: (f: (m: unknown) => void) => { receive = f; setTimeout(() => f({ type: 'ready' }), 0); }, postMessage: async (m: unknown) => (posted.push(m), true) }, onDidDispose: (f: () => void) => (disposed = f), onDidChangeViewState: () => {}, reveal: () => {}, dispose: () => disposed() };
    panels.push({ title, send: (m) => receive(m), close: () => panel.dispose() }); return panel;
  });
  return { posted, panels };
}

export async function server(handler: http.RequestListener) {
  const s = http.createServer(handler); await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  return { s, url: `http://127.0.0.1:${(s.address() as net.AddressInfo).port}`, host: `127.0.0.1:${(s.address() as net.AddressInfo).port}`, close: () => { s.closeAllConnections(); s.close(); } };
}
// Records the exact bytes each connection sends and answers 200.
export async function rawServer() {
  const got: string[] = [];
  const s = net.createServer((c) => { let b = ''; c.on('data', (d) => { b += d; const at = b.indexOf('\r\n\r\n'); if (at < 0) return; const n = Number(/content-length: (\d+)/i.exec(b)?.[1] ?? 0); if (b.length - at - 4 >= n) { got.push(b); c.end('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}'); } }); c.on('error', () => {}); });
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  const port = (s.address() as net.AddressInfo).port;
  return { got, url: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}`, close: () => s.close() };
}

export const rootDir = () => vscode.workspace.workspaceFolders![0].uri;
export const file = (p: string) => vscode.Uri.joinPath(rootDir(), p);
export const put = async (p: string, o: unknown) => vscode.workspace.fs.writeFile(file(p), Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)));
export const text = async (u: vscode.Uri) => Buffer.from(await vscode.workspace.fs.readFile(u)).toString('utf8');
export const request = (id: string, extra: object = {}) => ({ schemaVersion: 1, kind: 'request', id, name: id, method: 'GET', url: '/', ...extra });
