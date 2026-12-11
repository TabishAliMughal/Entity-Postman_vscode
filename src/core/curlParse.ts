import type { KV } from './types';
export interface ParsedCurl { method: string; url: string; headers: KV[]; body?: string; form?: KV[]; user?: string; insecure: boolean; follow: boolean; maxTime?: number; unknown: string[] }

export function tokenize(s: string): string[] {
  const out: string[] = []; let cur = ''; let has = false; let i = 0;
  s = s.replace(/\\\r?\n|\^\r?\n|`\r?\n/g, ' ');
  while (i < s.length) {
    const c = s[i];
    if (c === "'") { const e = s.indexOf("'", i + 1); const end = e < 0 ? s.length : e; cur += s.slice(i + 1, end); i = end + 1; has = true; }
    else if (c === '"') { i++; has = true; while (i < s.length && s[i] !== '"') { if (s[i] === '\\' && /["\\$`]/.test(s[i + 1] ?? '')) i++; cur += s[i++]; } i++; }
    else if (c === '$' && s[i + 1] === "'") { i += 2; has = true; while (i < s.length && s[i] !== "'") { if (s[i] === '\\') { const n = s[++i]; cur += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n; i++; } else cur += s[i++]; } i++; }
    else if (/\s/.test(c)) { if (has || cur) out.push(cur); cur = ''; has = false; i++; }
    else if (c === '\\') { cur += s[i + 1] ?? ''; i += 2; has = true; }
    else { cur += c; i++; has = true; }
  }
  if (has || cur) out.push(cur);
  return out;
}

export function parseCurl(cmd: string): ParsedCurl {
  const t = tokenize(cmd.trim()); const r: ParsedCurl = { method: '', url: '', headers: [], insecure: false, follow: false, unknown: [] };
  if (/^curl(\.exe)?$/i.test(t[0] ?? '')) t.shift();
  const data: string[] = [];
  for (let i = 0; i < t.length; i++) {
    const a = t[i]; const next = () => t[++i] ?? '';
    switch (a) {
      case '-X': case '--request': r.method = next().toUpperCase(); break;
      case '-H': case '--header': { const h = next(); const k = h.indexOf(':'); if (k > 0) r.headers.push({ name: h.slice(0, k).trim(), value: h.slice(k + 1).trim(), enabled: true }); else if (h.endsWith(';')) r.headers.push({ name: h.slice(0, -1), value: '', enabled: true }); break; }
      case '-d': case '--data': case '--data-raw': case '--data-binary': case '--data-ascii': data.push(next()); break;
      case '-F': case '--form': case '--form-string': { const f = next(); const k = f.indexOf('='); (r.form ??= []).push({ name: f.slice(0, k), value: f.slice(k + 1), enabled: true }); break; }
      case '-u': case '--user': r.user = next(); break;
      case '-b': case '--cookie': r.headers.push({ name: 'Cookie', value: next(), enabled: true }); break;
      case '-A': case '--user-agent': r.headers.push({ name: 'User-Agent', value: next(), enabled: true }); break;
      case '-e': case '--referer': r.headers.push({ name: 'Referer', value: next(), enabled: true }); break;
      case '-k': case '--insecure': r.insecure = true; break;
      case '-L': case '--location': r.follow = true; break;
      case '-I': case '--head': r.method = 'HEAD'; break;
      case '--compressed': case '-s': case '--silent': case '-S': case '-i': case '-v': case '--globoff': case '-g': break;
      case '--max-time': case '-m': r.maxTime = Number(next()); break;
      case '--url': r.url = next(); break;
      default:
        if (a.startsWith('-')) r.unknown.push(a); else if (!r.url) r.url = a; else r.unknown.push(a);
    }
  }
  if (data.length) r.body = data.join('&');
  if (!r.method) r.method = r.body || r.form ? 'POST' : 'GET';
  return r;
}
