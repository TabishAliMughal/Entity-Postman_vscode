import { getQuickJS, type QuickJSContext } from 'quickjs-emscripten';

export interface ScriptInput {
  code: string;
  vars?: { environment?: Record<string, string>; variables?: Record<string, string>; globals?: Record<string, string>; collection?: Record<string, string> };
  request?: { method: string; url: string; headers: [string, string][]; body?: string };
  response?: { code: number; status: string; headers: [string, string][]; body: string; responseTime: number };
  cookies?: Record<string, string>; iterationData?: Record<string, string>; info?: { requestName?: string; iteration?: number };
  timeoutMs?: number; memoryBytes?: number;
}
export interface ScriptResult {
  ok: boolean; error?: string; line?: number;
  tests: { name: string; ok: boolean; error?: string }[];
  vars: { environment: Record<string, string>; variables: Record<string, string>; globals: Record<string, string>; collection: Record<string, string> };
  requestHeaders: [string, string][]; console: string[]; nextRequest?: string | null;
}

// Every pm.* member implemented below; anything else throws "pm.X is not supported" (FR-127).
export const SUPPORTED_PM = ['pm.test', 'pm.expect', 'pm.response.json', 'pm.response.text', 'pm.response.code', 'pm.response.status', 'pm.response.headers.get', 'pm.response.responseTime', 'pm.response.to.have.status', 'pm.environment.get/set/unset', 'pm.variables.get/set/unset', 'pm.globals.get/set/unset', 'pm.collectionVariables.get/set/unset', 'pm.request.url/method/headers.add/upsert/get', 'pm.cookies.get', 'pm.iterationData.get', 'pm.execution.setNextRequest', 'pm.info.requestName/iteration'];

const PRELUDE = `
var __state = JSON.parse(__input);
var __tests = [], __logs = [], __next, __hdrs = (__state.request ? __state.request.headers : []).slice();
function __fmt(a){ return typeof a === 'string' ? a : JSON.stringify(a); }
var console = { log: function(){ __logs.push([].map.call(arguments, __fmt).join(' ')); }, info: function(){ console.log.apply(null, arguments); }, warn: function(){ console.log.apply(null, arguments); }, error: function(){ console.log.apply(null, arguments); } };
function __scope(o){ return { get: function(k){ return o[k]; }, set: function(k,v){ o[k] = String(v); }, unset: function(k){ delete o[k]; }, has: function(k){ return k in o; }, toObject: function(){ return Object.assign({}, o); } }; }
var __deepEq = function(a,b){ return JSON.stringify(a) === JSON.stringify(b); };
function __expect(v, neg){
  function chk(c, msg){ if (neg ? c : !c) throw new Error((neg ? 'not ' : '') + msg); }
  var o = {
    equal: function(x){ chk(v === x, 'expected ' + __fmt(v) + ' to equal ' + __fmt(x)); return o; },
    eql: function(x){ chk(__deepEq(v,x), 'expected ' + __fmt(v) + ' to deeply equal ' + __fmt(x)); return o; },
    above: function(x){ chk(v > x, 'expected ' + v + ' to be above ' + x); return o; },
    below: function(x){ chk(v < x, 'expected ' + v + ' to be below ' + x); return o; },
    include: function(x){ chk(v != null && v.indexOf(x) >= 0, 'expected ' + __fmt(v) + ' to include ' + __fmt(x)); return o; },
    property: function(k, val){ chk(v != null && k in Object(v) && (arguments.length < 2 || v[k] === val), 'expected ' + __fmt(v) + ' to have property ' + k); return o; },
    a: function(t){ var ty = Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v; chk(ty === t, 'expected ' + __fmt(v) + ' to be a ' + t); return o; },
    match: function(re){ chk(re.test(v), 'expected ' + __fmt(v) + ' to match ' + re); return o; },
    lengthOf: function(n){ chk(v != null && v.length === n, 'expected length ' + n); return o; }
  };
  o.an = o.a; o.equals = o.equal; o.eq = o.equal; o.contain = o.include; o.greaterThan = o.above; o.lessThan = o.below;
  ['to','be','been','is','that','which','and','has','have','with','at','of','same','does'].forEach(function(w){ Object.defineProperty(o, w, { get: function(){ return o; } }); });
  Object.defineProperty(o, 'not', { get: function(){ return __expect(v, !neg); } });
  Object.defineProperty(o, 'deep', { get: function(){ return { equal: o.eql }; } });
  Object.defineProperty(o, 'true', { get: function(){ chk(v === true, 'expected ' + __fmt(v) + ' to be true'); return o; } });
  Object.defineProperty(o, 'false', { get: function(){ chk(v === false, 'expected ' + __fmt(v) + ' to be false'); return o; } });
  Object.defineProperty(o, 'ok', { get: function(){ chk(!!v, 'expected ' + __fmt(v) + ' to be truthy'); return o; } });
  Object.defineProperty(o, 'null', { get: function(){ chk(v === null, 'expected ' + __fmt(v) + ' to be null'); return o; } });
  Object.defineProperty(o, 'undefined', { get: function(){ chk(v === undefined, 'expected value to be undefined'); return o; } });
  Object.defineProperty(o, 'empty', { get: function(){ chk(v != null && (v.length === 0 || Object.keys(v).length === 0), 'expected value to be empty'); return o; } });
  return o;
}
var __r = __state.response;
var pm = {
  test: function(name, fn){ try { fn(); __tests.push({ name: name, ok: true }); } catch (e) { __tests.push({ name: name, ok: false, error: String(e && e.message || e) }); } },
  expect: function(v){ return __expect(v, false); },
  environment: __scope(__state.vars.environment), variables: __scope(__state.vars.variables), globals: __scope(__state.vars.globals), collectionVariables: __scope(__state.vars.collection),
  iterationData: { get: function(k){ return (__state.iterationData || {})[k]; } },
  cookies: { get: function(k){ return (__state.cookies || {})[k]; } },
  info: { requestName: (__state.info || {}).requestName, iteration: (__state.info || {}).iteration || 0 },
  execution: { setNextRequest: function(n){ __next = n; } },
  request: __state.request ? { url: __state.request.url, method: __state.request.method, headers: {
    add: function(h){ __hdrs.push([h.key, h.value]); }, upsert: function(h){ __hdrs = __hdrs.filter(function(x){ return x[0].toLowerCase() !== h.key.toLowerCase(); }); __hdrs.push([h.key, h.value]); },
    get: function(k){ var f = __hdrs.filter(function(x){ return x[0].toLowerCase() === k.toLowerCase(); })[0]; return f && f[1]; } } } : undefined,
  response: __r ? { code: __r.code, status: __r.status, responseTime: __r.responseTime, text: function(){ return __r.body; }, json: function(){ return JSON.parse(__r.body); },
    headers: { get: function(k){ var f = __r.headers.filter(function(x){ return x[0].toLowerCase() === k.toLowerCase(); })[0]; return f && f[1]; } },
    to: { have: { status: function(c){ if (typeof c === 'number' ? __r.code !== c : __r.status !== c) throw new Error('expected response to have status ' + c + ' but got ' + __r.code); } } } } : undefined
};
pm = new Proxy(pm, { get: function(t, k){ if (!(k in t)) throw new Error('pm.' + String(k) + ' is not supported (see the supported pm.* list)'); return t[k]; } });
pm.sendRequest = function(){ throw new Error('pm.sendRequest is not supported (see the supported pm.* list)'); };
`;
const EPILOGUE = `JSON.stringify({ tests: __tests, vars: __state.vars, headers: __hdrs, logs: __logs, next: __next === undefined ? null : __next })`;

