import { spawn } from 'node:child_process';

// Minimal MCP client (JSON-RPC 2.0) over stdio and streamable HTTP: initialize, list tools/resources/prompts, call a tool (FR-135).
export interface McpArgs { mode: 'stdio' | 'http'; target: string; callTool?: { name: string; arguments?: unknown } }
export async function mcpList(a: McpArgs): Promise<{ tools: unknown[]; resources: unknown[]; prompts: unknown[]; result?: unknown }> {
  const rpc = a.mode === 'stdio' ? await stdioRpc(a.target) : httpRpc(a.target);
  try {
    await rpc.call('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'entity-api-client', version: '1' } }); await rpc.notify('notifications/initialized');
    const list = async (m: string, k: string) => { try { return ((await rpc.call(m, {})) as Record<string, unknown[]>)[k] ?? []; } catch { return []; } };
    const out = { tools: await list('tools/list', 'tools'), resources: await list('resources/list', 'resources'), prompts: await list('prompts/list', 'prompts') } as { tools: unknown[]; resources: unknown[]; prompts: unknown[]; result?: unknown };
    if (a.callTool) out.result = await rpc.call('tools/call', a.callTool); return out;
  } finally { rpc.close(); }
}
interface Rpc { call(m: string, p: unknown): Promise<unknown>; notify(m: string, p?: unknown): Promise<void>; close(): void }
async function stdioRpc(cmd: string): Promise<Rpc> {
  const p = spawn(cmd, { shell: true, stdio: ['pipe', 'pipe', 'ignore'] }); let id = 0; let buf = ''; const pending = new Map<number, [(v: unknown) => void, (e: Error) => void]>();
  p.stdout.setEncoding('utf8'); p.stdout.on('data', (d: string) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue; try { const m = JSON.parse(line); const h = pending.get(m.id); if (h) { pending.delete(m.id); m.error ? h[1](new Error(m.error.message)) : h[0](m.result); } } catch { /* ignore non-JSON log lines */ } } });
  p.on('exit', () => pending.forEach(([, f]) => f(new Error('server exited'))));
  const send = (o: unknown) => p.stdin.write(JSON.stringify(o) + '\n');
  return { call: (method, params) => new Promise((ok, fail) => { const i = ++id; const t = setTimeout(() => { pending.delete(i); fail(new Error(`${method} timed out`)); }, 15000); pending.set(i, [(v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); fail(e); }]); send({ jsonrpc: '2.0', id: i, method, params }); }), notify: async (method, params) => void send({ jsonrpc: '2.0', method, params }), close: () => p.kill() };
}
function httpRpc(url: string): Rpc {
  let id = 0; let session: string | undefined;
  const post = async (body: unknown) => { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(session ? { 'Mcp-Session-Id': session } : {}) }, body: JSON.stringify(body) }); session = r.headers.get('mcp-session-id') ?? session; const t = await r.text(); if (!r.ok) throw new Error(`HTTP ${r.status}`); return t; };
  const parse = (t: string) => { const line = t.trim().startsWith('{') ? t : (t.split('\n').find((l) => l.startsWith('data:')) ?? '').slice(5); const m = JSON.parse(line); if (m.error) throw new Error(m.error.message); return m.result; };
  return { call: async (method, params) => parse(await post({ jsonrpc: '2.0', id: ++id, method, params })), notify: async (method, params) => void (await post({ jsonrpc: '2.0', method, params }).catch(() => '')), close: () => undefined };
}
