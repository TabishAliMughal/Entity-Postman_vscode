// TaskList 104: every requirement (FR) and parity item (P1-P38) is mapped to a test title, or listed as open with the reason.
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.resolve(__dirname, '../..');
const json = <T>(f: string) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')) as T;
const matrix = json<Record<string, string[] | { open: string } | { manual: string }>>('test/coverage.json');
const parity = json<Record<string, string[]>>('test/parity.json');
const sources = ['test/unit', 'test/integration/suite', 'test/integration/driver'].flatMap((d) => fs.readdirSync(path.join(root, d)).filter((f) => f !== 'coverage.test.ts').map((f) => fs.readFileSync(path.join(root, d, f), 'utf8'))).join('\n');

describe('requirement coverage', () => {
  it('lists all 135 requirements and all 38 parity items', () => {
    expect(Object.keys(matrix)).toHaveLength(135); expect(Object.keys(parity)).toHaveLength(38);
    for (const [p, frs] of Object.entries(parity)) for (const fr of frs) expect(matrix[fr], `${p} ${fr}`).toBeDefined();
  });
  it('every mapped test title exists', () => {
    for (const [fr, v] of Object.entries(matrix)) if (Array.isArray(v)) { expect(v.length, fr).toBeGreaterThan(0); for (const t of v) expect(sources.includes(t), `${fr}: no test titled "${t}"`).toBe(true); } else expect('open' in v ? v.open : v.manual, fr).toBeTruthy();
  });
  // the release gate (TaskList 105) runs this with EAPI_GATE=1
  it.skipIf(!process.env.EAPI_GATE)('no requirement is left open', () => { expect(Object.entries(matrix).filter(([, v]) => !Array.isArray(v) && 'open' in v).map(([k]) => k)).toEqual([]); });
});
