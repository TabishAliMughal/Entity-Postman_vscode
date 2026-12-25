import { createHash, createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { FAKER_NAMES } from './fakerNames';

export type Scopes = { runtime?: Record<string, string>; environment?: Record<string, string>; folder?: Record<string, string>; project?: Record<string, string> };
const ORDER = ['runtime', 'environment', 'folder', 'project'] as const;

export function lookup(name: string, s: Scopes): { value: string; scope: string } | undefined {
  for (const k of ORDER) { const v = s[k]; if (v && Object.prototype.hasOwnProperty.call(v, name)) return { value: v[name], scope: k }; }
}

export const dynamicNames = (): string[] => [...Object.keys(dyn), ...FAKER_NAMES];
let faker: ((name: string) => string | undefined) | undefined;
export const setFaker = (load: (name: string) => string | undefined) => { faker = load; };

// {{$prompt Label}} and {{$password Label}} are asked for once per send (FR-038).
export const promptsIn = (text: string): { key: string; label: string; password: boolean }[] =>
  [...new Map([...text.matchAll(/\{\{\s*\$(prompt|password)\s+([^{}]*?)\s*\}\}/g)].map((m) => [`$${m[1]} ${m[2]}`, { key: `$${m[1]} ${m[2]}`, label: m[2], password: m[1] === 'password' }])).values()];

// Read-only `.env` support (FR-038): KEY=value, optional export, quotes and # comments.
export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of text.replace(/^\uFEFF/, '').matchAll(/^[ \t]*(?:export[ \t]+)?([A-Za-z_][\w.-]*)[ \t]*=[ \t]*("(?:\\.|[^"\\])*"|'[^']*'|[^#\r\n]*)/gm)) {
    const v = m[2].trim();
    out[m[1]] = v.startsWith('"') ? v.slice(1, -1).replace(/\\(.)/g, (_w, c) => (c === 'n' ? '\n' : c)) : v.startsWith("'") ? v.slice(1, -1) : v;
  }
  return out;
}
const dyn: Record<string, () => string> = {
  $guid: () => randomUUID(), $randomUUID: () => randomUUID(),
  $timestamp: () => String(Math.floor(Date.now() / 1000)), $isoTimestamp: () => new Date().toISOString(),
  $date: () => new Date().toISOString().slice(0, 10),
  $randomInt: () => String(randomInt(0, 1000)),
  $randomString: () => randomBytes(6).toString('hex'),
  $randomEmail: () => `${randomBytes(4).toString('hex')}@example.test`,
  $randomIP: () => [1, 2, 3, 4].map(() => randomInt(1, 255)).join('.'),
};

// Template functions: {{$base64 text}}, $sha256, $hmacSha256 key text, $urlEncode. $file is deliberately absent here (needs fs).
function fn(expr: string): string | undefined {
  const m = /^(\$\w+)\s+(.*)$/.exec(expr);
  if (!m) return;
  const [, f, arg] = m;
  if (f === '$base64') return Buffer.from(arg).toString('base64');
  if (f === '$sha256') return createHash('sha256').update(arg).digest('hex');
  if (f === '$urlEncode') return encodeURIComponent(arg);
  if (f === '$hmacSha256') { const [key, ...rest] = arg.split(/\s+/); return createHmac('sha256', key).update(rest.join(' ')).digest('hex'); }
}

export interface ResolveResult { text: string; missing: string[]; cycle?: string[]; used: { name: string; scope: string }[] }

export type RefFn = (ref: string) => string | undefined | null;
export function resolve(text: string, scopes: Scopes, opts: { env?: NodeJS.ProcessEnv; cache?: Map<string, string>; ref?: RefFn; prompts?: Record<string, string> } = {}): ResolveResult {
  const missing: string[] = []; const used: ResolveResult['used'] = []; let cycle: string[] | undefined;
  const cache = opts.cache ?? new Map<string, string>();
  const run = (t: string, stack: string[]): string => {
    // innermost braces first so {{a{{b}}}} resolves b before a
    let prev: string; let cur = t; let guard = 0;
    do {
      prev = cur;
      cur = cur.replace(/\{\{([^{}]*)\}\}/g, (whole, raw: string) => {
        const name = raw.trim();
        if (name.startsWith('req.') && opts.ref) { const v = opts.ref(name); if (v === undefined || v === null) { missing.push(name); return whole; } return v; }
        if (/^\$(prompt|password)\s/.test(name)) return opts.prompts?.[name.replace(/\s+/, ' ')] ?? whole;
        if (name.startsWith('$env.') ) return opts.env?.[name.slice(5)] ?? (missing.push(name), whole);
        if (name.startsWith('$')) {
          const f = fn(name); if (f !== undefined) return f;
          const base = name;
          if (!cache.has(base)) { const v = dyn[base]?.() ?? (FAKER_NAMES.includes(base) ? faker?.(base) : undefined); if (v !== undefined) cache.set(base, v); }
          if (cache.has(base)) return cache.get(base)!;
          missing.push(name); return whole;
        }
        if (stack.includes(name)) { cycle = [...stack, name]; return ''; }
        const hit = lookup(name, scopes);
        if (!hit) { missing.push(name); return whole; }
        used.push({ name, scope: hit.scope });
        return run(hit.value, [...stack, name]);
      });
    } while (cur !== prev && !cycle && ++guard < 20 && /\{\{[^{}]*\}\}/.test(cur) && cur !== prev);
    return cur;
  };
  const out = run(text, []);
  return { text: out, missing: [...new Set(missing)], cycle, used };
}
