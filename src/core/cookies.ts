export interface Cookie { name: string; value: string; domain: string; path: string; expires?: number; secure?: boolean; httpOnly?: boolean }
export type Jar = Cookie[];
export function ingest(jar: Jar, host: string, setCookies: string[], now = Date.now()): Jar {
  let out = [...jar];
  for (const sc of setCookies) {
    const [nv, ...attrs] = sc.split(';'); const i = nv.indexOf('='); if (i < 1) continue; const c: Cookie = { name: nv.slice(0, i).trim(), value: nv.slice(i + 1).trim(), domain: host, path: '/' };
    for (const a of attrs) { const [k, v] = a.split('=').map((x) => x?.trim()); const kk = k.toLowerCase();
      if (kk === 'domain' && v) c.domain = v.replace(/^\./, '').toLowerCase(); else if (kk === 'path' && v) c.path = v; else if (kk === 'max-age' && v) c.expires = now + Number(v) * 1000; else if (kk === 'expires' && v && c.expires === undefined) c.expires = Date.parse(v); else if (kk === 'secure') c.secure = true; else if (kk === 'httponly') c.httpOnly = true; }
    out = out.filter((x) => !(x.name === c.name && x.domain === c.domain && x.path === c.path)); if (c.expires === undefined || c.expires > now) out.push(c);
  }
  return out;
}
export function cookieHeader(jar: Jar, url: string, now = Date.now()): string | undefined {
  const u = new URL(url); const h = u.hostname.toLowerCase();
  const m = jar.filter((c) => (c.expires === undefined || c.expires > now) && (h === c.domain || h.endsWith('.' + c.domain)) && u.pathname.startsWith(c.path) && (!c.secure || u.protocol === 'https:'));
  return m.length ? m.map((c) => `${c.name}=${c.value}`).join('; ') : undefined;
}
export const removeCookie = (jar: Jar, name: string, domain: string): Jar => jar.filter((c) => !(c.name === name && c.domain === domain));
