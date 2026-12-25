// Bundle budget (FR-122), packaging files (FR-123, the part that needs no publisher token) and docs (FR-124).
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as esbuild from 'esbuild';
import { xpath } from '../../src/core/xpath';
import { toCurl } from '../../src/core/curl';

const root = path.resolve(__dirname, '../..');
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8');

describe('package', () => {
  it('eager bundle stays under 2 MB and holds none of the heavy libraries', async () => {
    const r = await esbuild.build({ entryPoints: [path.join(root, 'src/extension.ts')], bundle: true, platform: 'node', format: 'cjs', write: false, metafile: true, minify: true, logLevel: 'silent', external: ['vscode', 'bufferutil', 'utf-8-validate'] });
    expect(r.outputFiles[0].contents.length).toBeLessThan(2 * 1024 * 1024);
    const inputs = Object.keys(r.metafile!.inputs).join('\n');
    for (const heavy of [/@faker-js/, /quickjs/, /@grpc\//, /node_modules\/mqtt\//, /socket\.io-client/, /@modelcontextprotocol/]) expect(inputs).not.toMatch(heavy);
  }, 60000);
  it('NOTICE names every runtime dependency and the licence file is shipped', () => {
    const pkg = JSON.parse(read('package.json')); const notice = read('NOTICE');
    for (const d of Object.keys(pkg.dependencies)) expect(notice, d).toContain(`${d}@`);
    expect(read('LICENSE')).toBeTruthy(); expect(pkg.license).toBeTruthy(); expect(read('.vscodeignore')).not.toMatch(/LICENSE|NOTICE/);
    expect(pkg.publisher + '.' + pkg.name).toBe('TabishAliMughal.entity-api-client'); expect(pkg.displayName).toBe('Entity API Client');
  });
  // docs/ is tracked by the Entity root repository, so a clone of this repository alone does not have it
  it.skipIf(!fs.existsSync(path.join(root, 'docs')))('README links the docs, every link resolves and the pm.* list is published', () => {
    const readme = read('README.md');
    for (const doc of ['usage', 'storage-format', 'security', 'migration', 'pm-supported']) expect(readme).toContain(`](docs/${doc}.md)`);
    for (const f of ['README.md', ...fs.readdirSync(path.join(root, 'docs')).filter((x) => x.endsWith('.md')).map((x) => `docs/${x}`)])
      for (const [, to] of read(f).matchAll(/\]\((?!https?:|#|mailto:)([^)\s#]+)[^)]*\)/g)) expect(fs.existsSync(path.resolve(root, path.dirname(f), to)), `${f} -> ${to}`).toBe(true);
    expect(read('docs/migration.md')).toMatch(/Postman or Thunder Client/); expect(read('docs/pm-supported.md')).toContain('pm.test');
  });
});

describe('response filter and curl for streams', () => {
  it('XPath subset selects elements, attributes and text, and refuses functions (FR-075)', () => {
    const x = '<?xml version="1.0"?><r><a id="1"><b>x &amp; y</b></a><a id="2"/><!-- <a id="3"/> --></r>';
    expect(xpath(x, '/r/a/@id')).toEqual(['1', '2']); expect(xpath(x, '//b/text()')).toEqual(['x & y']); expect(xpath(x, '/r/a[2]')).toEqual(['<a id="2"/>']); expect(xpath(x, '//a[1]/b')).toEqual(['<b>x &amp; y</b>']);
    expect(() => xpath(x, '//a[contains(@id,1)]')).toThrow(/functions/); expect(() => xpath(x, 'a b')).toThrow(); expect(() => xpath('{"no":1}', '/a')).toThrow(/XML/);
  });
  it('a server-sent events request gets curl -N (FR-066)', () => {
    expect(toCurl({ method: 'GET', url: 'http://h/e', headers: [['Accept', 'text/event-stream']], timeoutMs: 1000, followRedirects: false, maxRedirects: 0, verifyTls: true })).toContain(' -N');
  });
});
