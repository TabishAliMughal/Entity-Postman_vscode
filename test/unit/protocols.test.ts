import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import * as net from 'node:net';
import * as http from 'node:http';
import { spawn } from 'node:child_process';
import * as grpc from '@grpc/grpc-js';
import * as loader from '@grpc/proto-loader';
import { ReflectionService } from '@grpc/reflection';
import { Aedes } from 'aedes';
import { Server as IoServer } from 'socket.io';
import { WebSocketServer } from 'ws';
import { grpcCall, grpcServices } from '../../src/protocols/grpc';
import { mqttSession } from '../../src/protocols/mqtt';
import { socketSession } from '../../src/protocols/socketio';
import { mcpList } from '../../src/protocols/mcp';
import { connectWs } from '../../src/protocols/ws';

const proto = path.resolve(__dirname, '../fixtures/echo.proto');

describe('gRPC (FR-131)', () => {
  it('unary, server streaming, client streaming, bidi, reflection, deadline, grpcurl text', async () => {
    const def = loader.loadSync(proto); const pkg = grpc.loadPackageDefinition(def) as any; const srv = new grpc.Server();
    srv.addService(pkg.echo.Echo.service, {
      Unary: (c: any, cb: any) => cb(null, { text: `u:${c.request.text}`, n: 1 }),
      ServerStream: (c: any) => { for (let i = 0; i < 3; i++) c.write({ text: c.request.text, n: i }); c.end(); },
      ClientStream: (c: any, cb: any) => { let n = 0; c.on('data', () => n++); c.on('end', () => cb(null, { text: 'got', n })); },
      Bidi: (c: any) => { c.on('data', (m: any) => c.write({ text: `e:${m.text}`, n: 0 })); c.on('end', () => c.end()); },
      Slow: (_c: any, cb: any) => setTimeout(() => cb(null, { text: 'late' }), 1500),
    });
    new ReflectionService(def).addToServer(srv);
    const port = await new Promise<number>((ok, fail) => srv.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (e, p) => (e ? fail(e) : ok(p))));
    const target = `127.0.0.1:${port}`;
    try {
      const u = await grpcCall({ target, protoFile: proto, method: 'echo.Echo/Unary', messages: [{ text: 'hi' }], insecure: true }); expect(u.responses).toEqual([{ text: 'u:hi', n: 1 }]); expect(u.status.name).toBe('OK'); expect(u.grpcurl).toContain('-plaintext'); expect(u.grpcurl).toContain('echo.Echo/Unary'); expect(u.grpcurl).toContain(`{"text":"hi"}`);
      expect((await grpcCall({ target, protoFile: proto, method: 'echo.Echo/ServerStream', messages: [{ text: 'x' }], insecure: true })).responses).toHaveLength(3);
      expect((await grpcCall({ target, protoFile: proto, method: 'echo.Echo/ClientStream', messages: [{ text: 'a' }, { text: 'b' }], insecure: true })).responses).toEqual([{ text: 'got', n: 2 }]);
      expect((await grpcCall({ target, protoFile: proto, method: 'echo.Echo/Bidi', messages: [{ text: 'a' }, { text: 'b' }], insecure: true })).responses.map((r: any) => r.text)).toEqual(['e:a', 'e:b']);
      expect(await grpcServices({ target, insecure: true })).toContain('echo.Echo');
      const viaRefl = await grpcCall({ target, method: 'echo.Echo/Unary', messages: [{ text: 'r' }], insecure: true }); expect(viaRefl.responses[0]).toMatchObject({ text: 'u:r' });
      const d = await grpcCall({ target, protoFile: proto, method: 'echo.Echo/Slow', messages: [{}], insecure: true, deadlineMs: 200 }); expect(d.status.name).toBe('DEADLINE_EXCEEDED');
    } finally { srv.forceShutdown(); }
  }, 30000);
});

