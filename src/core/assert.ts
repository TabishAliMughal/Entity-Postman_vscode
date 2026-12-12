import type { Assertion, WireResponse } from './types';
import { jsonPath } from './jsonpath';
import Ajv from 'ajv';

const ajv = new Ajv({ allErrors: true, strict: false });

export interface AssertResult { assertion: Assertion; ok: boolean; reason: string; configError?: boolean }
export interface AssertCtx { correlationSent?: string; correlationHeader?: string }

export function runAssertions(list: Assertion[], res: WireResponse, ctx: AssertCtx = {}): AssertResult[] {
  const text = res.body.toString('utf8');
  const hdr = (n: string) => res.headers.find(([k]) => k.toLowerCase() === n.toLowerCase())?.[1];
  return list.map((a): AssertResult => {
    try {
      switch (a.type) {
        case 'status': {
          if (a.in) return { assertion: a, ok: a.in.includes(res.status), reason: a.in.includes(res.status) ? 'ok' : `expected one of ${a.in.join(', ')}, got ${res.status}` };
          return { assertion: a, ok: res.status === a.equals, reason: res.status === a.equals ? 'ok' : `expected ${a.equals}, got ${res.status}` };
        }
        case 'bodyRegex': { const ok = new RegExp(a.pattern).test(text); return { assertion: a, ok, reason: ok ? 'ok' : `body does not match /${a.pattern}/` }; }
        case 'jsonPath': {
          const hits = jsonPath(JSON.parse(text), a.path);
          if (a.exists !== undefined) { const ok = (hits.length > 0) === a.exists; return { assertion: a, ok, reason: ok ? 'ok' : `${a.path} ${hits.length ? 'exists' : 'is missing'}` }; }
          const ok = hits.length > 0 && JSON.stringify(hits[0]) === JSON.stringify(a.equals);
          return { assertion: a, ok, reason: ok ? 'ok' : `${a.path} expected ${JSON.stringify(a.equals)}, got ${hits.length ? JSON.stringify(hits[0]) : 'nothing'}` };
        }
        case 'header': {
          const v = hdr(a.name);
          if (v === undefined) return { assertion: a, ok: false, reason: `header ${a.name} missing` };
          if (a.equals !== undefined) return { assertion: a, ok: v === a.equals, reason: v === a.equals ? 'ok' : `${a.name} expected "${a.equals}", got "${v}"` };
          const ok = new RegExp(a.matches ?? '').test(v); return { assertion: a, ok, reason: ok ? 'ok' : `${a.name} "${v}" does not match /${a.matches}/` };
        }
        case 'jsonSchema': {
          const validate = ajv.compile(a.schema as object); const ok = validate(JSON.parse(text));
          return { assertion: a, ok, reason: ok ? 'ok' : `schema: ${(validate.errors ?? []).slice(0, 5).map((e) => `${e.instancePath || '/'} ${e.message}`).join('; ')}` };
        }
        case 'timeUnder': return { assertion: a, ok: res.timeMs < a.ms, reason: res.timeMs < a.ms ? 'ok' : `took ${res.timeMs} ms, limit ${a.ms} ms` };
        case 'sizeUnder': return { assertion: a, ok: res.body.length < a.bytes, reason: res.body.length < a.bytes ? 'ok' : `size ${res.body.length} B, limit ${a.bytes} B` };
        case 'correlationEcho': {
          const echoed = hdr(ctx.correlationHeader ?? 'x-request-id'); const got = echoed === undefined ? 'none' : echoed === ctx.correlationSent ? 'same' : 'replaced';
          return { assertion: a, ok: got === a.expect, reason: got === a.expect ? 'ok' : `correlation id expected ${a.expect}, was ${got}` };
        }
      }
    } catch (e) { return { assertion: a, ok: false, configError: true, reason: `assertion error: ${(e as Error).message}` }; }
  });
}
