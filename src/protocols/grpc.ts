import * as grpc from '@grpc/grpc-js';
import * as loader from '@grpc/proto-loader';
import { ReflectionService } from './reflect';

export interface GrpcArgs { target: string; protoFile?: string; includeDirs?: string[]; method: string; messages: unknown[]; metadata?: Record<string, string>; insecure?: boolean; deadlineMs?: number; ca?: Buffer }
const OPTS: loader.Options = { keepCase: false, longs: String, enums: String, defaults: true, oneofs: true };

async function definition(a: { target: string; protoFile?: string; includeDirs?: string[]; insecure?: boolean }) {
  if (a.protoFile) return grpc.loadPackageDefinition(loader.loadSync(a.protoFile, { ...OPTS, includeDirs: a.includeDirs }));
  const creds = a.insecure === false ? grpc.credentials.createSsl() : grpc.credentials.createInsecure();
  const refl = new ReflectionService(a.target, creds); const services = await refl.list(); const root = await refl.describe(services.filter((s) => !s.startsWith('grpc.reflection')));
  return grpc.loadPackageDefinition(loader.fromJSON(root.toJSON() as never, OPTS));
}
const find = (pkg: grpc.GrpcObject, path: string): unknown => path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], pkg);

export async function grpcServices(a: { target: string; insecure?: boolean }): Promise<string[]> {
  return new ReflectionService(a.target, a.insecure === false ? grpc.credentials.createSsl() : grpc.credentials.createInsecure()).list();
}

// Unary, server streaming, client streaming and bidirectional (FR-131). Returns responses plus trailers/status.
export async function grpcCall(a: GrpcArgs): Promise<{ responses: unknown[]; status: { code: number; name: string; details: string }; grpcurl: string }> {
  const [svcPath, mName] = a.method.split('/'); const pkg = await definition(a); const Svc = find(pkg, svcPath) as grpc.ServiceClientConstructor | undefined;
  if (!Svc) throw new Error(`service ${svcPath} not found`);
  const client = new Svc(a.target, a.insecure === false ? (a.ca ? grpc.credentials.createSsl(a.ca) : grpc.credentials.createSsl()) : grpc.credentials.createInsecure());
  const m = (Svc.service as Record<string, grpc.MethodDefinition<unknown, unknown>>)[mName]; if (!m) throw new Error(`method ${mName} not found in ${svcPath}`);
  const md = new grpc.Metadata(); for (const [k, v] of Object.entries(a.metadata ?? {})) md.set(k, v); const deadline = new Date(Date.now() + (a.deadlineMs ?? 30000));
  const grpcurl = `grpcurl ${a.insecure === false ? '' : '-plaintext '}${Object.entries(a.metadata ?? {}).map(([k, v]) => `-H '${k}: ${v}' `).join('')}-d '${JSON.stringify(a.messages.length === 1 ? a.messages[0] : a.messages).replace(/'/g, "'\\''")}' ${a.target} ${a.method.replace('/', '/')}`;
  const responses: unknown[] = [];
  const finish = (code: number, details: string) => ({ responses, status: { code, name: grpc.status[code], details }, grpcurl });
  return new Promise((ok) => {
    const done = (e: grpc.ServiceError | null) => { client.close(); ok(e ? finish(e.code, e.details) : finish(0, '')); };
    const call = client[mName] as (...x: unknown[]) => grpc.ClientUnaryCall | grpc.ClientReadableStream<unknown> | grpc.ClientWritableStream<unknown> | grpc.ClientDuplexStream<unknown, unknown>;
    const fn = (client as unknown as Record<string, (...x: unknown[]) => unknown>)[mName] ? mName : undefined; void call; void fn;
    const c = client as unknown as Record<string, (...x: unknown[]) => never>;
    if (!m.requestStream && !m.responseStream) c[mName](a.messages[0], md, { deadline }, (e: grpc.ServiceError | null, r: unknown) => { if (!e) responses.push(r); done(e); });
    else if (!m.requestStream) { const s = c[mName](a.messages[0], md, { deadline }) as grpc.ClientReadableStream<unknown>; s.on('data', (d) => responses.push(d)); s.on('error', (e: grpc.ServiceError) => done(e)); s.on('end', () => done(null)); }
    else if (!m.responseStream) { const s = c[mName](md, { deadline }, (e: grpc.ServiceError | null, r: unknown) => { if (!e) responses.push(r); done(e); }) as grpc.ClientWritableStream<unknown>; a.messages.forEach((x) => s.write(x)); s.end(); }
    else { const s = c[mName](md, { deadline }) as grpc.ClientDuplexStream<unknown, unknown>; s.on('data', (d) => responses.push(d)); s.on('error', (e: grpc.ServiceError) => done(e)); s.on('end', () => done(null)); a.messages.forEach((x) => s.write(x)); s.end(); }
  });
}
