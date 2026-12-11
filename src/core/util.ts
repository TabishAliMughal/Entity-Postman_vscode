import { randomUUID } from 'node:crypto';
export const uuid = (): string => randomUUID();
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export function slug(name: string): string {
  let s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  if (!s || RESERVED.test(s)) s = `item-${s}`.replace(/-$/, '');
  return s;
}
export function uniqueSlug(base: string, taken: Iterable<string>): string {
  const t = new Set([...taken].map((x) => x.toLowerCase()));
  if (!t.has(base)) return base;
  for (let i = 2; ; i++) if (!t.has(`${base}-${i}`)) return `${base}-${i}`;
}
export const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
