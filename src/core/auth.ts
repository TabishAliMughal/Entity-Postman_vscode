import { createHash, createHmac, createSign, randomBytes, constants } from 'node:crypto';
import type { WireRequest } from './types';
import { md4 } from './md4';

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha = (a: string, d: string | Buffer, enc: 'hex' | 'base64' = 'hex') => createHash(a).update(d).digest(enc);
const hmac = (a: string, k: string | Buffer, d: string | Buffer) => createHmac(a, k).update(d).digest();
const setHeader = (r: WireRequest, n: string, v: string) => { r.headers = r.headers.filter(([k]) => k.toLowerCase() !== n.toLowerCase()); r.headers.push([n, v]); };
const getHeader = (r: WireRequest, n: string) => r.headers.find(([k]) => k.toLowerCase() === n.toLowerCase())?.[1];

// ---- JWT (HS/RS/ES/PS) ----
export function signJwt(payload: object, key: string, alg = 'HS256', headerExtra: object = {}): string {
  const header = { alg, typ: 'JWT', ...headerExtra };
  const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  const hash = `sha${alg.slice(2)}`;
  let sig: Buffer;
  if (alg.startsWith('HS')) sig = hmac(hash, key, input);
  else {
    const s = createSign(hash).update(input);
    if (alg.startsWith('RS')) sig = s.sign(key);
    else if (alg.startsWith('PS')) sig = s.sign({ key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST });
    else if (alg.startsWith('ES')) sig = s.sign({ key, dsaEncoding: 'ieee-p1363' });
    else throw new Error(`unsupported JWT alg ${alg}`);
  }
  return `${input}.${b64u(sig)}`;
}

