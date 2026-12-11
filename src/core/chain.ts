import { jsonPath } from './jsonpath';
import type { RefFn } from './vars';

export interface StoredResponse { status: number; headers: [string, string][]; body: string; at: number }
const RE = /\{\{\s*req\.([^.}\s]+)\.response\.([^}]*?)\s*\}\}/g;
// Names of requests referenced by `{{req.<id|name>.response...}}` in a text (FR-039); references go by id so renames keep working.
export const referenced = (text: string): string[] => [...new Set([...text.matchAll(RE)].map((m) => m[1]))];
export function makeRef(lookup: (idOrName: string) => StoredResponse | undefined): RefFn {
  return (full) => {
    const m = /^req\.([^.]+)\.response\.(.+)$/.exec(full); if (!m) return undefined; const r = lookup(m[1]); if (!r) return undefined; const what = m[2];
    if (what === 'status') return String(r.status);
    if (what.startsWith('headers.')) return r.headers.find(([k]) => k.toLowerCase() === what.slice(8).toLowerCase())?.[1];
    if (what === 'body') return r.body;
    if (what.startsWith('body.')) { try { const v = jsonPath(JSON.parse(r.body), what.slice(5))[0]; return v === undefined ? undefined : typeof v === 'string' ? v : JSON.stringify(v); } catch { return undefined; } }
    return undefined;
  };
}
