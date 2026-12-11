import { parse as parseYaml } from 'yaml';
import { SCHEMA_VERSION, type Body, type FolderFile, type KV, type RequestFile } from './types';
import { importPostmanCollection, type ImportedNode, type ImportResult, type ImportReport } from './postman';
import { isPlainObject, uuid } from './util';

const rep = (): ImportReport => ({ requests: 0, folders: 0, unmapped: [] });
const clean = (s: unknown) => String(s ?? 'Untitled').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\.\.+/g, '.').trim() || 'Untitled';
const folder = (name: string, order?: number): FolderFile => ({ schemaVersion: SCHEMA_VERSION, kind: 'folder', id: uuid(), name: clean(name), ...(order ? { order } : {}) });
const request = (name: string, method: string, url: string, extra: Partial<RequestFile> = {}): RequestFile => ({ schemaVersion: SCHEMA_VERSION, kind: 'request', id: uuid(), name: clean(name), method: method.toUpperCase(), url, ...extra }) as RequestFile;
const root = (name: string, requests: RequestFile[], children: ImportedNode[], report: ImportReport): ImportResult => {
  requests.forEach((r, i) => (r.order = (i + 1) * 1024)); report.requests += 0;
  return { name: clean(name), report, root: { type: 'folder', folder: folder(name), children, requests } };
};
const MAX = 50 * 1024 * 1024;
const guard = (t: string) => { if (t.length > MAX) throw new Error('file too large to import'); };
const load = (t: string): unknown => { guard(t); const s = t.replace(/^\uFEFF/, '').trim(); return s.startsWith('{') || s.startsWith('[') ? JSON.parse(s) : parseYaml(s); };

