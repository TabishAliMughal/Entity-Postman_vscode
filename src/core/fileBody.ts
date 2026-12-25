import { randomUUID } from 'node:crypto';
import type { Body, WireRequest } from './types';
import { resolve, type Scopes } from './vars';

// multipart and binary bodies (FR-023): files are named by path in the request and read at send time.
export async function withFileBody(wire: WireRequest, body: Body | undefined, root: string, scopes: Scopes, read: (path: string) => Promise<Buffer>, trusted = true): Promise<WireRequest> {
  if (body?.mode !== 'multipart' && body?.mode !== 'binary') return wire;
  const R = (s: string) => resolve(s, scopes).text;
  const load = async (file: string) => {
    const absolute = /^([a-zA-Z]:|\/)/.test(file); const full = absolute ? file : `${root}/${file}`;
    if (!trusted && (absolute || file.split(/[\\/]/).includes('..'))) throw new Error(`file bodies outside the workspace are blocked in an untrusted workspace: ${file}`);
    try { return await read(full); } catch { throw new Error(`body file not found: ${full}`); }
  };
  const has = wire.headers.some(([k]) => k.toLowerCase() === 'content-type');
  const typed = (type: string, data: Buffer): WireRequest => ({ ...wire, body: data, headers: has ? wire.headers : [...wire.headers, ['Content-Type', type]] });
  if (body.mode === 'binary') return body.file ? typed('application/octet-stream', await load(R(body.file))) : wire;
  const boundary = `----entity${randomUUID().replace(/-/g, '')}`; const parts: Buffer[] = [];
  const quoted = (s: string) => s.replace(/["\r\n]/g, (c) => encodeURIComponent(c));
  for (const f of (body.form ?? []).filter((x) => x.enabled !== false)) {
    const value = R(f.value); const file = /^@([^;]+)(?:;type=([^;\r\n]+))?$/.exec(value);
    const head = `--${boundary}\r\nContent-Disposition: form-data; name="${quoted(R(f.name))}"`;
    if (file) parts.push(Buffer.from(`${head}; filename="${quoted(file[1].split(/[\\/]/).pop()!)}"\r\nContent-Type: ${file[2] ?? 'application/octet-stream'}\r\n\r\n`), await load(file[1]), Buffer.from('\r\n'));
    else parts.push(Buffer.from(`${head}\r\n\r\n${value}\r\n`));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  // a hand-written Content-Type without the boundary would make the body unreadable
  return { ...wire, body: Buffer.concat(parts), headers: [...wire.headers.filter(([k]) => k.toLowerCase() !== 'content-type'), ['Content-Type', `multipart/form-data; boundary=${boundary}`]] };
}
