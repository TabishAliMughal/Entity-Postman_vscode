import { SCHEMA_VERSION, type EnvFile, type FolderFile, type RequestFile } from './types';
import { slug, uniqueSlug, uuid, isPlainObject } from './util';

export interface FileSystem {
  read(path: string): Promise<string | undefined>;
  write(path: string, data: string): Promise<void>; // must be atomic
  list(dir: string): Promise<{ name: string; dir: boolean }[]>;
  mkdirs(dir: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
}
export type Item =
  | { type: 'request'; path: string; data: RequestFile }
  | { type: 'folder'; path: string; dir: string; data: FolderFile; children: Item[] }
  | { type: 'broken'; path: string; reason: string };

export const ROOT = '.entity/postman';
const j = (...p: string[]) => p.filter(Boolean).join('/');

export class ProjectStore {
  constructor(private fs: FileSystem, private root: string) {}
  get base() { return j(this.root, ROOT); }

  private parse<T>(text: string): { ok: true; v: T } | { ok: false; reason: string } {
    if (/^(<<<<<<<|>>>>>>>)/m.test(text)) return { ok: false, reason: 'merge conflict markers' };
    try { const v = JSON.parse(text); if (!isPlainObject(v)) return { ok: false, reason: 'not an object' }; if (typeof v.schemaVersion === 'number' && v.schemaVersion > SCHEMA_VERSION) return { ok: false, reason: `newer schema ${v.schemaVersion} (read-only)` }; return { ok: true, v: v as T }; }
    catch (e) { return { ok: false, reason: (e as Error).message }; }
  }

  async load(): Promise<Item[]> { return this.loadDir(j(this.base, 'items')); }
  private async loadDir(dir: string): Promise<Item[]> {
    const out: Item[] = [];
    for (const e of await this.fs.list(dir).catch(() => [])) {
      const p = j(dir, e.name);
      if (e.dir) {
        const ft = await this.fs.read(j(p, 'folder.json'));
        const r = ft === undefined ? undefined : this.parse<FolderFile>(ft);
        const data = r?.ok ? r.v : ({ schemaVersion: 1, kind: 'folder', id: p, name: e.name } as FolderFile);
        out.push({ type: 'folder', path: j(p, 'folder.json'), dir: p, data, children: await this.loadDir(p) });
      } else if (e.name.endsWith('.request.json')) {
        const t = await this.fs.read(p); const r = t === undefined ? { ok: false as const, reason: 'unreadable' } : this.parse<RequestFile>(t);
        out.push(r.ok ? { type: 'request', path: p, data: r.v } : { type: 'broken', path: p, reason: r.reason });
      }
    }
    return sortItems(out);
  }

  async ensure() {
    await this.fs.mkdirs(j(this.base, 'items'));
    if ((await this.fs.read(j(this.base, '.gitignore'))) === undefined) await this.fs.write(j(this.base, '.gitignore'), '*.local.json\n.private/\n');
  }
  async saveRequest(path: string, data: RequestFile) { await this.ensure(); await this.fs.write(path, JSON.stringify(data, null, 2) + '\n'); }
  async saveFolder(dir: string, data: FolderFile) { await this.ensure(); await this.fs.mkdirs(dir); await this.fs.write(j(dir, 'folder.json'), JSON.stringify(data, null, 2) + '\n'); }

  async newRequest(dir: string | undefined, name: string, init: Partial<RequestFile> = {}): Promise<{ path: string; data: RequestFile }> {
    const parent = dir ?? j(this.base, 'items'); await this.ensure(); await this.fs.mkdirs(parent);
    const names = (await this.fs.list(parent)).map((e) => e.name.replace(/\.request\.json$/, ''));
    const s = uniqueSlug(slug(name), names);
    const siblings = await this.loadDir(parent);
    const data: RequestFile = { schemaVersion: SCHEMA_VERSION, kind: 'request', id: uuid(), name, order: nextOrder(siblings), method: 'GET', url: '{{base_url}}/', ...init } as RequestFile;
    const path = j(parent, `${s}.request.json`); await this.saveRequest(path, data); return { path, data };
  }
  async newFolder(dir: string | undefined, name: string): Promise<string> {
    const parent = dir ?? j(this.base, 'items'); await this.ensure(); await this.fs.mkdirs(parent);
    const s = uniqueSlug(slug(name), (await this.fs.list(parent)).map((e) => e.name));
    const d = j(parent, s); await this.saveFolder(d, { schemaVersion: SCHEMA_VERSION, kind: 'folder', id: uuid(), name, order: nextOrder(await this.loadDir(parent)) });
    return d;
  }
  async rename(item: Extract<Item, { type: 'request' | 'folder' }>, name: string): Promise<string> {
    const isF = item.type === 'folder'; const cur = isF ? item.dir : item.path; const parent = cur.slice(0, cur.lastIndexOf('/'));
    const s = uniqueSlug(slug(name), (await this.fs.list(parent)).map((e) => e.name.replace(/\.request\.json$/, '')).filter((n) => n !== cur.slice(cur.lastIndexOf('/') + 1).replace(/\.request\.json$/, '')));
    const to = j(parent, isF ? s : `${s}.request.json`);
    item.data.name = name;
    if (isF) { await this.saveFolder(cur, item.data as FolderFile); if (to !== cur) await this.fs.rename(cur, to); } else { await this.saveRequest(cur, item.data as RequestFile); if (to !== cur) await this.fs.rename(cur, to); }
    return to;
  }
  async duplicate(path: string): Promise<{ path: string; data: RequestFile } | undefined> {
    const t = await this.fs.read(path); if (t === undefined) return; const d = JSON.parse(t) as RequestFile;
    return this.newRequest(path.slice(0, path.lastIndexOf('/')), `${d.name} copy`, { ...d, name: `${d.name} copy`, id: uuid(), order: undefined });
  }
  async remove(path: string) { await this.fs.remove(path); }

