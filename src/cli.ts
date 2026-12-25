import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { ProjectStore, flattenRequests, type FileSystem } from './core/store';
import { buildWire } from './core/pipeline';
import { send } from './core/send';
import { evaluate, extractVars, junit, summarize, type RunRow } from './core/runner';
import { applyAuth, sendWithChallenge } from './core/authApply';
import { runScripts, scriptChain } from './core/sandbox';
import { loadPackages, requiredNames } from './core/packages';
import { applyParams, type CatalogRoute } from './core/catalog';
import { parseDotEnv, setFaker } from './core/vars';
import { redactor, type Secret } from './core/redact';
import { withFileBody } from './core/fileBody';
import { parseDataFile } from './core/misc';
import type { WireRequest } from './core/types';

const nodeFs: FileSystem = {
  async read(p) { try { return await fs.readFile(p, 'utf8'); } catch { return undefined; } },
  async write(p, d) { const t = `${p}.${process.pid}.tmp`; await fs.writeFile(t, d); await fs.rename(t, p); },
  async list(d) { return (await fs.readdir(d, { withFileTypes: true })).map((e) => ({ name: e.name, dir: e.isDirectory() })); },
  mkdirs: async (d) => void (await fs.mkdir(d, { recursive: true })),
  rename: (a, b) => fs.rename(a, b), remove: (p) => fs.rm(p, { recursive: true, force: true }),
};
const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

// the Faker bundle sits next to dist/cli.js; it is only loaded when a Faker variable is used
setFaker((n) => (require(path.join(__dirname, 'faker.js')) as { generate(x: string): string | undefined }).generate(n));

