import { SCHEMA_VERSION, type Auth, type Body, type EnvFile, type FolderFile, type KV, type RequestFile, type Assertion } from './types';
import { uuid, isPlainObject } from './util';

export interface ImportedNode { type: 'folder'; folder: FolderFile; children: ImportedNode[]; requests: RequestFile[] }
export interface ImportReport { requests: number; folders: number; unmapped: string[] }
export interface ImportResult { root: ImportedNode; name: string; report: ImportReport }
const MAX_BYTES = 50 * 1024 * 1024;

const kvs = (a: unknown): KV[] => (Array.isArray(a) ? a : []).filter(isPlainObject).map((h) => ({ name: String(h.key ?? ''), value: String(h.value ?? ''), enabled: h.disabled !== true, ...(h.description ? { description: String(h.description) } : {}) }));
const safeName = (s: unknown) => String(s ?? 'Untitled').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\.\.+/g, '.').trim() || 'Untitled';

function convertAuth(a: unknown, rep: ImportReport): Auth | undefined {
  if (!isPlainObject(a)) return undefined; const t = String(a.type); const get = (k: string): string => { const arr = a[t]; const f = Array.isArray(arr) ? arr.find((x) => isPlainObject(x) && x.key === k) : undefined; return isPlainObject(f) ? String(f.value ?? '') : ''; };
  if (t === 'noauth') return { type: 'none' };
  if (t === 'bearer') return { type: 'bearer', token: get('token') };
  if (t === 'basic') return { type: 'basic', username: get('username'), password: get('password') };
  if (t === 'apikey') return { type: 'apiKey', name: get('key'), value: get('value'), in: get('in') === 'query' ? 'query' : 'header' };
  rep.unmapped.push(`auth type ${t}`); return undefined;
}

function convertRequest(item: Record<string, unknown>, rep: ImportReport): RequestFile {
  const r = isPlainObject(item.request) ? item.request : {}; const u = r.url;
  const url = typeof u === 'string' ? u : isPlainObject(u) ? String(u.raw ?? '') : '';
  let body: Body | undefined; const b = isPlainObject(r.body) ? r.body : undefined;
  if (b) {
    if (b.mode === 'raw') { const lang = isPlainObject(b.options) && isPlainObject(b.options.raw) ? String(b.options.raw.language ?? 'text') : 'text'; body = { mode: (['json', 'xml', 'html', 'javascript'].includes(lang) ? lang : 'text') as Body['mode'], text: String(b.raw ?? '') }; }
    else if (b.mode === 'urlencoded') body = { mode: 'form', form: kvs(b.urlencoded) };
    else if (b.mode === 'graphql' && isPlainObject(b.graphql)) body = { mode: 'graphql', query: String(b.graphql.query ?? ''), variables: String(b.graphql.variables ?? '') };
    else if (b.mode === 'formdata') { body = { mode: 'multipart', form: kvs(b.formdata) }; rep.unmapped.push(`multipart body of "${item.name}" kept as fields only`); }
    else if (b.mode) rep.unmapped.push(`body mode ${String(b.mode)}`);
  }
  const assertions: Assertion[] = []; const scripts: { preRequest?: string; postResponse?: string; enabled: boolean } = { enabled: false };
  for (const ev of Array.isArray(item.event) ? item.event : []) {
    if (!isPlainObject(ev) || !isPlainObject(ev.script)) continue; const code = (Array.isArray(ev.script.exec) ? ev.script.exec : []).join('\n');
    if (ev.listen === 'test') {
      const m = /pm\.response\.to\.have\.status\((\d+)\)|pm\.expect\(pm\.response\.code\)\.to\.(?:eql|equal)\((\d+)\)/.exec(code);
      if (m && code.split('\n').filter((l) => l.trim()).length <= 4) assertions.push({ type: 'status', equals: Number(m[1] ?? m[2]) }); else { scripts.postResponse = code; rep.unmapped.push(`test script of "${item.name}" kept disabled`); }
    } else if (ev.listen === 'prerequest') { scripts.preRequest = code; rep.unmapped.push(`pre-request script of "${item.name}" kept disabled`); }
  }
  rep.requests++;
  return { schemaVersion: SCHEMA_VERSION, kind: 'request', id: uuid(), name: String(item.name ?? 'Request'), method: String(r.method ?? 'GET').toUpperCase(), url, headers: kvs(r.header), ...(body ? { body } : {}), ...(convertAuth(r.auth, rep) ? { auth: convertAuth(r.auth, rep) } : {}), ...(r.description ? { description: String(isPlainObject(r.description) ? r.description.content : r.description) } : {}), ...(assertions.length ? { assertions } : {}), ...(scripts.preRequest || scripts.postResponse ? { scripts } : {}) } as RequestFile;
}