  async loadEnvs(): Promise<{ file: string; env: EnvFile }[]> {
    const dir = j(this.base, 'environments'); const out: { file: string; env: EnvFile }[] = [];
    for (const e of await this.fs.list(dir).catch(() => [])) {
      if (!e.name.endsWith('.env.json')) continue;
      const t = await this.fs.read(j(dir, e.name)); const r = t ? this.parse<EnvFile>(t) : undefined; if (!r?.ok) continue;
      const lt = await this.fs.read(j(dir, e.name.replace(/\.env\.json$/, '.env.local.json')));
      const lr = lt ? this.parse<EnvFile>(lt) : undefined;
      if (lr?.ok) { const m = new Map(r.v.variables.map((v) => [v.name, v])); for (const v of lr.v.variables ?? []) m.set(v.name, v); r.v.variables = [...m.values()]; }
      out.push({ file: j(dir, e.name), env: r.v });
    }
    return out;
  }
  async loadProject(): Promise<{ scripts?: unknown; [k: string]: unknown } | undefined> {
    const t = await this.fs.read(j(this.base, 'project.json')); const r = t === undefined ? undefined : this.parse<Record<string, unknown>>(t); return r?.ok ? r.v : undefined;
  }
  // Values extracted into an environment go to its gitignored local file, never the shared one (FR-037).
  async setLocalVar(envFile: string, envName: string, name: string, value: string): Promise<void> {
    await this.ensure(); const path = envFile.replace(/\.env\.json$/, '.env.local.json'); const t = await this.fs.read(path); const r = t === undefined ? undefined : this.parse<EnvFile>(t);
    if (r && !r.ok) return; // a broken local file is never rewritten
    const env = r?.v ?? ({ schemaVersion: SCHEMA_VERSION, kind: 'environment', id: uuid(), name: envName, variables: [] } as EnvFile);
    env.variables = [...(env.variables ?? []).filter((v) => v.name !== name), { name, value }];
    await this.fs.write(path, JSON.stringify(env, null, 2) + '\n');
  }
  async saveEnv(env: EnvFile): Promise<string> {
    await this.ensure(); const dir = j(this.base, 'environments'); await this.fs.mkdirs(dir);
    const path = j(dir, `${slug(env.name)}.env.json`);
    // secret values never land in the file
    await this.fs.write(path, JSON.stringify({ ...env, variables: env.variables.map((v) => (v.secret ? { name: v.name, value: '', secret: true } : v)) }, null, 2) + '\n'); return path;
  }
}

export function nextOrder(items: Item[]): number {
  let m = 0; for (const i of items) if (i.type !== 'broken') m = Math.max(m, i.data.order ?? 0); return m + 1024;
}
export function sortItems(items: Item[]): Item[] {
  const name = (i: Item) => (i.type === 'broken' ? i.path : i.data.name).toLowerCase();
  const ord = (i: Item) => (i.type === 'broken' ? 0 : i.data.order ?? 0);
  return [...items].sort((a, b) => (a.type === 'folder' ? 0 : 1) - (b.type === 'folder' ? 0 : 1) || ord(a) - ord(b) || name(a).localeCompare(name(b)));
}
export function flattenRequests(items: Item[], folders: FolderFile[] = []): { path: string; data: RequestFile; folders: FolderFile[] }[] {
  const out: { path: string; data: RequestFile; folders: FolderFile[] }[] = [];
  for (const i of items) { if (i.type === 'request') out.push({ path: i.path, data: i.data, folders }); else if (i.type === 'folder') out.push(...flattenRequests(i.children, [...folders, i.data])); }
  return out;
}
