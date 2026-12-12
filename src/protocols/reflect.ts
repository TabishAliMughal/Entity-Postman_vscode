import * as grpc from '@grpc/grpc-js';
import * as loader from '@grpc/proto-loader';
import * as protobuf from 'protobufjs';

// Minimal server-reflection client (grpc.reflection.v1alpha), pure JS.
const PROTO = `syntax = "proto3"; package grpc.reflection.v1alpha;
service ServerReflection { rpc ServerReflectionInfo(stream ServerReflectionRequest) returns (stream ServerReflectionResponse); }
message ServerReflectionRequest { string host = 1; oneof message_request { string file_by_filename = 3; string file_containing_symbol = 4; string list_services = 7; } }
message ServerReflectionResponse { string valid_host = 1; ServerReflectionRequest original_request = 2; oneof message_response { FileDescriptorResponse file_descriptor_response = 4; ListServiceResponse list_services_response = 6; ErrorResponse error_response = 7; } }
message FileDescriptorResponse { repeated bytes file_descriptor_proto = 1; }
message ListServiceResponse { repeated ServiceResponse service = 1; }
message ServiceResponse { string name = 1; }
message ErrorResponse { int32 error_code = 1; string error_message = 2; }`;
export class ReflectionService {
  private client: grpc.Client;
  constructor(target: string, creds: grpc.ChannelCredentials) {
    const root = protobuf.parse(PROTO, { keepCase: true }).root; const def = grpc.loadPackageDefinition(loader.fromJSON(root.toJSON() as never, { keepCase: true, defaults: true, oneofs: true })) as unknown as { grpc: { reflection: { v1alpha: { ServerReflection: grpc.ServiceClientConstructor } } } };
    this.client = new def.grpc.reflection.v1alpha.ServerReflection(target, creds);
  }
  private ask(req: Record<string, string>): Promise<Record<string, any>[]> {
    return new Promise((ok, fail) => { const s = (this.client as any).ServerReflectionInfo(); const out: Record<string, any>[] = []; s.on('data', (d: Record<string, any>) => { out.push(d); s.end(); }); s.on('error', fail); s.on('end', () => ok(out)); s.write(req); });
  }
  async list(): Promise<string[]> { const r = await this.ask({ list_services: '*' }); return (r[0]?.list_services_response?.service ?? []).map((x: { name: string }) => x.name); }
  async describe(symbols: string[]): Promise<protobuf.Root> {
    require('protobufjs/ext/descriptor'); const d = (protobuf as any).descriptor; const seen = new Set<string>(); const files: unknown[] = [];
    for (const sym of symbols) { const r = await this.ask({ file_containing_symbol: sym }); for (const b of r[0]?.file_descriptor_response?.file_descriptor_proto ?? []) { const k = Buffer.from(b).toString('base64'); if (!seen.has(k)) { seen.add(k); files.push(d.FileDescriptorProto.decode(Buffer.from(b))); } } }
    // dependencies (imported files) arrive in the same response; resolve in dependency order by retrying
    return (protobuf.Root as any).fromDescriptor(d.FileDescriptorSet.create({ file: files })).resolveAll();
  }
}