function convertItems(items: unknown[], rep: ImportReport): { children: ImportedNode[]; requests: RequestFile[] } {
  const children: ImportedNode[] = []; const requests: RequestFile[] = [];
  items.forEach((it, idx) => {
    if (!isPlainObject(it)) return;
    if (Array.isArray(it.item)) {
      rep.folders++; const sub = convertItems(it.item, rep); const auth = convertAuth(it.auth, rep);
      children.push({ type: 'folder', folder: { schemaVersion: SCHEMA_VERSION, kind: 'folder', id: uuid(), name: safeName(it.name), order: (idx + 1) * 1024, ...(auth ? { defaults: { auth } } : {}) }, ...sub });
    } else { const r = convertRequest(it, rep); r.name = safeName(r.name); r.order = (idx + 1) * 1024; requests.push(r); }
  });
  return { children, requests };
}

export function importPostmanCollection(text: string): ImportResult {
  if (text.length > MAX_BYTES) throw new Error('file too large to import');
  const j = JSON.parse(text); if (!isPlainObject(j) || !Array.isArray(j.item)) throw new Error('not a Postman collection (no "item" array)');
  const rep: ImportReport = { requests: 0, folders: 0, unmapped: [] }; const info = isPlainObject(j.info) ? j.info : {};
  const { children, requests } = convertItems(j.item, rep); const auth = convertAuth(j.auth, rep);
  return { name: safeName(info.name), report: rep, root: { type: 'folder', folder: { schemaVersion: SCHEMA_VERSION, kind: 'folder', id: uuid(), name: safeName(info.name), ...(auth ? { defaults: { auth } } : {}) }, children, requests } };
}

export function importPostmanEnv(text: string): EnvFile {
  const j = JSON.parse(text); if (!isPlainObject(j) || !Array.isArray(j.values)) throw new Error('not a Postman environment');
  return { schemaVersion: SCHEMA_VERSION, kind: 'environment', id: uuid(), name: safeName(j.name), variables: j.values.filter(isPlainObject).map((v) => ({ name: String(v.key), value: v.type === 'secret' ? '' : String(v.value ?? ''), ...(v.type === 'secret' ? { secret: true } : {}) })) };
}

type ReqNode = { type: 'request'; r: RequestFile } | { type: 'folder'; f: FolderFile; kids: ExportKid[] };
export type ExportKid = ReqNode;
const toKv = (l?: KV[]) => (l ?? []).map((h) => ({ key: h.name, value: h.value, ...(h.enabled === false ? { disabled: true } : {}) }));
export function exportPostman(name: string, kids: ExportKid[]): string {
  const conv = (k: ExportKid): unknown => {
    if (k.type === 'folder') return { name: k.f.name, item: k.kids.map(conv) };
    const r = k.r; const b = r.body;
    const body = !b || b.mode === 'none' ? undefined : b.mode === 'form' ? { mode: 'urlencoded', urlencoded: toKv(b.form) } : b.mode === 'graphql' ? { mode: 'graphql', graphql: { query: b.query, variables: b.variables } } : { mode: 'raw', raw: b.text ?? '', options: { raw: { language: b.mode === 'text' ? 'text' : b.mode } } };
    return { name: r.name, request: { method: r.method, header: toKv(r.headers), ...(body ? { body } : {}), url: { raw: r.url } } };
  };
  return JSON.stringify({ info: { name, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: kids.map(conv) }, null, 2);
}
