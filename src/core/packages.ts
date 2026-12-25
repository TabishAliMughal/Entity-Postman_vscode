import { isBuiltin } from 'node:module';
// CommonJS packages from the workspace node_modules for scripts (FR-145). They are only read here; they execute inside the sandbox.
export interface PackageSet { entries: Record<string, string>; modules: Record<string, { code: string; deps: Record<string, string> }> }
export interface Reader { read(path: string): Promise<string | undefined>; list(dir: string): Promise<{ name: string; dir: boolean }[]> }

const dirname = (p: string) => p.slice(0, p.lastIndexOf('/'));
const join = (a: string, b: string) => { const out = a.split('/'); for (const s of b.split('/')) { if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); } return out.join('/'); };

export const requiredNames = (code: string): string[] => [...new Set([...code.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]))];

export async function loadPackages(root: string, names: string[], fs: Reader): Promise<PackageSet> {
  const out: PackageSet = { entries: {}, modules: {} }; let bytes = 0;
  const file = async (p: string): Promise<string | undefined> => {
    for (const c of [p, `${p}.js`, `${p}.cjs`, `${p}.json`, `${p}/index.js`, `${p}/index.cjs`, `${p}/index.json`]) if ((await fs.read(c)) !== undefined) return c;
    if ((await fs.read(`${p}.node`)) !== undefined) throw new Error(`native addon refused: ${p}.node`);
  };
  const entry = async (dir: string, sub: string): Promise<string | undefined> => {
    const pkg = JSON.parse((await fs.read(`${dir}/package.json`)) ?? '{}') as { main?: string; type?: string; gypfile?: boolean; exports?: unknown };
    const names = (await fs.list(dir).catch(() => [])).map((e) => e.name);
    if (pkg.gypfile || names.includes('binding.gyp') || names.includes('prebuilds')) throw new Error(`native addon refused: ${dir.split('/').pop()}`);
    const pick = (x: unknown): string | undefined => { if (typeof x === 'string') return x; if (Array.isArray(x)) return x.map(pick).find(Boolean); if (!x || typeof x !== 'object') return; const o = x as Record<string, unknown>; return pick(o.require ?? o.node ?? o.default); };
    const ex = pkg.exports as Record<string, unknown> | string | undefined;
    const mapped = ex === undefined ? undefined : typeof ex === 'object' && Object.keys(ex).some((k) => k.startsWith('.')) ? pick(ex[sub ? `./${sub}` : '.']) : sub ? undefined : pick(ex);
    const target = mapped ?? (sub || pkg.main || 'index.js');
    const found = await file(join(dir, target));
    if (found && pkg.type === 'module' && found.endsWith('.js')) throw new Error(`${dir.split('/').pop()} is an ES module; only CommonJS packages work in scripts`);
    return found;
  };
  const resolve = async (from: string, spec: string): Promise<string | undefined> => {
    if (spec.startsWith('.')) return file(join(from, spec));
    const parts = spec.split('/'); const name = parts.splice(0, spec.startsWith('@') ? 2 : 1).join('/');
    for (let d = from; d.length >= root.length; d = dirname(d)) if ((await fs.read(`${d}/node_modules/${name}/package.json`)) !== undefined) return entry(`${d}/node_modules/${name}`, parts.join('/'));
  };
  const add = async (path: string): Promise<void> => {
    if (out.modules[path]) return;
    if (!path.startsWith(`${root}/`)) throw new Error(`package file outside the workspace: ${path}`);
    if (/\.(mjs|node)$/.test(path)) throw new Error(`${path.split('/').pop()} is not a CommonJS file`);
    const code = (await fs.read(path)) ?? ''; bytes += code.length; if (bytes > 4 * 1024 * 1024) throw new Error('script packages are larger than 4 MB');
    const m = (out.modules[path] = { code: path.endsWith('.json') ? `module.exports = ${code}` : code, deps: {} as Record<string, string> });
    // built-ins and optional dependencies that are not installed fail only if the code really requires them
    for (const spec of requiredNames(code)) { const hit = isBuiltin(spec) ? undefined : await resolve(dirname(path), spec); if (hit) { m.deps[spec] = hit; await add(hit); } }
  };
  for (const name of names) { const hit = await resolve(root, name); if (!hit) throw new Error(`package "${name}" is not installed in this workspace`); out.entries[name] = hit; await add(hit); }
  return out;
}
