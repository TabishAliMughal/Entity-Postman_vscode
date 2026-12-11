// Minimal JSONPath: $, .name, ['name'], [index], [*], .*  . No filters or functions (never evaluates code).
export function jsonPath(data: unknown, path: string): unknown[] {
  if (!path.startsWith('$')) throw new Error('JSONPath must start with $');
  if (/[()?@]/.test(path)) throw new Error('filters and functions are not supported');
  const re = /\.\.?([A-Za-z_$][\w$-]*|\*)|\[(\d+|\*|'[^']*'|"[^"]*")\]/g;
  let nodes: unknown[] = [data]; let pos = 1; let m: RegExpExecArray | null;
  while (pos < path.length) {
    re.lastIndex = pos; m = re.exec(path);
    if (!m || m.index !== pos) throw new Error(`bad JSONPath near "${path.slice(pos)}"`);
    pos = re.lastIndex;
    const key = m[1] ?? m[2];
    const next: unknown[] = [];
    for (const n of nodes) {
      if (key === '*') { if (Array.isArray(n)) next.push(...n); else if (n && typeof n === 'object') next.push(...Object.values(n)); }
      else if (/^\d+$/.test(key) && Array.isArray(n)) { if (+key < n.length) next.push(n[+key]); }
      else { const k = key.replace(/^['"]|['"]$/g, ''); if (n && typeof n === 'object' && !Array.isArray(n) && k in (n as object)) next.push((n as Record<string, unknown>)[k]); }
    }
    nodes = next;
  }
  return nodes;
}
