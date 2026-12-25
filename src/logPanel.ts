import * as vscode from 'vscode';
import { uuid } from './core/util';

export interface LogEntry { dir: 'in' | 'out' | 'info' | 'error'; text: string; at?: number; label?: string }
export interface RunRowMsg { iter: number; name: string; status: string; reason: string; httpStatus?: number; ms?: number }
export interface LogOpts { title: string; mode: 'log' | 'run'; onSend?: (text: string) => void; sendHint?: string; onStop?: () => void; clean?: (text: string) => string }

// One webview used for protocol message logs (FR-067, 131-133) and the live data-file run table (FR-096).
export class LogPanel {
  private p: vscode.WebviewPanel; private ready = false; private queue: unknown[] = []; closed = false; onClose?: () => void;
  constructor(ext: vscode.Uri, private o: LogOpts) {
    this.p = vscode.window.createWebviewPanel('entityApi.log', o.title, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(ext, 'media')] });
    const w = this.p.webview, nonce = uuid().replace(/-/g, ''), m = (f: string) => w.asWebviewUri(vscode.Uri.joinPath(ext, 'media', f));
    w.html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${w.cspSource}; script-src 'nonce-${nonce}';"><link rel="stylesheet" href="${m('webview.css')}"><link rel="stylesheet" href="${m('log.css')}"></head><body data-mode="${o.mode}" data-send="${o.onSend ? '1' : ''}" data-stop="${o.onStop ? '1' : ''}" data-hint="${(o.sendHint ?? '').replace(/"/g, '&quot;')}"><script nonce="${nonce}" src="${m('log.js')}"></script></body></html>`;
    w.onDidReceiveMessage((msg: { type: string; text?: string }) => {
      if (msg.type === 'ready') { this.ready = true; this.queue.forEach((q) => void w.postMessage(q)); this.queue = []; }
      else if (msg.type === 'send') o.onSend?.(msg.text ?? ''); else if (msg.type === 'stop') o.onStop?.();
    });
    this.p.onDidDispose(() => { this.closed = true; this.onClose?.(); });
  }
  private post(m: unknown) { if (this.closed) return; if (this.ready) void this.p.webview.postMessage(m); else this.queue.push(m); }
  add(e: LogEntry) { this.post({ type: 'entry', e: { at: Date.now(), ...e, text: this.o.clean?.(e.text) ?? e.text } }); }
  row(r: RunRowMsg) { this.post({ type: 'row', r }); }
  status(text: string) { this.post({ type: 'status', text }); }
  reveal() { this.p.reveal(undefined, true); }
  dispose() { this.p.dispose(); }
}