// ---- OpenAPI 3.x / Swagger 2 (FR-102, 148) ----
export interface CatalogRoute { method: string; path: string; name: string; params: { name: string; in: string; type: string; required: boolean; description?: string; example?: unknown }[] }
export function importOpenApi(text: string): ImportResult & { catalog: CatalogRoute[]; baseUrl: string } {
  const d: any = load(text); if (!d || typeof d !== "object" || !(d.openapi || d.swagger) || typeof d.paths !== "object") throw new Error('not an OpenAPI or Swagger document');
  const r = rep(); const byTag = new Map<string, RequestFile[]>(); const catalog: CatalogRoute[] = [];
  const baseUrl = d.openapi ? String(d.servers?.[0]?.url ?? '') : `${d.schemes?.[0] ?? 'https'}://${d.host ?? ''}${d.basePath ?? ''}`;
  const deref = (o: any): any => { let n = 0; while (o && o.$ref && n++ < 10) { if (!String(o.$ref).startsWith('#/')) { r.unmapped.push(`remote $ref ${o.$ref} not fetched`); return {}; } o = String(o.$ref).slice(2).split('/').reduce((a: any, k: string) => a?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], d); } return o ?? {}; };
  for (const [path, item] of Object.entries<any>(d.paths)) for (const [m, op0] of Object.entries<any>(item)) {
    if (!['get', 'post', 'put', 'patch', 'delete', 'head', 'options'].includes(m)) continue; const op = deref(op0);
    const params = [...(item.parameters ?? []), ...(op.parameters ?? [])].map(deref);
    const q = params.filter((p) => p.in === 'query'); const h = params.filter((p) => p.in === 'header');
    let body: Body | undefined; const rb = deref(op.requestBody)?.content; const jb = rb?.['application/json'];
    if (jb) body = { mode: 'json', text: JSON.stringify(sample(deref(jb.schema), deref, 0, jb.example), null, 2) };
    else if (params.some((p) => p.in === 'body')) body = { mode: 'json', text: JSON.stringify(sample(deref(params.find((p) => p.in === 'body').schema), deref, 0), null, 2) };
    const url = `{{base_url}}${path.replace(/\{(\w+)\}/g, ':$1')}`;
    const req = request(op.summary ?? op.operationId ?? `${m} ${path}`, m, url, { description: op.description ?? '', params: q.map((p) => ({ name: p.name, value: String(p.example ?? p.schema?.example ?? ''), enabled: !!p.required, description: p.description ?? '' })), headers: h.map((p) => ({ name: p.name, value: String(p.example ?? ''), enabled: !!p.required })), ...(body ? { body } : {}), pathVariables: params.filter((p) => p.in === 'path').map((p) => ({ name: p.name, value: String(p.example ?? p.schema?.example ?? `{{${p.name}}}`) })) } as Partial<RequestFile>);
    (req as Record<string, unknown>).openapi = { operation: `${m} ${path}` };
    const tag = String(op.tags?.[0] ?? ''); (byTag.get(tag) ?? byTag.set(tag, []).get(tag)!).push(req); r.requests++;
    catalog.push({ method: m.toUpperCase(), path, name: req.name, params: params.map((p) => ({ name: p.name, in: p.in, type: p.schema?.type ?? p.type ?? 'string', required: !!p.required, description: p.description, example: p.example })) });
  }
  const children: ImportedNode[] = []; const top: RequestFile[] = [];
  for (const [tag, list] of byTag) { if (!tag) { top.push(...list); continue; } r.folders++; list.forEach((x, i) => (x.order = (i + 1) * 1024)); children.push({ type: 'folder', folder: folder(tag), children: [], requests: list }); }
  return { ...root(d.info?.title ?? 'OpenAPI', top, children, r), catalog, baseUrl };
}
function sample(s: any, deref: (o: any) => any, depth: number, example?: unknown): unknown {
  if (example !== undefined) return example; s = deref(s); if (depth > 6 || !s) return null; if (s.example !== undefined) return s.example; if (s.default !== undefined) return s.default;
  if (s.enum) return s.enum[0]; if (s.allOf) return Object.assign({}, ...s.allOf.map((x: any) => sample(x, deref, depth + 1)));
  switch (s.type) { case 'object': return Object.fromEntries(Object.entries<any>(s.properties ?? {}).map(([k, v]) => [k, sample(v, deref, depth + 1)])); case 'array': return [sample(s.items, deref, depth + 1)]; case 'integer': case 'number': return 0; case 'boolean': return false; case 'string': return s.format === 'date-time' ? '2026-01-01T00:00:00Z' : 'string'; default: return s.properties ? sample({ ...s, type: 'object' }, deref, depth) : null; }
}
// Re-import keeps user edits: only url, params and path variables of spec-driven requests change (FR-148).
export function syncOpenApi(existing: RequestFile[], incoming: RequestFile[]): { updated: RequestFile[]; added: RequestFile[]; removed: string[] } {
  const key = (r: RequestFile) => (r.openapi as { operation?: string } | undefined)?.operation; const inc = new Map(incoming.map((r) => [key(r), r])); const updated: RequestFile[] = []; const seen = new Set<string>();
  for (const e of existing) { const k = key(e); const n = k ? inc.get(k) : undefined; if (!n) continue; seen.add(k!); updated.push({ ...e, url: n.url, params: n.params, pathVariables: (n as Record<string, unknown>).pathVariables } as RequestFile); }
  return { updated, added: incoming.filter((r) => !seen.has(key(r)!)), removed: existing.filter((e) => key(e) && !inc.has(key(e))).map((e) => e.name) };
}

// ---- Insomnia (v4 JSON export) ----
export function importInsomnia(text: string): ImportResult {
  const d = load(text) as any; const res: any[] = d?.resources; if (!Array.isArray(res)) throw new Error('not an Insomnia export'); const r = rep();
  const build = (parentId: string): { requests: RequestFile[]; children: ImportedNode[] } => {
    const requests: RequestFile[] = []; const children: ImportedNode[] = [];
    for (const x of res.filter((x) => x.parentId === parentId)) {
      if (x._type === 'request_group') { r.folders++; children.push({ type: 'folder', folder: folder(x.name), ...build(x._id) }); }
      else if (x._type === 'request') {
        r.requests++; const b = x.body; let body: Body | undefined;
        if (b?.mimeType === 'application/json') body = { mode: 'json', text: b.text ?? '' }; else if (b?.mimeType === 'application/x-www-form-urlencoded') body = { mode: 'form', form: (b.params ?? []).map((p: any) => ({ name: p.name, value: p.value, enabled: !p.disabled })) }; else if (b?.text) body = { mode: 'text', text: b.text }; else if (b?.mimeType) r.unmapped.push(`body type ${b.mimeType} of "${x.name}"`);
        const a = x.authentication; const auth = a?.type === 'bearer' ? { type: 'bearer', token: a.token } : a?.type === 'basic' ? { type: 'basic', username: a.username, password: a.password } : undefined; if (a?.type && !auth) r.unmapped.push(`auth ${a.type} of "${x.name}"`);
        requests.push(request(x.name, x.method ?? 'GET', String(x.url ?? '').replace(/\{\{\s*_\.(\w+)\s*\}\}/g, '{{$1}}'), { headers: (x.headers ?? []).map((h: any) => ({ name: h.name, value: h.value, enabled: !h.disabled })), params: (x.parameters ?? []).map((h: any) => ({ name: h.name, value: h.value, enabled: !h.disabled })), ...(body ? { body } : {}), ...(auth ? { auth } : {}) } as Partial<RequestFile>));
      }
    }
    requests.forEach((q, i) => (q.order = (i + 1) * 1024)); return { requests, children };
  };
  const ws = res.find((x) => x._type === 'workspace'); const { requests, children } = build(ws?._id ?? '__WORKSPACE_ID__'); return { name: clean(ws?.name ?? 'Insomnia'), report: r, root: { type: 'folder', folder: folder(ws?.name ?? 'Insomnia'), requests, children } };
}

