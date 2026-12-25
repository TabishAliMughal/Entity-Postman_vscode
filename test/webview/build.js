// Builds standalone copies of the two webviews with a fake host, for browser layout and accessibility checks
// (docs/testing.md). usage: node test/webview/build.js <out dir>
// Each page also carries axe-core: run `await axe.run()` in the page.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });

// VS Code theme variables the stylesheets use, for the three theme kinds.
const themes = {
  dark: { fg: '#cccccc', bg: '#1f1f1f', input: '#313131', border: '#3c3c3c', btn: '#0e639c', btnFg: '#ffffff', btn2: '#313131', btn2Fg: '#cccccc', focus: '#0078d4', link: '#4daafc', warn: '#cca700', ok: '#73c991', bad: '#f88070', head: '#181818' },
  light: { fg: '#3b3b3b', bg: '#ffffff', input: '#ffffff', border: '#cecece', btn: '#005fb8', btnFg: '#ffffff', btn2: '#e5e5e5', btn2Fg: '#3b3b3b', focus: '#005fb8', link: '#005fb8', warn: '#7a5200', ok: '#2f7d4f', bad: '#b01011', head: '#f8f8f8' },
  hc: { fg: '#ffffff', bg: '#000000', input: '#000000', border: '#6fc3df', btn: '#000000', btnFg: '#ffffff', btn2: '#000000', btn2Fg: '#ffffff', focus: '#f38518', link: '#21a6ff', warn: '#ffd370', ok: '#89d185', bad: '#f48771', head: '#000000' },
};
const vars = (t) => Object.entries({ 'font-family': 'Segoe UI, sans-serif', 'font-size': '13px', 'editor-font-family': 'Consolas, monospace', foreground: t.fg, 'editor-background': t.bg, 'input-foreground': t.fg, 'input-background': t.input, 'input-border': t.border, 'panel-border': t.border, 'button-background': t.btn, 'button-foreground': t.btnFg, 'button-secondaryBackground': t.btn2, 'button-secondaryForeground': t.btn2Fg, focusBorder: t.focus, 'textLink-foreground': t.link, 'editorWarning-foreground': t.warn, 'testing-iconPassed': t.ok, 'testing-iconFailed': t.bad, 'editorGroupHeader-tabsBackground': t.head, 'menu-background': t.input, 'editor-selectionBackground': '#264f78' }).map(([k, v]) => `--vscode-${k}:${v}`).join(';');

const request = { schemaVersion: 1, kind: 'request', id: 'r', name: 'Create user', method: 'POST', url: '{{base_url}}/api/users', headers: [{ name: 'Accept', value: 'application/json' }], body: { mode: 'json', text: '{"name":"Sample"}' }, assertions: [{ type: 'status', equals: 201 }], description: '## Create user\n\nSends **one** user. See [docs](https://example.test).', extract: [{ from: 'jsonPath', path: '$.id', variable: 'uid', scope: 'runtime' }] };
const response = { status: 201, statusText: 'Created', headers: [['content-type', 'application/json']], body: '[{"id":1,"name":"A very long unbroken value ' + 'x'.repeat(200) + '"},{"id":2,"name":"B"}]', hex: '00000000  5b 7b', size: 260, timeMs: 42, pretty: true, table: { columns: ['id', 'name'], rows: [[1, 'A'], [2, 'B']] }, raw: "curl 'http://h/'", timeline: { totalMs: 42 }, checks: [{ ok: true, reason: 'status is 201' }] };
const fake = `
window.__sent = [];
const reply = (m) => setTimeout(() => window.postMessage(m, '*'), 0);
const request = ${JSON.stringify(request)};
window.acquireVsCodeApi = () => ({ getState: () => undefined, setState: () => {}, postMessage: (m) => {
  window.__sent.push(m.type);
  if (m.type === 'ready') {
    reply({ type: 'vars', vars: [{ name: 'base_url', scope: 'environment', preview: 'http://localhost:8000' }] });
    reply({ type: 'init', request, layout: { response: 'right', size: 50 }, shell: 'bash', details: location.hash === '#open', last: { status: 'PASS', reason: 'all assertions passed', at: 0 } });
    reply({ type: 'curl', text: "curl -X POST \\\\\\n  -H 'Accept: application/json' \\\\\\n  'http://localhost:8000/api/users'", note: 'dynamic values are shown as the snapshot resolved now', missing: [], generated: [{ name: 'Content-Type', value: 'application/json' }] });
    reply({ type: 'banners', banners: [{ text: 'client_secret has no value on this machine.', action: 'setSecret', label: 'Set value' }] });
  }
  if (m.type === 'send') reply({ type: 'response', response: ${JSON.stringify(response)}, last: { status: 'PASS', reason: 'all assertions passed', at: 0 } });
} });`;

const axe = read('node_modules/axe-core/axe.min.js');
const page = (title, theme, css, body, scripts) => `<!doctype html><html lang="en" style="${vars(themes[theme])}"><head><meta charset="utf-8"><title>${title}</title><style>${css}\nbody{background:var(--vscode-editor-background)}</style></head><body${body.attrs ?? ''}>${body.html}${[...scripts, axe].map((s) => `<script>${s.replace(/<\/script/g, '<\\/script')}</script>`).join('')}</body></html>`;
for (const theme of Object.keys(themes)) {
  fs.writeFileSync(path.join(out, `request-${theme}.html`), page('Request editor', theme, read('media/webview.css'), { html: read('media/request.html') }, [fake, read('media/markdown.js'), read('media/webview.js')]));
  const logFake = `window.acquireVsCodeApi = () => ({ postMessage: (m) => { if (m.type === 'ready') setTimeout(() => { window.postMessage({ type: 'row', r: { iter: 1, name: 'Create user', status: 'PASS', reason: 'ok', httpStatus: 201, ms: 4 } }, '*'); window.postMessage({ type: 'row', r: { iter: 1, name: 'Delete user', status: 'FAIL', reason: 'expected 204, got 403', httpStatus: 403, ms: 5 } }, '*'); window.postMessage({ type: 'status', text: 'done' }, '*'); }, 0); } });`;
  const messages = `window.acquireVsCodeApi = () => ({ postMessage: (m) => { if (m.type === 'ready') setTimeout(() => ['out', 'in', 'info', 'error'].forEach((dir) => window.postMessage({ type: 'entry', e: { dir, text: 'a message ' + 'y'.repeat(150), at: 0, label: 'message' } }, '*')), 0); } });`;
  fs.writeFileSync(path.join(out, `log-${theme}.html`), page('Message log', theme, read('media/webview.css') + read('media/log.css'), { attrs: ' data-mode="log" data-send="1" data-stop="" data-hint="Message"', html: '' }, [messages, read('media/log.js')]));
  fs.writeFileSync(path.join(out, `run-${theme}.html`), page('Run results', theme, read('media/webview.css') + read('media/log.css'), { attrs: ' data-mode="run" data-send="" data-stop="1" data-hint=""', html: '' }, [logFake, read('media/log.js')]));
}
