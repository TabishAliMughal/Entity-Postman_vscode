// The request editor webview (media/) driven in jsdom: what the user sees and what it asks the extension to do.
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { JSDOM } from 'jsdom';

const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '../..', f), 'utf8');
/* eslint-disable @typescript-eslint/no-explicit-any */
function open(request: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const dom = new JSDOM(`<!doctype html><body>${read('media/request.html')}</body>`, { runScripts: 'outside-only' });
  const w = dom.window as any; const sent: any[] = [];
  w.acquireVsCodeApi = () => ({ getState: () => undefined, setState: () => {}, postMessage: (m: unknown) => sent.push(JSON.parse(JSON.stringify(m))) });
  w.eval(read('media/markdown.js')); w.eval(read('media/webview.js'));
  const post = (data: unknown) => w.dispatchEvent(new w.MessageEvent('message', { data }));
  const req = { schemaVersion: 1, kind: 'request', id: 'r', name: 'Create user', method: 'GET', url: 'http://h/', ...request };
  post({ type: 'init', request: req, layout: { response: 'right', size: 50 }, shell: 'bash', details: false, ...extra });
  const d = w.document as Document; const $ = (id: string) => d.getElementById(id) as any;
  const button = (text: string, within: Element = d.body) => [...within.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;
  const type = (el: any, value: string) => { el.value = value; el.dispatchEvent(new w.Event('input', { bubbles: true })); };
  const key = (el: any, k: string) => el.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true }));
  const last = (t: string) => [...sent].reverse().find((m) => m.type === t);
  const respond = (r: Record<string, unknown>) => post({ type: 'response', response: { status: 200, statusText: 'OK', headers: [['content-type', 'text/plain']], body: '', size: 0, timeMs: 3, ...r } });
  const tab = (name: string) => button(name, $('resBody').querySelector('[role=tablist]')).click();
  return { w, d, $, sent, post, button, type, key, last, respond, tab };
}
const wait = () => new Promise((ok) => setTimeout(ok, 200));