// ---- HAR ----
export function importHar(text: string): ImportResult {
  const d = load(text) as any; const entries = d?.log?.entries; if (!Array.isArray(entries)) throw new Error('not a HAR file'); const r = rep();
  const reqs = entries.map((e: any, i: number) => { const q = e.request; r.requests++; const ct = q.postData?.mimeType ?? '';
    const body: Body | undefined = q.postData?.text ? { mode: /json/.test(ct) ? 'json' : /x-www-form-urlencoded/.test(ct) ? 'form' : 'text', ...(/x-www-form-urlencoded/.test(ct) ? { form: [...new URLSearchParams(q.postData.text)].map(([name, value]) => ({ name, value, enabled: true })) } : { text: q.postData.text }) } : undefined;
    return request(`${q.method} ${new URL(q.url).pathname}`, q.method, q.url, { headers: (q.headers ?? []).filter((h: any) => !/^(:|host$|content-length$)/i.test(h.name)).map((h: any) => ({ name: h.name, value: h.value, enabled: true })), ...(body ? { body } : {}), order: (i + 1) * 1024 } as Partial<RequestFile>); });
  return { name: 'HAR import', report: r, root: { type: 'folder', folder: folder('HAR import'), children: [], requests: reqs } };
}
export function exportHar(reqs: { name: string; method: string; url: string; headers: [string, string][]; body?: string; status?: number; resBody?: string }[]): string {
  return JSON.stringify({ log: { version: '1.2', creator: { name: 'Entity API Client', version: '1' }, entries: reqs.map((q) => ({ startedDateTime: new Date().toISOString(), time: 0, request: { method: q.method, url: q.url, httpVersion: 'HTTP/1.1', headers: q.headers.map(([name, value]) => ({ name, value })), queryString: [...new URL(q.url).searchParams].map(([name, value]) => ({ name, value })), cookies: [], headersSize: -1, bodySize: q.body?.length ?? 0, ...(q.body ? { postData: { mimeType: 'application/json', text: q.body } } : {}) }, response: { status: q.status ?? 0, statusText: '', httpVersion: 'HTTP/1.1', headers: [], cookies: [], content: { size: q.resBody?.length ?? 0, mimeType: 'text/plain', text: q.resBody ?? '' }, redirectURL: '', headersSize: -1, bodySize: -1 }, cache: {}, timings: { send: 0, wait: 0, receive: 0 } })) } }, null, 2);
}