// ---- Digest ----
export interface DigestChallenge { realm: string; nonce: string; qop?: string; opaque?: string; algorithm?: string }
export function parseDigest(h: string): DigestChallenge | undefined {
  if (!/^\s*digest\s/i.test(h)) return;
  const o: Record<string, string> = {}; for (const m of h.replace(/^\s*digest\s+/i, '').matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)) o[m[1].toLowerCase()] = m[2] ?? m[3];
  return o.nonce ? (o as unknown as DigestChallenge) : undefined;
}
export function digestHeader(c: DigestChallenge, method: string, uri: string, user: string, pass: string, cnonce = randomBytes(8).toString('hex'), nc = '00000001'): string {
  const alg = (c.algorithm ?? 'MD5').toUpperCase().replace('-SESS', ''); const h = (s: string) => sha(alg === 'SHA-256' ? 'sha256' : 'md5', s);
  let ha1 = h(`${user}:${c.realm}:${pass}`); if ((c.algorithm ?? '').toLowerCase().endsWith('-sess')) ha1 = h(`${ha1}:${c.nonce}:${cnonce}`);
  const ha2 = h(`${method}:${uri}`); const qop = c.qop?.split(',').map((x) => x.trim()).includes('auth') ? 'auth' : undefined;
  const response = qop ? h(`${ha1}:${c.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : h(`${ha1}:${c.nonce}:${ha2}`);
  const parts = [`username="${user}"`, `realm="${c.realm}"`, `nonce="${c.nonce}"`, `uri="${uri}"`, `response="${response}"`];
  if (c.algorithm) parts.push(`algorithm=${c.algorithm}`); if (c.opaque) parts.push(`opaque="${c.opaque}"`); if (qop) parts.push(`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`);
  return `Digest ${parts.join(', ')}`;
}

// ---- AWS SigV4 ----
export interface SigV4 { accessKey: string; secretKey: string; region: string; service: string; sessionToken?: string; now?: Date }
export function signSigV4(r: WireRequest, o: SigV4): void {
  const u = new URL(r.url); const d = (o.now ?? new Date()).toISOString().replace(/[:-]|\.\d{3}/g, ''); const day = d.slice(0, 8);
  const body = r.body ?? Buffer.alloc(0); const payloadHash = sha('sha256', body);
  setHeader(r, 'Host', u.host); setHeader(r, 'X-Amz-Date', d); if (o.sessionToken) setHeader(r, 'X-Amz-Security-Token', o.sessionToken);
  const hs = r.headers.map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, ' ')] as const).filter(([k]) => k !== 'authorization').sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const signed = hs.map(([k]) => k).join(';');
  const qs = [...u.searchParams.entries()].map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).sort().join('&');
  const canon = [r.method, u.pathname || '/', qs, hs.map(([k, v]) => `${k}:${v}\n`).join(''), signed, payloadHash].join('\n');
  const scope = `${day}/${o.region}/${o.service}/aws4_request`;
  const sts = `AWS4-HMAC-SHA256\n${d}\n${scope}\n${sha('sha256', canon)}`;
  const k = hmac('sha256', hmac('sha256', hmac('sha256', hmac('sha256', `AWS4${o.secretKey}`, day), o.region), o.service), 'aws4_request');
  setHeader(r, 'Authorization', `AWS4-HMAC-SHA256 Credential=${o.accessKey}/${scope}, SignedHeaders=${signed}, Signature=${hmac('sha256', k, sts).toString('hex')}`);
}

// ---- OAuth 1.0a ----
const enc1 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
export interface OAuth1 { consumerKey: string; consumerSecret: string; token?: string; tokenSecret?: string; method?: 'HMAC-SHA1' | 'HMAC-SHA256' | 'PLAINTEXT'; nonce?: string; timestamp?: string }
export function signOAuth1(r: WireRequest, o: OAuth1): void {
  const u = new URL(r.url); const method = o.method ?? 'HMAC-SHA1';
  const p: Record<string, string> = { oauth_consumer_key: o.consumerKey, oauth_nonce: o.nonce ?? randomBytes(8).toString('hex'), oauth_signature_method: method, oauth_timestamp: o.timestamp ?? String(Math.floor(Date.now() / 1000)), oauth_version: '1.0' };
  if (o.token) p.oauth_token = o.token;
  const all: [string, string][] = [...Object.entries(p), ...u.searchParams.entries()];
  if (/x-www-form-urlencoded/i.test(getHeader(r, 'content-type') ?? '') && r.body) for (const [k, v] of new URLSearchParams(r.body.toString())) all.push([k, v]);
  const norm = all.map(([k, v]) => [enc1(k), enc1(v)]).sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1)).map((x) => x.join('=')).join('&');
  const base = [r.method, enc1(`${u.protocol}//${u.host}${u.pathname}`), enc1(norm)].join('&'); const key = `${enc1(o.consumerSecret)}&${enc1(o.tokenSecret ?? '')}`;
  p.oauth_signature = method === 'PLAINTEXT' ? key : hmac(method === 'HMAC-SHA256' ? 'sha256' : 'sha1', key, base).toString('base64');
  setHeader(r, 'Authorization', 'OAuth ' + Object.entries(p).map(([k, v]) => `${enc1(k)}="${enc1(v)}"`).join(', '));
}

// ---- Hawk ----
export interface Hawk { id: string; key: string; algorithm?: 'sha256' | 'sha1'; ext?: string; nonce?: string; ts?: number; payload?: boolean }
export function signHawk(r: WireRequest, o: Hawk): void {
  const u = new URL(r.url); const alg = o.algorithm ?? 'sha256'; const ts = o.ts ?? Math.floor(Date.now() / 1000); const nonce = o.nonce ?? randomBytes(4).toString('hex');
  let hash = '';
  if (o.payload && r.body) { const ct = (getHeader(r, 'content-type') ?? '').split(';')[0].trim().toLowerCase(); hash = createHash(alg).update(`hawk.1.payload\n${ct}\n`).update(r.body).update('\n').digest('base64'); }
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  const norm = `hawk.1.header\n${ts}\n${nonce}\n${r.method}\n${u.pathname}${u.search}\n${u.hostname}\n${port}\n${hash}\n${o.ext ?? ''}\n`;
  const mac = createHmac(alg, o.key).update(norm).digest('base64');
  setHeader(r, 'Authorization', `Hawk id="${o.id}", ts="${ts}", nonce="${nonce}"${hash ? `, hash="${hash}"` : ''}${o.ext ? `, ext="${o.ext}"` : ''}, mac="${mac}"`);
}

// ---- WSSE UsernameToken ----
export function wsseHeader(user: string, pass: string, nonce = randomBytes(8).toString('hex'), created = new Date().toISOString()): string {
  const digest = createHash('sha1').update(nonce).update(created).update(pass).digest('base64');
  return `UsernameToken Username="${user}", PasswordDigest="${digest}", Nonce="${Buffer.from(nonce).toString('base64')}", Created="${created}"`;
}

// ---- Akamai EdgeGrid ----
export interface EdgeGrid { clientToken: string; clientSecret: string; accessToken: string; timestamp?: string; nonce?: string; headersToSign?: string[] }
export function signEdgeGrid(r: WireRequest, o: EdgeGrid): void {
  const u = new URL(r.url); const ts = o.timestamp ?? new Date().toISOString().replace(/[-:]|\.\d{3}/g, '').replace(/^(\d{8})T/, '$1T').replace(/Z$/, '+0000');
  const nonce = o.nonce ?? randomBytes(16).toString('hex');
  const auth = `EG1-HMAC-SHA256 client_token=${o.clientToken};access_token=${o.accessToken};timestamp=${ts};nonce=${nonce};`;
  const body = r.method === 'POST' && r.body ? sha('sha256', r.body.subarray(0, 131072), 'base64') : '';
  const hdrs = (o.headersToSign ?? []).map((h) => `${h.toLowerCase()}:${(getHeader(r, h) ?? '').trim().replace(/\s+/g, ' ')}`).join('\t');
  const data = [r.method, u.protocol.slice(0, -1), u.host, u.pathname + u.search, hdrs, body, auth].join('\t');
  const sigKey = createHmac('sha256', o.clientSecret).update(ts).digest('base64');
  setHeader(r, 'Authorization', `${auth}signature=${createHmac('sha256', sigKey).update(data).digest('base64')}`);
}

// ---- ASAP (Atlassian service auth: RS256 JWT) ----
export function asapToken(o: { issuer: string; audience: string; keyId: string; privateKey: string; subject?: string; now?: number }): string {
  const t = o.now ?? Math.floor(Date.now() / 1000);
  return signJwt({ iss: o.issuer, aud: o.audience, iat: t, exp: t + 3600, jti: randomBytes(8).toString('hex'), ...(o.subject ? { sub: o.subject } : {}) }, o.privateKey, 'RS256', { kid: o.keyId });
}

// ---- netrc ----
export function netrcLookup(text: string, host: string): { login: string; password: string } | undefined {
  const t = text.split(/\s+/).filter(Boolean); let cur: Record<string, string> | undefined; let hit: Record<string, string> | undefined; let def: Record<string, string> | undefined;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === 'machine') { cur = { machine: t[++i] }; if (cur.machine === host) hit = cur; }
    else if (t[i] === 'default') def = cur = {};
    else if (cur && ['login', 'password'].includes(t[i])) cur[t[i]] = t[++i];
  }
  const r = hit ?? def; return r?.login ? { login: r.login, password: r.password ?? '' } : undefined;
}

