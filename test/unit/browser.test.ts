// Layout and accessibility in a real browser through the local ClaudeTester daemon (headed).
// usage: EAPI_BROWSER=1 npx vitest run test/unit/browser.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';

const runner = process.env.EAPI_TESTER ?? 'E:/ClaudeTester/run.js';
const out = path.resolve(process.env.EAPI_BROWSER_OUT ?? 'F:/TrashCache/eapi-harness');
const on = !!process.env.EAPI_BROWSER && fs.existsSync(runner);
const t = (tool: string, args: object = {}) => JSON.parse(execFileSync('node', [runner, tool, JSON.stringify({ ...args, project: 'entity-api-client' })], { encoding: 'utf8', maxBuffer: 1 << 26 }));
const js = (code: string) => t('evaluate_js', { code }).result;
const load = (page: string, hash = '') => { t('navigate', { url: `file:///${out.replace(/\\/g, '/')}/${page}.html?${Date.now()}${hash}` }); t('wait_ms', { ms: 250 }); };
const axeSerious = `(async()=>JSON.stringify((await axe.run()).violations.filter(v=>v.impact==='serious'||v.impact==='critical').map(v=>v.id+' '+v.nodes[0].target)))()`;
const where = () => String(js(`(document.activeElement.id||document.activeElement.tagName)+':'+(document.activeElement.textContent||'').trim()`));
const tabTo = (start: string) => { for (let i = 0; i < 40; i++) { if (where().startsWith(start)) return true; t('key_press', { key: 'Tab' }); } return false; };

describe.skipIf(!on)('webviews in a browser', () => {
  beforeAll(() => { execFileSync('node', [path.resolve(__dirname, '../webview/build.js'), out]); t('launch_browser', { headless: false }); }, 120000);
  afterAll(() => { t('close_browser'); fs.rmSync(out, { recursive: true, force: true }); }, 60000);

  it('no clipped controls or horizontal scroll at 400, 800 and 1400 px in every card position', () => {
    const bad: string[] = [];
    for (const width of [400, 800, 1400]) {
      t('set_viewport_size', { width, height: 800 }); load('request-dark', '#open'); js(`document.getElementById('send').click()`); t('wait_ms', { ms: 200 });
      for (const pos of ['right', 'left', 'top', 'bottom']) {
        const r = js(`(()=>{const s=document.getElementById('layoutSel');s.value='${pos}';s.dispatchEvent(new Event('change'));
          const out=[...document.querySelectorAll('button,input,select,textarea,summary')].filter(e=>e.checkVisibility()&&(e.getBoundingClientRect().right>innerWidth+1||e.getBoundingClientRect().left<-1)).map(e=>e.id||e.textContent);
          if(document.documentElement.scrollWidth>innerWidth)out.push('hscroll');return JSON.stringify(out)})()`);
        if (r !== '[]') bad.push(`${width} ${pos} ${r}`);
      }
    }
    expect(bad).toEqual([]);
  }, 170000);

  it('automated axe check has no serious issue in light, dark and high contrast on every webview', () => {
    const bad: string[] = [];
    t('set_viewport_size', { width: 1000, height: 700 });
    for (const theme of ['light', 'dark', 'hc']) for (const page of ['request', 'run', 'log']) {
      load(`${page}-${theme}`, '#open'); if (page === 'request') { js(`document.getElementById('send').click()`); t('wait_ms', { ms: 200 }); }
      const r = js(axeSerious); if (r !== '[]') bad.push(`${page} ${theme} ${r}`);
    }
    expect(bad).toEqual([]);
  }, 170000);

  it('keyboard only: sends, edits and reaches every part of a request', () => {
    t('set_viewport_size', { width: 1000, height: 700 }); load('request-light');
    expect(tabTo('send:')).toBe(true); t('key_press', { key: 'Enter' }); t('wait_ms', { ms: 300 });
    expect(js(`document.getElementById('status').textContent`)).toContain('201'); expect(js(`document.getElementById('live').textContent`)).toBe('Response 201');
    expect(tabTo('url:')).toBe(true); t('key_press', { key: 'End' }); t('key_press', { key: 'x' }); expect(js(`document.getElementById('url').value`)).toMatch(/x$/);
    expect(tabTo('SUMMARY:Request details')).toBe(true); t('key_press', { key: 'Enter' }); t('key_press', { key: 'Tab' }); t('key_press', { key: 'ArrowRight' }); expect(where()).toBe('BUTTON:Body');
    expect(tabTo('splitter:')).toBe(true); t('key_press', { key: 'ArrowLeft' }); expect(Number(js(`document.getElementById('splitter').getAttribute('aria-valuenow')`))).not.toBe(50);
    expect(tabTo('SUMMARY:More')).toBe(true); t('key_press', { key: 'Enter' }); t('key_press', { key: 'Tab' }); t('key_press', { key: 'Escape' }); expect(where()).toBe('SUMMARY:More');
  }, 170000);
});
