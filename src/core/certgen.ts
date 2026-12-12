import { createSign, generateKeyPairSync, randomBytes } from 'node:crypto';

// Minimal DER encoder: just enough for a self-signed X.509 v3 certificate, so no native module or forge is needed.
const len = (n: number) => (n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]));
const tlv = (t: number, ...c: Buffer[]) => { const b = Buffer.concat(c); return Buffer.concat([Buffer.from([t]), len(b.length), b]); };
const seq = (...c: Buffer[]) => tlv(0x30, ...c); const set = (...c: Buffer[]) => tlv(0x31, ...c);
const int = (b: Buffer) => { let x = b; while (x.length > 1 && x[0] === 0 && !(x[1] & 0x80)) x = x.subarray(1); return tlv(0x02, x[0] & 0x80 ? Buffer.concat([Buffer.from([0]), x]) : x); };
const oid = (s: string) => { const p = s.split('.').map(Number); const out = [p[0] * 40 + p[1]]; for (const n of p.slice(2)) { const b = [n & 127]; let v = n >> 7; while (v) { b.unshift((v & 127) | 128); v >>= 7; } out.push(...b); } return tlv(0x06, Buffer.from(out)); };
const utc = (d: Date) => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
const SHA256_RSA = seq(oid('1.2.840.113549.1.1.11'), tlv(0x05));

const octets = (b: Buffer) => tlv(0x04, b); const ctx = (n: number, ...c: Buffer[]) => tlv(0xa0 + n, ...c);
const contentData = (inner: Buffer) => seq(oid('1.2.840.113549.1.7.1'), ctx(0, octets(inner)));
// PKCS#12 without a password or MAC (unencrypted key bag), enough for tls/https `pfx` and for importing the throwaway certificate elsewhere (FR-051).
export function pfxOf(certDer: Buffer, pkcs8Der: Buffer): Buffer {
  const certBag = seq(oid('1.2.840.113549.1.12.10.1.3'), ctx(0, seq(oid('1.2.840.113549.1.9.22.1'), ctx(0, octets(certDer)))));
  const keyBag = seq(oid('1.2.840.113549.1.12.10.1.1'), ctx(0, pkcs8Der));
  return seq(int(Buffer.from([3])), contentData(seq(contentData(seq(certBag, keyBag)))));
}

export interface Throwaway { pfx: Buffer; certPem: string; keyPem: string; notAfter: Date; subject: string }
export function throwawayCert(cn = 'entity-api-client-throwaway', days = 30, now = new Date()): Throwaway {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer; const name = seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn)))));
  const after = new Date(now.getTime() + days * 86400000);
  const tbs = seq(tlv(0xa0, int(Buffer.from([2]))), int(Buffer.concat([Buffer.from([1]), randomBytes(8)])), SHA256_RSA, name, seq(utc(new Date(now.getTime() - 60000)), utc(after)), name, spki);
  const sig = createSign('sha256').update(tbs).sign(privateKey);
  const cert = seq(tbs, SHA256_RSA, tlv(0x03, Buffer.concat([Buffer.from([0]), sig])));
  const pem = (b: Buffer, l: string) => `-----BEGIN ${l}-----\n${b.toString('base64').replace(/(.{64})/g, '$1\n')}\n-----END ${l}-----\n`.replace(/\n\n/g, '\n');
  return { pfx: pfxOf(cert, privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer), certPem: pem(cert, 'CERTIFICATE'), keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, notAfter: after, subject: cn };
}