let mod: Awaited<ReturnType<typeof getQuickJS>> | undefined;
export async function runScript(inp: ScriptInput): Promise<ScriptResult> {
  mod ??= await getQuickJS();
  const rt = mod.newRuntime(); rt.setMemoryLimit(inp.memoryBytes ?? 32 * 1024 * 1024); rt.setMaxStackSize(512 * 1024);
  const deadline = Date.now() + (inp.timeoutMs ?? 2000); rt.setInterruptHandler(() => Date.now() > deadline);
  const vm: QuickJSContext = rt.newContext();
  const empty = { environment: {}, variables: {}, globals: {}, collection: {}, ...(inp.vars ?? {}) };
  const res: ScriptResult = { ok: true, tests: [], vars: empty as ScriptResult["vars"], requestHeaders: inp.request?.headers ?? [], console: [] };
  try {
    const input = JSON.stringify({ vars: empty, request: inp.request, response: inp.response, cookies: inp.cookies, iterationData: inp.iterationData, info: inp.info });
    const s = vm.newString(input); vm.setProp(vm.global, '__input', s); s.dispose();
    const pre = vm.evalCode(PRELUDE, 'prelude.js'); if (pre.error) { const e = vm.dump(pre.error); pre.error.dispose(); throw new Error(`sandbox init failed: ${JSON.stringify(e)}`); } pre.value.dispose();
    const run = vm.evalCode(inp.code, 'script.js');
    const out = vm.evalCode(EPILOGUE, 'epilogue.js');
    if (!out.error) { const j = JSON.parse(vm.getString(out.value)); res.tests = j.tests; res.vars = j.vars; res.requestHeaders = j.headers; res.console = j.logs; res.nextRequest = j.next; out.value.dispose(); } else out.error.dispose();
    if (run.error) {
      const e = vm.dump(run.error) as { message?: string; stack?: string } | string; run.error.dispose(); res.ok = false;
      const msg = typeof e === 'string' ? e : (e.message ?? 'script error'); res.error = Date.now() > deadline ? 'script exceeded the time limit and was stopped' : /out of memory/i.test(msg) ? 'script exceeded the memory limit and was stopped' : msg;
      const m = typeof e === 'object' ? /script\.js:(\d+)/.exec(e.stack ?? '') : null; if (m) res.line = Number(m[1]);
    } else run.value.dispose();
  } catch (e) { res.ok = false; res.error = (e as Error).message; }
  finally { try { vm.dispose(); rt.dispose(); } catch { /* disposing after a limit kill may throw */ } }
  return res;
}
