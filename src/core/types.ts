export interface KV { name: string; value: string; enabled?: boolean; description?: string }
export interface Body { mode: 'none' | 'json' | 'text' | 'xml' | 'html' | 'javascript' | 'form' | 'multipart' | 'binary' | 'graphql'; text?: string; form?: KV[]; file?: string; query?: string; variables?: string; operationName?: string }
export interface Auth { type: string; [k: string]: unknown }
export type Assertion =
  | { type: 'status'; equals?: number; in?: number[] }
  | { type: 'bodyRegex'; pattern: string }
  | { type: 'jsonPath'; path: string; equals?: unknown; exists?: boolean }
  | { type: 'header'; name: string; equals?: string; matches?: string }
  | { type: 'jsonSchema'; schema: unknown }
  | { type: 'timeUnder'; ms: number }
  | { type: 'sizeUnder'; bytes: number }
  | { type: 'correlationEcho'; expect: 'same' | 'replaced' | 'none' };
export interface Extract { from: 'jsonPath' | 'header' | 'regex' | 'status'; path?: string; name?: string; pattern?: string; variable: string; scope: 'runtime' | 'environment' }
export interface SkipRule { when: 'schemeIs' | 'varMissing'; value: string; reason: string }
export interface RequestFile {
  schemaVersion: number; kind: 'request'; id: string; name: string; order?: number; tags?: string[]; description?: string;
  method: string; url: string; params?: KV[]; headers?: KV[]; body?: Body; auth?: Auth;
  settings?: { timeoutSeconds?: number; followRedirects?: boolean; maxRedirects?: number; verifyTls?: boolean; sendCookies?: boolean; encodeUrl?: boolean };
  assertions?: Assertion[]; extract?: Extract[]; skipIf?: SkipRule[]; expected?: { status?: number };
  examples?: { name: string; status: number; headers: KV[]; body: string }[];
  [k: string]: unknown;
}
export interface Scripts { enabled?: boolean; preRequest?: string; postResponse?: string }
export interface FolderFile { scripts?: Scripts; schemaVersion: number; kind: 'folder'; id: string; name: string; order?: number; description?: string; defaults?: { auth?: Auth; headers?: KV[]; variables?: KV[] }; [k: string]: unknown }
export interface EnvFile { schemaVersion: number; kind: 'environment'; id: string; name: string; variables: { name: string; value: string; secret?: boolean }[]; defaults?: { baseUrl?: string; verifyTls?: boolean }; [k: string]: unknown }
export interface TlsOptions { ca?: string | Buffer; cert?: string | Buffer; key?: string | Buffer; pfx?: Buffer; passphrase?: string; minVersion?: 'TLSv1' | 'TLSv1.1' | 'TLSv1.2' | 'TLSv1.3'; maxVersion?: 'TLSv1.2' | 'TLSv1.3' | 'TLSv1.1' | 'TLSv1'; ciphers?: string }
export interface ProxyOptions { url: string; noProxy?: string[]; username?: string; password?: string }
export interface WireRequest { http?: '1.1' | '2' | '2c'; keepMethod?: boolean; keepAuth?: boolean; agent?: import('node:http').Agent; tls?: TlsOptions; proxy?: ProxyOptions; socketPath?: string; method: string; url: string; headers: [string, string][]; body?: Buffer; timeoutMs: number; followRedirects: boolean; maxRedirects: number; verifyTls: boolean }
export interface WireResponse { notice?: string; remoteIp?: string; protocol?: string; rawRequest?: string; timings?: { dnsMs?: number; connectMs?: number; tlsMs?: number; firstByteMs?: number; downloadMs?: number; totalMs: number }; cert?: { subject: string; validTo: string }; proxyUsed?: string; status: number; statusText: string; headers: [string, string][]; body: Buffer; truncated: boolean; timeMs: number; error?: string }
export const SCHEMA_VERSION = 1;
