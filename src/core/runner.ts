import type { RequestFile, WireResponse, Extract } from './types';
import { runAssertions, type AssertResult } from './assert';
import { jsonPath } from './jsonpath';

export interface RunRow { id: string; name: string; status: 'PASS' | 'FAIL' | 'SKIP' | 'ERR'; reason: string; httpStatus?: number; ms?: number; results?: AssertResult[] }
export interface RunSummary { rows: RunRow[]; pass: number; fail: number; skip: number; text: string }

export function evaluate(req: RequestFile, res: WireResponse, ctx: { correlationSent?: string; correlationHeader?: string } = {}): RunRow {
  const base = { id: req.id, name: req.name, httpStatus: res.status, ms: res.timeMs };
  if (res.error) {
    const expectsNone = (req.assertions ?? []).some((a) => a.type === 'status' && (a.in?.includes(0) || a.equals === 0));
    if (!expectsNone) return { ...base, status: 'ERR', reason: res.error };
  }
  const assertions = req.assertions ?? (req.expected?.status !== undefined ? [{ type: 'status' as const, equals: req.expected.status }] : []);
  const results = runAssertions(assertions, res, ctx); const bad = results.filter((r) => !r.ok);
  return { ...base, status: bad.length ? 'FAIL' : 'PASS', reason: bad.length ? bad.map((b) => b.reason).join('; ') : assertions.length ? 'all assertions passed' : 'no assertions', results };
}

export function extractVars(list: Extract[] | undefined, res: WireResponse): { variable: string; value: string; scope: 'runtime' | 'environment' }[] {
  const out: { variable: string; value: string; scope: 'runtime' | 'environment' }[] = [];
  for (const e of list ?? []) {
    try {
      let v: unknown;
      if (e.from === 'status') v = res.status;
      else if (e.from === 'header') v = res.headers.find(([k]) => k.toLowerCase() === (e.name ?? '').toLowerCase())?.[1];
      else if (e.from === 'regex') { const m = new RegExp(e.pattern ?? '').exec(res.body.toString('utf8')); v = m?.[1] ?? m?.[0]; }
      else v = jsonPath(JSON.parse(res.body.toString('utf8')), e.path ?? '$')[0];
      if (v !== undefined) out.push({ variable: e.variable, value: typeof v === 'string' ? v : JSON.stringify(v), scope: e.scope });
    } catch { /* extraction problems are non-fatal */ }
  }
  return out;
}

export function summarize(rows: RunRow[]): RunSummary {
  const c = (s: string) => rows.filter((r) => r.status === s).length;
  const pass = c('PASS'); const skip = c('SKIP'); const fail = rows.length - pass - skip;
  return { rows, pass, fail, skip, text: `PASS ${pass} of ${rows.length}, ${skip} skipped${fail ? `, ${fail} failed` : ''}` };
}

const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);
export function junit(s: RunSummary): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="Entity API Client" tests="${s.rows.length}" failures="${s.fail}" skipped="${s.skip}">\n${s.rows.map((r) => `  <testcase name="${esc(r.name)}" time="${((r.ms ?? 0) / 1000).toFixed(3)}">${r.status === 'FAIL' || r.status === 'ERR' ? `<failure message="${esc(r.reason)}"/>` : r.status === 'SKIP' ? `<skipped message="${esc(r.reason)}"/>` : ''}</testcase>`).join('\n')}\n</testsuite>\n`;
}
