import type { Auth, FolderFile, KV, RequestFile, WireRequest } from './types';
import { resolve, type Scopes } from './vars';
import { uuid } from './util';

export interface PipelineInput {
  request: RequestFile; folders: FolderFile[]; scopes: Scopes; baseUrl?: string; baseUrlOverride?: string;
  correlationHeader?: string; defaults?: { timeoutSeconds: number }; env?: NodeJS.ProcessEnv;
  secrets?: (name: string) => string | undefined; ref?: import('./vars').RefFn;
  identities?: Record<string, { id?: string; secret?: string }>; prompts?: Record<string, string>;
}
export interface PipelineOutput { wire: WireRequest; missing: string[]; cycle?: string[]; correlationId?: string; generated: { name: string; value: string; locked: true }[]; inheritedAuth?: { from: string; auth: Auth }; skip?: string }

const on = (l?: KV[]) => (l ?? []).filter((x) => x.enabled !== false);

export function joinBase(base: string, path: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return path;
  const b = base.replace(/\/+$/, ''); const p = path.startsWith('/') || path.startsWith('?') ? path : `/${path}`;
  return b + p;
}

export function buildQuery(url: string, params: KV[]): string {
  const [pathPart, ...rest] = url.split('?'); const raw = rest.join('?');
  const existing = raw ? raw.split('&').filter(Boolean) : [];
  const known = new Set(existing.map((p) => decodeURIComponent(p.split('=')[0])));
  const add = on(params).filter((p) => !known.has(p.name)).map((p) => `${encodeURIComponent(p.name)}=${encodeURIComponent(p.value)}`);
  const all = [...existing, ...add];
  return all.length ? `${pathPart}?${all.join('&')}` : pathPart;
}

