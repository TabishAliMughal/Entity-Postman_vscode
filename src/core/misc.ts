import { createHash, randomBytes } from 'node:crypto';
import type { WireResponse } from './types';

// tRPC batch URL helper (FR-150)
export function trpcBatchUrl(base: string, calls: { path: string; input?: unknown }[]): string {
  const u = new URL(base.replace(/\/+$/, '') + '/' + calls.map((c) => c.path).join(',')); u.searchParams.set('batch', '1');
  u.searchParams.set('input', JSON.stringify(Object.fromEntries(calls.map((c, i) => [String(i), { json: c.input ?? null }])))); return u.toString();
}
export function trpcDecode(body: string): unknown[] { const j = JSON.parse(body); return (Array.isArray(j) ? j : [j]).map((x) => (x.error ? { error: x.error.json?.message ?? x.error } : x.result?.data?.json ?? x.result?.data)); }

// gRPC-Web framing (FR-150): 1 flag byte + 4 byte length; flag 0x80 marks trailers. Text mode is base64 of the same frames.
export function grpcWebFrame(msg: Buffer): Buffer { const h = Buffer.alloc(5); h.writeUInt32BE(msg.length, 1); return Buffer.concat([h, msg]); }
export function grpcWebParse(buf: Buffer, text = false): { messages: Buffer[]; trailers: Record<string, string> } {
  if (text) buf = Buffer.from(buf.toString('latin1'), 'base64'); const messages: Buffer[] = []; let trailers: Record<string, string> = {};
  for (let o = 0; o + 5 <= buf.length;) { const f = buf[o]; const n = buf.readUInt32BE(o + 1); const body = buf.subarray(o + 5, o + 5 + n); o += 5 + n; if (f & 0x80) trailers = Object.fromEntries(body.toString().split(/\r\n/).filter(Boolean).map((l) => { const i = l.indexOf(':'); return [l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim()]; })); else messages.push(body); }
  return { messages, trailers };
}

// Snapshot tests (FR-144): compare a response to a saved example, ignoring listed JSON paths/keys.
export function snapshotDiff(example: { status: number; body: string }, res: WireResponse, ignore: string[] = []): string[] {
  const out: string[] = []; if (example.status !== res.status) out.push(`status: expected ${example.status}, got ${res.status}`);
  const strip = (v: unknown, path: string): unknown => { if (Array.isArray(v)) return v.map((x, i) => strip(x, `${path}[${i}]`)); if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !ignore.includes(k) && !ignore.includes(`${path}.${k}`)).map(([k, x]) => [k, strip(x, `${path}.${k}`)])); return v; };
  const walk = (a: unknown, b: unknown, p: string) => { if (JSON.stringify(a) === JSON.stringify(b)) return; if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) { for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) walk((a as never)[k], (b as never)[k], `${p}${Array.isArray(a) ? `[${k}]` : `.${k}`}`); } else out.push(`${p}: expected ${JSON.stringify(a)}, got ${JSON.stringify(b)}`); };
  try { walk(strip(JSON.parse(example.body), '$'), strip(JSON.parse(res.body.toString('utf8')), '$'), '$'); } catch { if (example.body !== res.body.toString('utf8')) out.push('body differs (not JSON)'); }
  return out;
}

// Table/chart view data (FR-146)
export function tableOf(json: string): { columns: string[]; rows: unknown[][] } | undefined {
  let d: unknown; try { d = JSON.parse(json); } catch { return; } if (!Array.isArray(d) || !d.length || typeof d[0] !== 'object' || d[0] === null) return;
  const cols = [...new Set(d.flatMap((r) => Object.keys(r as object)))]; return { columns: cols, rows: d.map((r) => cols.map((c) => (r as Record<string, unknown>)[c])) };
}
export function barChartSvg(values: { label: string; v: number }[], w = 480, h = 200): string {
  const max = Math.max(...values.map((x) => x.v), 1); const bw = w / values.length;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" role="img">${values.map((x, i) => `<rect x="${i * bw + 1}" y="${h - (x.v / max) * (h - 16)}" width="${Math.max(bw - 2, 1)}" height="${(x.v / max) * (h - 16)}" fill="currentColor"><title>${x.label.replace(/[<>&"]/g, '')}: ${x.v}</title></rect>`).join('')}</svg>`;
}

// Docs export (FR-147): static HTML and Markdown, never includes secrets (headers are masked).
const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);
export function docsMarkdown(title: string, tree: { name: string; description?: string; requests: { name: string; method: string; url: string; description?: string; example?: string }[] }[]): string {
  return `# ${title}\n\n` + tree.map((f) => `## ${f.name}\n\n${f.description ?? ''}\n\n` + f.requests.map((r) => `### ${r.name}\n\n\`${r.method} ${r.url}\`\n\n${r.description ?? ''}\n\n${r.example ? `\`\`\`json\n${r.example}\n\`\`\`\n` : ''}`).join('\n')).join('\n');
}
export function docsHtml(title: string, tree: Parameters<typeof docsMarkdown>[1]): string {
  return `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><h1>${esc(title)}</h1>` + tree.map((f) => `<h2>${esc(f.name)}</h2><p>${esc(f.description ?? '')}</p>` + f.requests.map((r) => `<h3>${esc(r.name)}</h3><p><code>${esc(r.method)} ${esc(r.url)}</code></p><p>${esc(r.description ?? '')}</p>${r.example ? `<pre>${esc(r.example)}</pre>` : ''}`).join('')).join('');
}

// Data files for runner iterations (FR-096): CSV with quotes/BOM, or JSON array
export function parseDataFile(text: string): Record<string, string>[] {
  text = text.replace(/^\uFEFF/, ''); if (text.trim().startsWith('[')) return (JSON.parse(text) as Record<string, unknown>[]).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, String(v)])));
  const rows: string[][] = []; let row: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) { const c = text[i]; if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; } else if (c === '"') q = true; else if (c === ',') { row.push(cur); cur = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some((x) => x !== '') || row.length > 1) rows.push(row); row = []; } else cur += c; }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const [head, ...rest] = rows; return rest.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}
export const uid = () => createHash('sha1').update(randomBytes(8)).digest('hex').slice(0, 8);