describe('request editor webview', () => {
  it('method is a dropdown that also takes free text, and Enter in the URL sends', async () => {
    const v = open();
    expect([...v.d.querySelectorAll('#methods option')].map((o) => o.textContent)).toEqual(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
    v.type(v.$('method'), 'purge'); await wait(); expect(v.last('update').request.method).toBe('PURGE');
    v.type(v.$('url'), 'http://h/x'); v.key(v.$('url'), 'Enter'); expect(v.last('send').request).toMatchObject({ method: 'PURGE', url: 'http://h/x' });
  });

  it('JSON body is shown pretty when valid, invalid JSON shows an error and still sends, comments are tolerated', () => {
    const body = (text: string) => { const v = open({ body: { mode: 'json', text } }); v.button('Body', v.$('tabs')).click(); return { v, area: v.$('pane').querySelector('textarea'), warn: () => v.$('pane').querySelector('.warn').textContent }; };
    const ok = body('{"a":[1]}'); expect(ok.area.value).toBe('{\n  "a": [\n    1\n  ]\n}'); expect(ok.warn()).toBe('');
    const note = body('{ // why\n "u": "http://x" /* y */ }'); expect(note.area.value).toContain('// why'); expect(note.warn()).toBe('');
    const bad = body('{"a":'); expect(bad.warn()).toContain('Invalid JSON'); bad.v.$('send').click(); expect(bad.v.last('send').request.body.text).toBe('{"a":');
  });

  it('status line has a coloured class per status family, time, size, certificate, and labels transport errors', () => {
    const v = open(); const css = read('media/webview.css');
    for (const [status, cls] of [[204, 's2'], [302, 's3'], [404, 's4'], [503, 's5']] as const) { v.respond({ status, size: 9, timeline: { certUsed: 'client-a' } }); expect(v.$('status').className).toBe(cls); expect(v.$('status').textContent).toContain(`${status} OK  3 ms  9 B  cert: client-a`); }
    for (const c of ['.s2{', '.s3{', '.s4,.s5,.sE{']) expect(css).toContain(c);
    v.respond({ status: 0, error: 'connect ECONNREFUSED' }); expect(v.$('status').className).toBe('sE'); expect(v.$('status').textContent).toBe('ERR connect ECONNREFUSED');
  });

  it('body view: pretty and raw, highlighted JSON, indented XML, image preview, search, and nothing is executed', () => {
    const v = open();
    v.respond({ body: '{"k":"<img src=x onerror=alert(1)>","n":5}', pretty: true });
    const pre = () => v.$('resBody').querySelector('pre') as HTMLElement;
    expect(pre().textContent).toContain('\n  "n": 5'); expect([...pre().querySelectorAll('span')].map((s) => s.className)).toEqual(['tKey', 'tStr', 'tKey', 'tNum']); expect(pre().querySelector('img')).toBeNull();
    v.type(v.$('resBody').querySelector('input[aria-label="Search in body"]'), 'IMG'); expect([...pre().querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['img']); expect(v.$('resBody').textContent).toContain('1 found');
    v.button('Raw', v.$('resBody')).click(); expect(pre().textContent).toBe('{"k":"<img src=x onerror=alert(1)>","n":5}'); expect(pre().querySelector('span')).toBeNull();
    const x = open(); x.respond({ body: '<a><b>1</b></a>', xml: true }); expect(x.$('resBody').querySelector('pre').textContent).toBe('<a>\n  <b>1</b>\n</a>');
    const t = open(); t.respond({ body: '<script>alert(1)</script>' }); expect(t.$('resBody').querySelector('pre').textContent).toBe('<script>alert(1)</script>'); expect(t.d.querySelector('#resBody script')).toBeNull();
    const i = open(); i.respond({ image: 'data:image/png;base64,AA==' }); i.tab('Preview'); expect(i.$('resBody').querySelector('img').src).toBe('data:image/png;base64,AA==');
  });

  it('copy buttons for body, headers, URL and curl, open in editor and save to file', () => {
    const v = open(); v.respond({ body: '{"a":1}', pretty: true, headers: [['x-a', 'b']] });
    v.button('Copy', v.$('resBody')).click(); expect(v.last('copy')).toMatchObject({ what: 'shown', text: v.$('resBody').querySelector('pre').textContent });
    v.button('Open in editor', v.$('resBody')).click(); v.button('Save to file', v.$('resBody')).click(); v.tab('Headers'); v.button('Copy headers', v.$('resBody')).click(); v.$('copyUrl').click(); v.$('copyCurl').click();
    expect(v.sent.map((m) => (m.what ? `${m.type}:${m.what}` : m.type))).toEqual(expect.arrayContaining(['openResponse', 'saveResponse', 'copy:headers', 'copy:url', 'copyCurl']));
  });

  it('HTML preview is a sandbox without scripts or network; hex, base64, audio and PDF views; filter is sent to the extension', () => {
    const v = open(); v.respond({ html: '<script>x()</script><img src="http://evil/p.png">' }); v.tab('Preview');
    const f = v.$('resBody').querySelector('iframe'); expect(f.getAttribute('sandbox')).toBe(''); expect(f.srcdoc.startsWith('<meta http-equiv="Content-Security-Policy" content="default-src \'none\';')).toBe(true);
    v.respond({ hex: '00000000  00 ff', base64: 'AP8=' }); v.tab('Hex'); expect(v.$('resBody').textContent).toContain('00 ff'); expect(v.$('resBody').textContent).toContain('AP8=');
    v.tab('Filter'); v.type(v.$('resBody').querySelector('input'), '$.a'); expect(v.last('filter').path).toBe('$.a');
    v.respond({ audio: 'data:audio/wav;base64,AA==' }); v.tab('Preview'); expect(v.$('resBody').querySelector('audio').controls).toBe(true);
    v.respond({ pdf: true }); v.tab('Preview'); v.button('Open PDF in the system viewer', v.$('resBody')).click(); expect(v.last('openPdf')).toBeTruthy();
  });

  it('a scenario shows the expected status and the last result with its reason', () => {
    const v = open({ assertions: [{ type: 'status', equals: 201 }] }, { last: { status: 'FAIL', reason: 'expected 201, got 500', at: Date.now() } });
    expect(v.$('scenario').textContent).toContain('Expected status 201'); expect(v.$('scenario').textContent).toContain('Last result: FAIL - expected 201, got 500');
  });

  it('empty and error states offer the next action', () => {
    const v = open();
    expect(v.$('resBody').textContent).toContain('Press Send');
    v.post({ type: 'banners', banners: [{ text: 'No environment. Variables like {{base_url}} are undefined.', action: 'createEnv', label: 'Create environment' }] });
    v.button('Create environment').click(); expect(v.last('createEnv')).toBeTruthy(); expect(v.button('Use a full URL')).toBeTruthy();
    v.post({ type: 'curl', text: 'curl', note: '', missing: ['base_url'], generated: [] }); expect(v.$('warn').textContent).toContain('Undefined variables: base_url');
    v.respond({ status: 0, error: 'TLS verification failed (SELF_SIGNED)', tlsFailed: true }); v.button('Send once without verify').click(); expect(v.last('sendInsecure')).toBeTruthy();
    v.respond({ status: 302, redirect: 'http://h/b' }); v.button('Follow redirects').click(); expect(v.last('send').request.settings.followRedirects).toBe(true);
    v.respond({ truncated: true }); expect(v.button('Open in editor')).toBeTruthy();
    v.post({ type: 'curl', text: 'No curl command: bad URL', missing: [], generated: [] }); expect(v.$('curlText').textContent).toBe('No curl command: bad URL');
  });

  it('first open shows no more than six controls beyond the response; advanced panels are closed', () => {
    const v = open();
    const shown = [...v.d.querySelectorAll('button,input,select,textarea,summary')].filter((e) => !e.closest('#resCard') && !e.parentElement!.closest('details:not([open])') || e.matches('details > summary') && !e.parentElement!.parentElement!.closest('details:not([open])'));
    expect(shown.length, shown.map((e) => e.id || e.textContent).join()).toBeLessThanOrEqual(6);
    expect(v.$('details').open).toBe(false); expect(v.$('more').open).toBe(false);
  });
});
