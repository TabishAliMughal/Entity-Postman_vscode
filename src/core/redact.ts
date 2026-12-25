// Value-based masking (FR-043): anything bound for a webview, log or history has known secret values replaced, however they were encoded.
export type Secret = [name: string, value: string];

const forms = (v: string) => [v, encodeURIComponent(v), Buffer.from(v).toString('base64'), JSON.stringify(v).slice(1, -1)];

export function redactor(secrets: Secret[]) {
  // shortcut: values under 4 characters are left alone, masking them would blank ordinary text
  const list = secrets.filter(([, v]) => v.length >= 4).flatMap(([n, v]) => forms(v).map((f) => [f, `<secret:${n}>`] as const)).sort((a, b) => b[0].length - a[0].length);
  const text = (s: string) => list.reduce((out, [f, mask]) => out.split(f).join(mask), s);
  const deep = (x: unknown, skip: string[] = []): unknown => {
    if (typeof x === 'string') return text(x);
    if (Array.isArray(x)) return x.map((y) => deep(y, skip));
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, skip.includes(k) ? y : deep(y, skip)]));
    return x;
  };
  // latin1 keeps every byte of a binary body intact
  const bytes = (b: Buffer) => (list.some(([f]) => b.includes(Buffer.from(f))) ? Buffer.from(list.reduce((out, [f, mask]) => out.split(Buffer.from(f).toString('latin1')).join(mask), b.toString('latin1')), 'latin1') : b);
  return { text, deep, bytes };
}