// ---- .http / .rest (FR-102, 106) ----
export function importHttpFile(text: string): ImportResult {
  guard(text); const r = rep(); const reqs: RequestFile[] = [];
  for (const block of text.replace(/^\uFEFF/, '').split(/^###.*$/m)) {
    const name = /^###\s*(.*)$/m.exec(text.slice(text.indexOf(block) - 80 > 0 ? text.indexOf(block) - 80 : 0, text.indexOf(block)))?.[1];
    const lines = block.split(/\r?\n/).filter((l, i, a) => !(l.trim() === '' && a.slice(0, i).every((x) => !x.trim()))); const li = lines.findIndex((l) => /^[A-Z]+\s+\S+/.test(l) && !/^#/.test(l)); if (li < 0) continue;
    const m = /^([A-Z]+)\s+(\S+)/.exec(lines[li])!; const headers: KV[] = []; let i = li + 1;
    for (; i < lines.length && lines[i].trim() !== ''; i++) { const k = lines[i].indexOf(':'); if (k > 0 && !/^[#/]/.test(lines[i])) headers.push({ name: lines[i].slice(0, k).trim(), value: lines[i].slice(k + 1).trim(), enabled: true }); }
    const bodyText = lines.slice(i + 1).join('\n').trim(); const ct = headers.find((h) => /content-type/i.test(h.name))?.value ?? '';
    r.requests++; reqs.push(request(name?.trim() || `${m[1]} ${m[2]}`, m[1], m[2].replace(/\{\{(\w+)\}\}/g, '{{$1}}'), { headers, ...(bodyText ? { body: { mode: /json/.test(ct) ? 'json' : /xml/.test(ct) ? 'xml' : 'text', text: bodyText } } : {}) } as Partial<RequestFile>));
  }
  if (!reqs.length) throw new Error('no requests found in the .http file'); return root('HTTP file', reqs, [], r);
}
export function exportHttpFile(reqs: RequestFile[]): string {
  return reqs.map((q) => `### ${q.name}\n${q.method} ${q.url}\n${(q.headers ?? []).filter((h) => h.enabled !== false).map((h) => `${h.name}: ${h.value}`).join('\n')}${q.body?.text ? `\n\n${q.body.text}` : ''}\n`).join('\n');
}

// ---- Thunder Client, Bruno, Hoppscotch ----
export function importThunder(text: string): ImportResult {
  const d = load(text) as any; const r = rep(); const list: any[] = d?.requests; if (!Array.isArray(list)) throw new Error('not a Thunder Client export');
  const mk = (x: any) => { r.requests++; return request(x.name, x.method, x.url, { headers: (x.headers ?? []).map((h: any) => ({ name: h.name, value: h.value, enabled: !h.isDisabled })), params: (x.params ?? []).filter((p: any) => !p.isPath).map((p: any) => ({ name: p.name, value: p.value, enabled: !p.isDisabled })), ...(x.body?.raw ? { body: { mode: x.body.type === 'json' ? 'json' : 'text', text: x.body.raw } } : {}) } as Partial<RequestFile>); };
  const fid = (x: any) => x.containerId ?? ''; const folders: any[] = d.folders ?? [];
  const build = (pid: string): { requests: RequestFile[]; children: ImportedNode[] } => ({ requests: list.filter((x) => fid(x) === pid).map(mk), children: folders.filter((f) => (f.containerId ?? '') === pid).map((f) => { r.folders++; return { type: 'folder' as const, folder: folder(f.name), ...build(f._id) }; }) });
  const { requests, children } = build(''); return root(d.collectionName ?? 'Thunder Client', requests, children, r);
}
export function importBruno(files: { name: string; text: string }[]): ImportResult {
  const r = rep(); const reqs: RequestFile[] = [];
  for (const f of files) { const t = f.text; const mm = /^(get|post|put|patch|delete|head|options)\s*\{([^}]*)\}/im.exec(t); if (!mm) continue; const url = /url:\s*(.*)/.exec(mm[2])?.[1]?.trim() ?? ''; const hb = /^headers\s*\{([^}]*)\}/im.exec(t); const bb = /^body:(\w+)\s*\{([\s\S]*?)^\}/im.exec(t);
    r.requests++; reqs.push(request(/name:\s*(.*)/.exec(t)?.[1]?.trim() ?? f.name.replace(/\.bru$/, ''), mm[1], url, { headers: (hb?.[1] ?? '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const off = l.startsWith('~'); const k = l.replace(/^~/, '').indexOf(':'); const s = l.replace(/^~/, ''); return { name: s.slice(0, k).trim(), value: s.slice(k + 1).trim(), enabled: !off }; }), ...(bb ? { body: { mode: bb[1] === 'json' ? 'json' : 'text', text: bb[2].replace(/^ {2}/gm, '').trim() } } : {}) } as Partial<RequestFile>)); }
  if (!reqs.length) throw new Error('no .bru requests found'); return root('Bruno', reqs, [], r);
}
export function importHoppscotch(text: string): ImportResult {
  const d = load(text) as any; const r = rep(); const col = Array.isArray(d) ? d : [d]; if (!col[0]?.requests && !col[0]?.folders) throw new Error('not a Hoppscotch collection');
  const conv = (c: any): ImportedNode => { r.folders++; return { type: 'folder', folder: folder(c.name), requests: (c.requests ?? []).map((q: any, i: number) => { r.requests++; return request(q.name, q.method ?? 'GET', q.endpoint, { headers: (q.headers ?? []).map((h: any) => ({ name: h.key, value: h.value, enabled: h.active !== false })), params: (q.params ?? []).map((h: any) => ({ name: h.key, value: h.value, enabled: h.active !== false })), ...(q.body?.body ? { body: { mode: /json/.test(q.body.contentType ?? '') ? 'json' : 'text', text: q.body.body } } : {}), order: (i + 1) * 1024 } as Partial<RequestFile>); }), children: (c.folders ?? []).map(conv) }; };
  const n = conv(col[0]); r.folders--; return { name: col[0].name, report: r, root: n };
}

// ---- WSDL (SOAP 1.1 / 1.2) FR-134 ----
export function importWsdl(text: string): ImportResult {
  guard(text); const r = rep(); const tns = /targetNamespace="([^"]+)"/.exec(text)?.[1] ?? 'http://example.com/'; const soap12 = /soap12:|schemas\.xmlsoap\.org\/wsdl\/soap12/.test(text);
  const loc = /<(?:\w+:)?address\s+location="([^"]+)"/.exec(text)?.[1] ?? '{{base_url}}'; const ops = [...text.matchAll(/<(?:\w+:)?operation\s+name="([^"]+)"[^>]*>\s*(?:<(?:\w+:)?documentation>[\s\S]*?<\/(?:\w+:)?documentation>\s*)?<(?:\w+:)?input/g)].map((m) => m[1]);
  const actions = new Map([...text.matchAll(/<(?:\w+:)?operation\s+soapAction="([^"]*)"/g)].map((m, i) => [i, m[1]])); const names = [...new Set(ops)];
  if (!names.length) throw new Error('no operations found in the WSDL');
  const reqs = names.map((op, i) => { r.requests++; const env = soap12 ? 'http://www.w3.org/2003/05/soap-envelope' : 'http://schemas.xmlsoap.org/soap/envelope/'; const action = actions.get(i) ?? `${tns}${op}`;
    return request(op, 'POST', loc, { headers: [{ name: 'Content-Type', value: soap12 ? `application/soap+xml; charset=utf-8; action="${action}"` : 'text/xml; charset=utf-8', enabled: true }, ...(soap12 ? [] : [{ name: 'SOAPAction', value: `"${action}"`, enabled: true }])], body: { mode: 'xml', text: `<?xml version="1.0" encoding="utf-8"?>\n<soap:Envelope xmlns:soap="${env}">\n  <soap:Body>\n    <${op} xmlns="${tns}">\n    </${op}>\n  </soap:Body>\n</soap:Envelope>` } } as Partial<RequestFile>); });
  return root('WSDL', reqs, [], r);
}

// ---- OpenAPI export (FR-106) ----
export function exportOpenApi(title: string, reqs: RequestFile[]): string {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const q of reqs) { let p = q.url.replace(/^\{\{[^}]+\}\}/, '').replace(/^https?:\/\/[^/]+/, '').split('?')[0] || '/'; p = p.replace(/:(\w+)/g, '{$1}'); const params = [...(q.params ?? []).map((x) => ({ name: x.name, in: 'query', required: x.enabled !== false, schema: { type: 'string' } })), ...[...p.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }))];
    (paths[p] ??= {})[q.method.toLowerCase()] = { summary: q.name, ...(q.description ? { description: q.description } : {}), ...(params.length ? { parameters: params } : {}), ...(q.body?.mode === 'json' ? { requestBody: { content: { 'application/json': { schema: {} } } } } : {}), responses: { '200': { description: 'OK' } } }; }
  return JSON.stringify({ openapi: '3.0.3', info: { title, version: '1.0.0' }, paths }, null, 2);
}

// ---- Postman v3 YAML (folder of yaml files given as one multi-doc map) and v2.0 ----
export function importPostmanV3(files: { path: string; text: string }[]): ImportResult {
  const r = rep(); const dirs = new Map<string, ImportedNode>(); const rootN: ImportedNode = { type: 'folder', folder: folder('Postman v3'), children: [], requests: [] }; dirs.set('', rootN);
  const dir = (p: string): ImportedNode => { if (dirs.has(p)) return dirs.get(p)!; const parent = dir(p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''); const n: ImportedNode = { type: 'folder', folder: folder(p.split('/').pop()!), children: [], requests: [] }; parent.children.push(n); r.folders++; dirs.set(p, n); return n; };
  for (const f of files) { if (f.path.includes('..')) continue; const y = parseYaml(f.text) as any; if (!y || !/request/.test(String(y.$kind ?? ''))) continue; r.requests++;
    const body = y.body ? ({ mode: /json/i.test(y.body.type ?? '') ? 'json' : 'text', text: String(y.body.content ?? '') } as Body) : undefined;
    dir(f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '').requests.push(request(y.name ?? f.path, y.method ?? 'GET', String(y.url ?? ''), { headers: (y.headers ?? []).map((h: any) => ({ name: h.key, value: h.value, enabled: !h.disabled })), ...(body ? { body } : {}) } as Partial<RequestFile>)); }
  if (!r.requests) throw new Error('no Postman v3 requests found'); return { name: 'Postman v3', report: r, root: rootN };
}

// ---- Author's console formats (FR-105) ----
export function importConsoleScenarios(text: string): ImportResult {
  const d = JSON.parse(text); const list: any[] = Array.isArray(d) ? d : d.scenarios; if (!Array.isArray(list)) throw new Error('not a scenario list'); const r = rep(); const secs = new Map<string, RequestFile[]>();
  for (const s of list) { const q = request(s.name, s.method ?? 'GET', s.path ?? s.url ?? '', { headers: Object.entries(s.headers ?? {}).map(([name, value]) => ({ name, value: String(value), enabled: true })), ...(s.body !== undefined && s.body !== null ? { body: { mode: 'json', text: typeof s.body === 'string' ? s.body : JSON.stringify(s.body, null, 2) } } : {}), ...(s.expected !== undefined ? { expected: { status: Number(s.expected) }, assertions: [{ type: 'status', equals: Number(s.expected) }] } : {}), ...(s.echo ? { assertions: [{ type: 'correlationEcho', expect: 'same' }] } : {}) } as Partial<RequestFile>); r.requests++; (secs.get(String(s.sec ?? '')) ?? secs.set(String(s.sec ?? ''), []).get(String(s.sec ?? ''))!).push(q); }
  const children: ImportedNode[] = []; const top: RequestFile[] = []; for (const [sec, l] of secs) { if (!sec) { top.push(...l); continue; } r.folders++; l.forEach((x, i) => (x.order = (i + 1) * 1024)); children.push({ type: 'folder', folder: folder(sec), children: [], requests: l }); }
  return root('Console scenarios', top, children, r);
}

export type Detected = 'postman' | 'openapi' | 'insomnia' | 'har' | 'thunder' | 'hoppscotch' | 'http' | 'wsdl' | 'scenarios' | 'unknown';
export function detect(text: string): Detected {
  const t = text.replace(/^\uFEFF/, '').trimStart();
  if (t.startsWith('<')) return /definitions/.test(t.slice(0, 600)) ? 'wsdl' : 'unknown';
  if (/^(###|(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s)/m.test(t) && !t.startsWith('{') && !t.startsWith('[')) return /^\s*(openapi|swagger)\s*:/m.test(t) ? 'openapi' : 'http';
  try { const d = load(t) as any; if (d?.log?.entries) return 'har'; if (d?.openapi || d?.swagger) return 'openapi'; if (d?.info?.schema || (d?.info && Array.isArray(d.item))) return 'postman'; if (d?._type === 'export' || Array.isArray(d?.resources)) return 'insomnia'; if (d?.clientName === 'Thunder Client' || Array.isArray(d?.requests)) return 'thunder'; if (Array.isArray(d) && d[0]?.v !== undefined) return 'hoppscotch'; if (d?.requests || d?.folders) return 'hoppscotch'; if (Array.isArray(d) ? d[0]?.sec !== undefined : Array.isArray(d?.scenarios)) return 'scenarios'; } catch { /* fall through */ }
  return 'unknown';
}
export function importAny(text: string): ImportResult {
  switch (detect(text)) { case 'postman': return importPostmanCollection(text); case 'openapi': return importOpenApi(text); case 'insomnia': return importInsomnia(text); case 'har': return importHar(text); case 'thunder': return importThunder(text); case 'hoppscotch': return importHoppscotch(text); case 'http': return importHttpFile(text); case 'wsdl': return importWsdl(text); case 'scenarios': return importConsoleScenarios(text); default: throw new Error('format not recognised'); }
}