// ---- OAuth2 helpers ----
export function pkce(): { verifier: string; challenge: string } { const verifier = b64u(randomBytes(32)); return { verifier, challenge: b64u(createHash('sha256').update(verifier).digest()) }; }
export function authorizeUrl(o: { authUrl: string; clientId: string; redirectUri: string; scope?: string; state: string; challenge?: string; responseType?: 'code' | 'token' }): string {
  const u = new URL(o.authUrl); const q = u.searchParams;
  q.set('response_type', o.responseType ?? 'code'); q.set('client_id', o.clientId); q.set('redirect_uri', o.redirectUri); q.set('state', o.state); if (o.scope) q.set('scope', o.scope);
  if (o.challenge) { q.set('code_challenge', o.challenge); q.set('code_challenge_method', 'S256'); } return u.toString();
}
export function parseRedirect(url: string, expectedState: string): { code?: string; token?: string; error?: string } {
  const u = new URL(url, 'http://x'); const p = new URLSearchParams(u.search || u.hash.replace(/^#/, '')); const hp = new URLSearchParams(u.hash.replace(/^#/, ''));
  const get = (k: string) => p.get(k) ?? hp.get(k) ?? undefined;
  if (get('state') !== expectedState) return { error: 'state mismatch' };
  if (get('error')) return { error: get('error') };
  return { code: get('code'), token: get('access_token') };
}
export interface Token { accessToken: string; refreshToken?: string; expiresAt?: number; tokenType?: string }
export function tokenFromResponse(body: string, now = Date.now()): Token {
  const j = JSON.parse(body); if (!j.access_token) throw new Error(j.error_description ?? j.error ?? 'no access_token in token response');
  return { accessToken: j.access_token, refreshToken: j.refresh_token, tokenType: j.token_type, expiresAt: j.expires_in ? now + Number(j.expires_in) * 1000 : undefined };
}
export const tokenValid = (t: Token | undefined, now = Date.now()): t is Token => !!t && (!t.expiresAt || t.expiresAt - 5000 > now);
export function tokenRequest(o: { tokenUrl: string; grant: 'client_credentials' | 'password' | 'authorization_code' | 'refresh_token' | 'device_code'; clientId: string; clientSecret?: string; clientAuth?: 'header' | 'body'; scope?: string; username?: string; password?: string; code?: string; redirectUri?: string; verifier?: string; refreshToken?: string; deviceCode?: string }): WireRequest {
  const f = new URLSearchParams({ grant_type: o.grant === 'device_code' ? 'urn:ietf:params:oauth:grant-type:device_code' : o.grant });
  const add = (k: string, v?: string) => v && f.set(k, v);
  add('scope', o.scope); add('username', o.username); add('password', o.password); add('code', o.code); add('redirect_uri', o.redirectUri); add('code_verifier', o.verifier); add('refresh_token', o.refreshToken); add('device_code', o.deviceCode);
  const headers: [string, string][] = [['Content-Type', 'application/x-www-form-urlencoded'], ['Accept', 'application/json']];
  if (o.clientAuth === 'body' || !o.clientSecret) { f.set('client_id', o.clientId); if (o.clientSecret) f.set('client_secret', o.clientSecret); }
  else headers.push(['Authorization', `Basic ${Buffer.from(`${encodeURIComponent(o.clientId)}:${encodeURIComponent(o.clientSecret)}`).toString('base64')}`]);
  return { method: 'POST', url: o.tokenUrl, headers, body: Buffer.from(f.toString()), timeoutMs: 30000, followRedirects: false, maxRedirects: 0, verifyTls: true };
}

// ---- NTLM (v2) message builders; the host drives the one-socket handshake ----
const u16 = (s: string) => Buffer.from(s, 'utf16le');
export function ntlmType1(domain = '', workstation = ''): Buffer {
  const d = Buffer.from(domain.toUpperCase(), 'ascii'); const w = Buffer.from(workstation.toUpperCase(), 'ascii'); const b = Buffer.alloc(32 + d.length + w.length);
  b.write('NTLMSSP\0', 0, 'ascii'); b.writeUInt32LE(1, 8); b.writeUInt32LE(0x00088207, 12);
  b.writeUInt16LE(d.length, 16); b.writeUInt16LE(d.length, 18); b.writeUInt32LE(32 + w.length, 20);
  b.writeUInt16LE(w.length, 24); b.writeUInt16LE(w.length, 26); b.writeUInt32LE(32, 28); w.copy(b, 32); d.copy(b, 32 + w.length); return b;
}
export function ntlmParseType2(b: Buffer): { challenge: Buffer; targetInfo: Buffer; flags: number } {
  if (b.toString('ascii', 0, 7) !== 'NTLMSSP' || b.readUInt32LE(8) !== 2) throw new Error('not an NTLM type 2 message');
  const tiLen = b.readUInt16LE(40), tiOff = b.readUInt32LE(44); return { challenge: b.subarray(24, 32), targetInfo: b.subarray(tiOff, tiOff + tiLen), flags: b.readUInt32LE(20) };
}
export function ntlmV2Hash(user: string, domain: string, pass: string): Buffer {
  const nt = md4(u16(pass)); return hmac('md5', nt, u16(user.toUpperCase() + domain));
}
export function ntlmType3(t2: { challenge: Buffer; targetInfo: Buffer }, user: string, pass: string, domain = '', workstation = '', clientNonce = randomBytes(8), time = BigInt(Date.now() + 11644473600000) * 10000n): Buffer {
  const ts = Buffer.alloc(8); ts.writeBigUInt64LE(time);
  const blob = Buffer.concat([Buffer.from([1, 1, 0, 0, 0, 0, 0, 0]), ts, clientNonce, Buffer.alloc(4), t2.targetInfo, Buffer.alloc(4)]);
  const key = ntlmV2Hash(user, domain, pass); const proof = hmac('md5', key, Buffer.concat([t2.challenge, blob]));
  const ntResp = Buffer.concat([proof, blob]); const lm = Buffer.concat([hmac('md5', key, Buffer.concat([t2.challenge, clientNonce])), clientNonce]);
  const parts = [u16(domain), u16(user), u16(workstation), lm, ntResp, Buffer.alloc(0)]; let off = 64; const head = Buffer.alloc(64);
  head.write('NTLMSSP\0', 0, 'ascii'); head.writeUInt32LE(3, 8);
  const order = [3, 4, 5, 1, 2]; // lm, nt, domain, user, workstation field order in header
  const field = (pos: number, buf: Buffer) => { head.writeUInt16LE(buf.length, pos); head.writeUInt16LE(buf.length, pos + 2); head.writeUInt32LE(off, pos + 4); off += buf.length; return buf; };
  const out = [field(12, parts[3]), field(20, parts[4]), field(28, parts[0]), field(36, parts[1]), field(44, parts[2]), field(52, parts[5])]; void order;
  head.writeUInt32LE(0x00088205, 60); return Buffer.concat([head, ...out]);
}
