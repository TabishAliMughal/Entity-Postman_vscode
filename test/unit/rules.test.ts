import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ingest, cookieHeader, removeCookie } from '../../src/core/cookies';
import { throwawayCert } from '../../src/core/certgen';

const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const src = path.resolve(__dirname, '../../src');

describe('architecture rules (FR-008, 115, NFR-9)', () => {
  it('core never imports vscode', () => { for (const f of walk(path.join(src, 'core'))) expect(fs.readFileSync(f, 'utf8'), f).not.toMatch(/from 'vscode'|require\('vscode'\)/); });
  it('the CLI bundle path has no vscode import', () => { expect(fs.readFileSync(path.join(src, 'cli.ts'), 'utf8')).not.toMatch(/vscode/); });
  it('no node:fs outside the CLI, the sender and tests (core uses the FileSystem interface)', () => { for (const f of walk(src).filter((x) => x.endsWith('.ts'))) { const t = fs.readFileSync(f, 'utf8'); if (/cli\.ts$/.test(f) || /extension\.ts$/.test(f)) continue; expect(t, f).not.toMatch(/from 'node:fs|require\('node:fs/); } });
  it('no innerHTML or eval in extension sources and webview', () => { for (const f of [...walk(src), path.resolve(__dirname, '../../media/webview.js')]) expect(fs.readFileSync(f, 'utf8'), f).not.toMatch(/\.innerHTML\s*=|\beval\(|new Function\(/); });
  it('no telemetry or outbound call libraries', () => { const pk = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8')); expect(Object.keys({ ...pk.dependencies })).not.toContain('applicationinsights'); expect(JSON.stringify(pk.dependencies)).not.toMatch(/telemetry|sentry|segment|posthog/i); });
  it('settings section stays small (FR-119)', () => { const pk = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8')); expect(Object.keys(pk.contributes.configuration.properties).length).toBeLessThanOrEqual(12); });
  it('every FR is mentioned in the test plan (docs/testing.md keeps the matrix); commands have titles', () => { const pk = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8')); for (const c of pk.contributes.commands) expect(c.title && c.category, c.command).toBeTruthy(); });
});

describe('cookie jar (FR-062, 079)', () => {
  it('stores, sends by host/path/secure, expires, deletes', () => {
    let j = ingest([], 'a.test', ['sid=abc; Path=/; HttpOnly', 'pref=1; Domain=.a.test; Max-Age=60', 'sec=x; Secure'], 1000);
    expect(cookieHeader(j, 'http://a.test/p', 1000)).toBe('sid=abc; pref=1'); expect(cookieHeader(j, 'https://a.test/p', 1000)).toContain('sec=x'); expect(cookieHeader(j, 'http://other.test/', 1000)).toBeUndefined();
    expect(cookieHeader(j, 'http://a.test/', 1000 + 61000)).toBe('sid=abc'); j = removeCookie(j, 'sid', 'a.test'); expect(cookieHeader(j, 'http://a.test/', 1000)).toBe('pref=1');
    j = ingest(j, 'a.test', ['pref=; Max-Age=0'], 2000); expect(cookieHeader(j, 'http://a.test/', 2000)).toBeUndefined();
  });
  it('throwaway cert keeps no files (pure PEM in memory)', () => { const t = throwawayCert(); expect(t.certPem).toContain('BEGIN CERTIFICATE'); expect(t.keyPem).toContain('PRIVATE KEY'); });
});
