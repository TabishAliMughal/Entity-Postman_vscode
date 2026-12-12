export interface VarInfo { name: string; scope: string; preview: string }

// Finds an open `{{` before the cursor so completion can replace the partial name (FR-032).
export function openBrace(text: string, pos: number): { from: number; prefix: string } | undefined {
  const before = text.slice(0, pos); const i = before.lastIndexOf('{{'); if (i < 0 || before.indexOf('}}', i) >= 0) return undefined;
  const prefix = before.slice(i + 2); return /^[\w.$-]*$/.test(prefix) ? { from: i + 2, prefix } : undefined;
}
export const complete = (text: string, pos: number, vars: VarInfo[]): { from: number; items: VarInfo[] } | undefined => {
  const o = openBrace(text, pos); if (!o) return undefined; const p = o.prefix.toLowerCase();
  return { from: o.from, items: vars.filter((v) => v.name.toLowerCase().startsWith(p) || v.name.toLowerCase().includes(p)).slice(0, 50) };
};
// The variable name under the cursor, for hover.
export function varAt(text: string, pos: number): string | undefined {
  for (const m of text.matchAll(/\{\{\s*([^{}\s]+)[^{}]*\}\}/g)) if (pos >= m.index! && pos <= m.index! + m[0].length) return m[1];
  return undefined;
}