describe('MQTT (FR-133)', () => {
  it('publish/subscribe at QoS 0,1,2 and retained message on subscribe', async () => {
    const broker = await Aedes.createBroker(); const server = net.createServer(broker.handle); await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok)); const url = `mqtt://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    try {
      for (const qos of [0, 1, 2] as const) { const r = await mqttSession({ url, topic: `t/${qos}`, payload: `p${qos}`, qos, retain: false, listenMs: 300, log: () => undefined }); expect(r.received.map((x) => x.payload)).toEqual([`p${qos}`]); expect(r.received[0].qos).toBe(qos); }
      await mqttSession({ url, topic: 'keep', payload: 'kept', qos: 1, retain: true, listenMs: 100, log: () => undefined });
      const late = await mqttSession({ url, topic: 'keep', qos: 1, retain: false, listenMs: 300, log: () => undefined }); expect(late.received[0]).toMatchObject({ payload: 'kept', retain: true });
    } finally { server.close(); await new Promise<void>((ok) => broker.close(() => ok())); }
  }, 30000);
});

describe('Socket.IO, WebSocket, MCP', () => {
  it('socket.io emit with ack and server event', async () => {
    const httpSrv = http.createServer(); const io = new IoServer(httpSrv); io.of('/chat').on('connection', (s) => { s.emit('hello', 'world'); s.on('ping', (d, ack) => ack({ pong: d })); });
    await new Promise<void>((ok) => httpSrv.listen(0, '127.0.0.1', ok)); const log: string[] = [];
    try { const r = await socketSession({ url: `http://127.0.0.1:${(httpSrv.address() as net.AddressInfo).port}/chat`, event: 'ping', data: { a: 1 }, listenMs: 2000, log: (s) => log.push(s) }); expect(r.ack).toEqual({ pong: { a: 1 } }); expect(r.events.some((e) => e.event === 'hello')).toBe(true); } finally { await io.close(); }
  }, 20000);
  it('websocket text, binary, headers on handshake, close code', async () => {
    let hdr = ''; const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' }); await new Promise((ok) => wss.on('listening', ok)); wss.on('connection', (s, q) => { hdr = String(q.headers['x-auth']); s.on('message', (d, bin) => s.send(d, { binary: bin })); });
    const msgs: any[] = []; const h = await connectWs(`ws://127.0.0.1:${(wss.address() as net.AddressInfo).port}`, { headers: { 'X-Auth': 'tok' } }, (m) => msgs.push(m));
    h.send('hello'); h.send(Buffer.from([1, 2, 255]), true); await new Promise((r) => setTimeout(r, 200)); h.close(1000); const closed = await h.done; wss.close();
    expect(hdr).toBe('tok'); expect(msgs.filter((m) => m.dir === 'in').map((m) => m.data)).toEqual(['hello', '0102ff']); expect(closed.code).toBe(1000);
  });
  it('mcp over stdio and http lists and calls a tool', async () => {
    const script = `let b='';process.stdin.on('data',d=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const l=b.slice(0,i);b=b.slice(i+1);if(!l.trim())continue;const m=JSON.parse(l);if(m.id===undefined)continue;const r=m.method==='tools/list'?{tools:[{name:'echo'}]}:m.method==='tools/call'?{content:[{type:'text',text:'called '+m.params.name}]}:m.method==='initialize'?{protocolVersion:'2025-03-26',capabilities:{}}:{};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:r})+'\\n');}})`;
    const cmd = `"${process.execPath}" -e "${script.replace(/"/g, '\\"')}"`; const s = await mcpList({ mode: 'stdio', target: cmd, callTool: { name: 'echo' } }); expect(s.tools).toEqual([{ name: 'echo' }]); expect((s.result as any).content[0].text).toBe('called echo');
    const srv = http.createServer((q, r) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => { const m = JSON.parse(b); if (m.id === undefined) { r.writeHead(202); return r.end(); } const res = m.method === 'tools/list' ? { tools: [{ name: 'h' }] } : m.method === 'tools/call' ? { ok: true } : {}; r.writeHead(200, { 'content-type': 'text/event-stream' }); r.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: res })}\n\n`); }); });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok)); const h = await mcpList({ mode: 'http', target: `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}/mcp`, callTool: { name: 'h' } }); srv.close(); expect(h.tools).toEqual([{ name: 'h' }]); expect(h.result).toEqual({ ok: true }); void spawn;
  }, 30000);
});