export function buildWire(i: PipelineInput): PipelineOutput {
  const r = i.request; const missing: string[] = []; let cycle: string[] | undefined;
  const cache = new Map<string, string>();
  const R = (s: string) => { const x = resolve(s, i.scopes, { env: i.env, cache, ref: i.ref, prompts: i.prompts }); missing.push(...x.missing); cycle ??= x.cycle; return x.text; };

  // inheritance: headers from folders (outer to inner) then request; auth from nearest non-inherit
  const hdrs: KV[] = []; let auth: Auth | undefined = r.auth; let from = 'request';
  for (const f of i.folders) hdrs.push(...on(f.defaults?.headers));
  hdrs.push(...on(r.headers));
  if (!auth || auth.type === 'inherit') {
    auth = undefined;
    for (const f of [...i.folders].reverse()) { const a = f.defaults?.auth; if (a && a.type !== 'inherit') { auth = a; from = `folder ${f.name}`; break; } }
  }

  let url = R(r.url);
  const base = i.baseUrlOverride ?? i.baseUrl; if (base) url = joinBase(R(base), url);
  url = buildQuery(url, (r.params ?? []).map((p) => ({ ...p, name: R(p.name), value: R(p.value) })));
  for (const pv of (r as { pathVariables?: KV[] }).pathVariables ?? []) url = url.replace(new RegExp(`(/):${pv.name}(?![\\w-])|\\{${pv.name}\\}`, 'g'), (_m, s) => `${s ?? ''}${encodeURIComponent(R(pv.value))}`);
  if (r.settings?.encodeUrl !== false) url = url.replace(/ /g, '%20');

  const headers: [string, string][] = hdrs.map((h) => [R(h.name), R(h.value)]);
  const generated: PipelineOutput['generated'] = [];
  const has = (n: string) => headers.some(([k]) => k.toLowerCase() === n.toLowerCase());
  const gen = (n: string, v: string) => { if (!has(n)) { headers.push([n, v]); generated.push({ name: n, value: v, locked: true }); } };

  let body: Buffer | undefined; const b = r.body;
  if (b && b.mode !== 'none') {
    if (b.mode === 'form') { body = Buffer.from(on(b.form).map((p) => `${encodeURIComponent(R(p.name))}=${encodeURIComponent(R(p.value))}`).join('&')); gen('Content-Type', 'application/x-www-form-urlencoded'); }
    else if (b.mode === 'graphql') {
      let vars: unknown; try { vars = b.variables ? JSON.parse(R(b.variables)) : undefined; } catch { vars = undefined; }
      body = Buffer.from(JSON.stringify({ query: R(b.query ?? ''), variables: vars, operationName: b.operationName || undefined })); gen('Content-Type', 'application/json');
    } else if (b.mode === 'multipart' || b.mode === 'binary') { /* file bodies are read by the host layer */ }
    else { body = Buffer.from(R(b.text ?? '')); gen('Content-Type', ({ json: 'application/json', xml: 'application/xml', html: 'text/html', javascript: 'application/javascript', text: 'text/plain' } as Record<string, string>)[b.mode]); }
  }

  const sec = (v: unknown) => { const s = String(v ?? ''); const m = /^\{\{(\w+)\}\}$/.exec(s); return m && i.secrets ? (i.secrets(m[1]) ?? R(s)) : R(s); };
  const at = (r as { authTest?: { mode?: string; idMode?: string; secretMode?: string; identity?: string } }).authTest ?? {};
  const wrong = () => `wrong-${uuid().slice(0, 8)}`; // never reuses the real secret (FR-041)
  if (auth && at.mode !== 'none') {
    let a: Auth = { ...auth };
    if (at.mode === 'alternate' && i.identities?.[at.identity ?? '']) { const idn = i.identities[at.identity ?? '']; a = { ...a, id: idn.id ?? a.id, secret: idn.secret ?? a.secret, token: idn.secret ?? a.token, value: idn.secret ?? a.value, username: idn.id ?? a.username, password: idn.secret ?? a.password }; }
    const secretOf = (v: unknown) => (at.mode === 'wrong' ? wrong() : sec(v));
    if (a.type === 'bearer') gen('Authorization', `${a.prefix ?? 'Bearer'} ${secretOf(a.token)}`);
    else if (a.type === 'basic') gen('Authorization', `Basic ${Buffer.from(`${R(String(a.username ?? ''))}:${secretOf(a.password)}`).toString('base64')}`);
    else if (a.type === 'headerPair') {
      const idH = String(a.idHeader ?? 'Client-Id'); const seH = String(a.secretHeader ?? 'Client-Secret');
      const field = (mode: string | undefined, value: string): string | undefined => (mode === 'missing' ? undefined : mode === 'empty' ? '' : mode === 'wrong' ? wrong() : value);
      const idV = field(at.idMode, R(String(a.id ?? ''))); const seV = field(at.mode === 'wrong' ? 'wrong' : at.secretMode, sec(a.secret));
      if (at.mode === 'query') { url += `${url.includes('?') ? '&' : '?'}${encodeURIComponent(idH)}=${encodeURIComponent(idV ?? '')}&${encodeURIComponent(seH)}=${encodeURIComponent(seV ?? '')}`; }
      else { if (idV !== undefined) gen(idH, idV); if (seV !== undefined) gen(seH, seV); }
    } else if (a.type === 'apiKey') { const val = secretOf(a.value); if (a.in === 'query' || at.mode === 'query') url += `${url.includes('?') ? '&' : '?'}${encodeURIComponent(String(a.name))}=${encodeURIComponent(val)}`; else gen(String(a.name ?? 'X-API-Key'), val); }
  }

  const ch = i.correlationHeader ?? 'X-Request-Id'; let correlationId: string | undefined;
  if (ch && !has(ch)) { correlationId = uuid(); gen(ch, correlationId); } else if (ch) correlationId = headers.find(([k]) => k.toLowerCase() === ch.toLowerCase())?.[1];

  let skip: string | undefined;
  for (const s of Array.isArray(r.skipIf) ? r.skipIf : []) {
    if (s.when === 'schemeIs' && url.startsWith(`${s.value}:`)) skip = s.reason;
    if (s.when === 'varMissing' && missing.includes(s.value)) skip = s.reason;
  }

  const st = r.settings ?? {};
  return {
    wire: { method: R(r.method).toUpperCase(), url, headers, body, timeoutMs: (st.timeoutSeconds ?? i.defaults?.timeoutSeconds ?? 60) * 1000, followRedirects: st.followRedirects ?? false, maxRedirects: st.maxRedirects ?? 10, verifyTls: st.verifyTls ?? true },
    missing: [...new Set(missing)], cycle, correlationId, generated, inheritedAuth: auth && from !== 'request' ? { from, auth } : undefined, skip,
  };
}