export async function main(argv: string[], out: (s: string) => void = (s) => process.stdout.write(s + '\n')): Promise<number> {
  const [cmd, target = '.'] = argv; const opt = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
  const one = cmd === 'send' ? opt('request') : undefined;
  if (cmd !== 'run' && !one) { out('usage: entity-api run <project folder> [--env <name>] [--report json|junit|html] [--out <file>] [--data <csv|json>] [--stop-on-failure] [--delay <ms>] [--packages a,b]\n       entity-api send <project folder> --request <name> [--param name=value ...] [--env <name>]\nsecret variables are read from environment variables EAPI_SECRET_<NAME>'); return 2; }
  const root = path.resolve(target).replace(/\\/g, '/'); const store = new ProjectStore(nodeFs, root); const items = await store.load(); const envs = await store.loadEnvs();
  const env = envs.find((e) => e.env.name === opt('env'))?.env ?? envs[0]?.env; if (opt('env') && !envs.some((e) => e.env.name === opt('env'))) { out(`environment "${opt('env')}" not found`); return 2; }
  const rows: RunRow[] = []; const runtime: Record<string, string> = {}; const data = opt('data') ? parseDataFile(await fs.readFile(opt('data')!, 'utf8')) : [{}];
  const tokens = new Map(); const envScope: Record<string, string> = {}; for (const v of env?.variables ?? []) envScope[v.name] = v.secret ? process.env[`EAPI_SECRET_${v.name.toUpperCase()}`] ?? '' : v.value;
  const dotenv = parseDotEnv((await nodeFs.read(`${root}/.env`)) ?? ''); const project = await store.loadProject();
  let list = flattenRequests(items);
  if (one) {
    const hit = list.find((x) => x.data.name === one || x.data.id === one); if (!hit) { out(`request "${one}" not found`); return 2; }
    const params = Object.fromEntries(argv.flatMap((a, i) => (a === '--param' ? [argv[i + 1] ?? ''] : [])).map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]));
    const routes: CatalogRoute[] = []; const cats = `${store.base}/catalogs`;
    for (const c of await nodeFs.list(cats).catch(() => [])) routes.push(...((JSON.parse((await nodeFs.read(`${cats}/${c.name}`)) ?? '{}') as { routes?: CatalogRoute[] }).routes ?? []));
    const a = applyParams(hit.data, params, routes); if (a.error) { out(`nothing sent: ${a.error}`); return 2; }
    Object.assign(runtime, a.vars); list = [{ ...hit, data: a.request }];
  }
  const secrets: Secret[] = [...Object.entries(envScope).filter(([k]) => env?.variables.find((v) => v.name === k)?.secret)];
  const clean = (s: string) => redactor(secrets).text(s); const allowed = opt('packages')?.split(',') ?? [];
  stop: for (const [iter, row] of data.entries()) {
    for (const f of list) {
      const folderVars: Record<string, string> = {}; for (const fo of f.folders) for (const v of fo.defaults?.variables ?? []) folderVars[v.name] = v.value;
      const built = buildWire({ request: f.data, folders: f.folders, scopes: { runtime: { ...runtime, ...row }, environment: envScope, folder: folderVars, project: dotenv }, baseUrl: env?.defaults?.baseUrl, env: { ...dotenv, ...process.env } });
      const name = data.length > 1 ? `${f.data.name} #${iter + 1}` : f.data.name;
      if (built.skip) { rows.push({ id: f.data.id, name, status: 'SKIP', reason: built.skip }); continue; }
      if (built.cycle) { rows.push({ id: f.data.id, name, status: 'ERR', reason: `variable cycle ${built.cycle.join(' -> ')}` }); continue; }
      const sender = (r: WireRequest) => send(r); const aenv = { secretValue: (v: unknown) => String(v ?? ''), tokenCache: { get: (k: string) => tokens.get(k), set: (k: string, t: unknown) => void tokens.set(k, t) } };
      const auth = (built.inheritedAuth?.auth ?? f.data.auth) as never; let wire = built.wire;
      const levels = [project, ...f.folders, f.data]; const preCodes = scriptChain('preRequest', levels); const postCodes = scriptChain('postResponse', levels);
      let res; let post;
      try {
        const names = requiredNames([...preCodes, ...postCodes].join('\n')).filter((n) => allowed.includes(n)); const packages = names.length ? await loadPackages(root, names, nodeFs) : undefined;
        const pre = await runScripts(preCodes, { packages, vars: { environment: { ...runtime } }, request: { method: wire.method, url: wire.url, headers: wire.headers } });
        if (pre) { Object.assign(runtime, pre.vars.environment, pre.vars.variables); if (!pre.ok) throw new Error(`script error: ${pre.error}`); wire = { ...wire, headers: pre.requestHeaders }; }
        wire = await withFileBody(wire, f.data.body, root, { runtime: { ...runtime, ...row }, environment: envScope, folder: folderVars, project: dotenv }, (p) => fs.readFile(p));
        wire = await applyAuth(wire, auth, sender, aenv as never);
        res = await sendWithChallenge(wire, auth, sender, aenv as never); for (const x of extractVars(f.data.extract, res)) runtime[x.variable] = x.value;
        post = await runScripts(postCodes, { packages, vars: { environment: { ...runtime } }, response: { code: res.status, status: res.statusText, headers: res.headers, body: res.body.toString(), responseTime: res.timeMs } });
      } catch (e) { rows.push({ id: f.data.id, name, status: 'ERR', reason: clean((e as Error).message) }); out(`ERR  ${name}  ${clean((e as Error).message)}`); continue; }
      const r = evaluate(f.data, res, { correlationSent: built.correlationId }); r.name = name;
      if (post) { Object.assign(runtime, post.vars.environment); for (const t of post.tests) if (!t.ok && r.status === 'PASS') { r.status = 'FAIL'; r.reason = `test "${t.name}" failed: ${t.error}`; } if (!post.ok) { r.status = 'FAIL'; r.reason = `script error: ${post.error}`; } }
      r.reason = clean(r.reason); if (one) out(res.error ? clean(`ERR ${res.error}`) : `${res.status} ${res.statusText} in ${res.timeMs} ms`);
      rows.push(r); out(`${r.status.padEnd(4)} ${name}${r.status === 'PASS' ? '' : '  ' + r.reason}`);
      if (r.status !== 'PASS' && argv.includes('--stop-on-failure')) break stop;
      if (opt('delay')) await new Promise((ok) => setTimeout(ok, Number(opt('delay'))));
    }
  }
  const s = summarize(rows); out(s.text);
  const rep = opt('report'); if (rep) {
    const body = rep === 'junit' ? junit(s) : rep === 'html' ? `<!doctype html><meta charset="utf-8"><title>Run</title><h1>${esc(s.text)}</h1><table border="1">${s.rows.map((r) => `<tr><td>${r.status}</td><td>${esc(r.name)}</td><td>${esc(r.reason)}</td></tr>`).join('')}</table>` : JSON.stringify({ summary: s.text, rows: s.rows.map(({ results: _r, ...x }) => x) }, null, 2);
    if (opt('out')) await fs.writeFile(opt('out')!, body); else out(body);
  }
  return s.fail ? 1 : 0;
}
if (require.main === module) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(2); });
