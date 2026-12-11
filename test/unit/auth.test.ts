import { describe, it, expect } from 'vitest';
import { createHmac, createVerify, generateKeyPairSync } from 'node:crypto';
import * as http from 'node:http';
import { signJwt, parseDigest, digestHeader, signSigV4, signOAuth1, signHawk, wsseHeader, signEdgeGrid, asapToken, netrcLookup, pkce, authorizeUrl, parseRedirect, tokenFromResponse, tokenValid, tokenRequest, ntlmType1, ntlmParseType2, ntlmV2Hash, ntlmType3 } from '../../src/core/auth';
import { md4 } from '../../src/core/md4';
import { send } from '../../src/core/send';
import type { WireRequest } from '../../src/core/types';
import { createHash } from 'node:crypto';

const w = (o: Partial<WireRequest> = {}): WireRequest => ({ method: 'GET', url: 'https://example.amazonaws.com/', headers: [], timeoutMs: 5000, followRedirects: false, maxRedirects: 10, verifyTls: true, ...o });
const hdr = (r: WireRequest, n: string) => r.headers.find(([k]) => k.toLowerCase() === n.toLowerCase())?.[1];

describe('MD4 and NTLM (FR-046)', () => {
  it('md4 RFC 1320 vectors', () => { expect(md4(Buffer.from('')).toString('hex')).toBe('31d6cfe0d16ae931b73c59d7e0c089c0'); expect(md4(Buffer.from('abc')).toString('hex')).toBe('a448017aaf21d8525fc10ae87aa6729d'); expect(md4(Buffer.from('message digest')).toString('hex')).toBe('d9130a8164549fe818874806e1c7014b'); });
  it('NTOWFv2 MS-NLMP vector', () => { expect(ntlmV2Hash('User', 'Domain', 'Password').toString('hex')).toBe('0c868a403bfd7a93a3001ef22ef02e3f'); });
  it('type1 and type3 messages are well formed', () => {
    const t1 = ntlmType1('DOM', 'WS'); expect(t1.toString('ascii', 0, 7)).toBe('NTLMSSP'); expect(t1.readUInt32LE(8)).toBe(1);
    const t2 = Buffer.alloc(56); t2.write('NTLMSSP\0', 0, 'ascii'); t2.writeUInt32LE(2, 8); Buffer.from('0123456789abcdef', 'hex').copy(t2, 24); t2.writeUInt16LE(0, 40); t2.writeUInt32LE(56, 44);
    const p = ntlmParseType2(t2); const t3 = ntlmType3(p, 'user', 'pass', 'DOM', 'WS'); expect(t3.readUInt32LE(8)).toBe(3);
    expect(t3.subarray(t3.readUInt32LE(40), t3.readUInt32LE(40) + t3.readUInt16LE(36)).toString('utf16le')).toBe('user');
    expect(() => ntlmParseType2(Buffer.from('garbage-garbage-garbage-garbage-garbage-garbage'))).toThrow();
  });
});

describe('auth signers', () => {
  it('JWT HS256 verifies, RS256 verifies, ES256 verifies', () => {
    const t = signJwt({ sub: 'a' }, 'secret'); const [h, p, s] = t.split('.'); expect(createHmac('sha256', 'secret').update(`${h}.${p}`).digest('base64url')).toBe(s);
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }); const r = signJwt({ a: 1 }, rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, 'RS256').split('.');
    expect(createVerify('sha256').update(`${r[0]}.${r[1]}`).verify(rsa.publicKey, Buffer.from(r[2], 'base64url'))).toBe(true);
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }); const e = signJwt({ a: 1 }, ec.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, 'ES256').split('.');
    expect(createVerify('sha256').update(`${e[0]}.${e[1]}`).verify({ key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(e[2], 'base64url'))).toBe(true);
    const ps = signJwt({ a: 1 }, rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, 'PS256').split('.'); expect(ps).toHaveLength(3);
  });
  it('Digest RFC 2617 vector', () => {
    const c = parseDigest('Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"')!;
    expect(digestHeader(c, 'GET', '/dir/index.html', 'Mufasa', 'Circle Of Life', '0a4f113b')).toContain('response="6629fae49393a05397450978507c4ef1"');
  });
  it('SigV4 get-vanilla test vector', () => {
    const r = w(); signSigV4(r, { accessKey: 'AKIDEXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 'service', now: new Date('2015-08-30T12:36:00Z') });
    expect(hdr(r, 'Authorization')).toBe('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
  });
  it('OAuth1 signature matches an independent computation; PLAINTEXT', () => {
    const r = w({ method: 'POST', url: 'https://api.test/x?b=2&a=1' }); signOAuth1(r, { consumerKey: 'ck', consumerSecret: 'cs', token: 't', tokenSecret: 'ts', nonce: 'n', timestamp: '1' });
    const base = 'POST&https%3A%2F%2Fapi.test%2Fx&a%3D1%26b%3D2%26oauth_consumer_key%3Dck%26oauth_nonce%3Dn%26oauth_signature_method%3DHMAC-SHA1%26oauth_timestamp%3D1%26oauth_token%3Dt%26oauth_version%3D1.0';
    const sig = createHmac('sha1', 'cs&ts').update(base).digest('base64'); expect(hdr(r, 'Authorization')).toContain(`oauth_signature="${encodeURIComponent(sig)}"`);
    const p = w(); signOAuth1(p, { consumerKey: 'a', consumerSecret: 'b', method: 'PLAINTEXT' }); expect(hdr(p, 'Authorization')).toContain('oauth_signature="b%26"');
  });
  it('Hawk, WSSE, EdgeGrid, ASAP produce headers', () => {
    const h = w({ url: 'https://h.test/p?q=1' }); signHawk(h, { id: 'i', key: 'k', ts: 1, nonce: 'n' }); expect(hdr(h, 'Authorization')).toMatch(/^Hawk id="i", ts="1", nonce="n", mac="[A-Za-z0-9+/=]+"$/);
    const mac = createHmac('sha256', 'k').update('hawk.1.header\n1\nn\nGET\n/p?q=1\nh.test\n443\n\n\n').digest('base64'); expect(hdr(h, 'Authorization')).toContain(mac);
    expect(wsseHeader('u', 'p', 'nonce', '2026-01-01T00:00:00Z')).toContain(`PasswordDigest="${createHash('sha1').update('nonce').update('2026-01-01T00:00:00Z').update('p').digest('base64')}"`);
    const e = w(); signEdgeGrid(e, { clientToken: 'ct', clientSecret: 'cs', accessToken: 'at', timestamp: '20260101T00:00:00+0000', nonce: 'n' }); expect(hdr(e, 'Authorization')).toMatch(/^EG1-HMAC-SHA256 client_token=ct;access_token=at;timestamp=20260101T00:00:00\+0000;nonce=n;signature=/);
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }); const a = asapToken({ issuer: 'i', audience: 'a', keyId: 'k/1', privateKey: rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string }); expect(JSON.parse(Buffer.from(a.split('.')[0], 'base64url').toString()).kid).toBe('k/1');
  });
  it('netrc', () => { expect(netrcLookup('machine a.test login u password p\nmachine b.test login x password y', 'b.test')).toEqual({ login: 'x', password: 'y' }); expect(netrcLookup('machine a login u', 'z')).toBeUndefined(); });
});

describe('OAuth2 helpers (FR-044, 045)', () => {
  it('PKCE, authorize url, state check, fragment (implicit)', () => {
    const p = pkce(); expect(p.challenge).toBe(createHash('sha256').update(p.verifier).digest('base64url'));
    const u = new URL(authorizeUrl({ authUrl: 'https://a.test/auth', clientId: 'c', redirectUri: 'http://127.0.0.1:1/cb', state: 'S', challenge: p.challenge })); expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(parseRedirect('/cb?code=X&state=S', 'S').code).toBe('X'); expect(parseRedirect('/cb?code=X&state=BAD', 'S').error).toBe('state mismatch'); expect(parseRedirect('/cb#access_token=T&state=S', 'S').token).toBe('T');
  });
  it('token parsing, expiry', () => { const t = tokenFromResponse('{"access_token":"a","expires_in":10,"refresh_token":"r"}', 1000); expect(tokenValid(t, 1000)).toBe(true); expect(tokenValid(t, 20000)).toBe(false); expect(() => tokenFromResponse('{"error":"bad"}')).toThrow('bad'); });
  it('token request puts client auth in header or body', () => {
    expect(tokenRequest({ tokenUrl: 'u', grant: 'client_credentials', clientId: 'a', clientSecret: 'b' }).headers.some(([k]) => k === 'Authorization')).toBe(true);
    expect(tokenRequest({ tokenUrl: 'u', grant: 'client_credentials', clientId: 'a', clientSecret: 'b', clientAuth: 'body' }).body!.toString()).toContain('client_secret=b');
  });
  it('full flows against a fake server: client credentials, password, refresh, digest 401', async () => {
    let calls = 0;
    const srv = http.createServer((q, r) => { const ch: Buffer[] = []; q.on('data', (c) => ch.push(c)); q.on('end', () => {
      const body = new URLSearchParams(Buffer.concat(ch).toString());
      if (q.url === '/token') { calls++; const g = body.get('grant_type'); if (g === 'password' && body.get('password') !== 'pw') { r.writeHead(400); return r.end('{"error":"invalid_grant"}'); } r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ access_token: `tok-${g}`, expires_in: 3600, refresh_token: 'rt' })); }
      if (q.url === '/dig') { const a = q.headers.authorization; if (!a) { r.writeHead(401, { 'www-authenticate': 'Digest realm="r", nonce="abc", qop="auth"' }); return r.end(); } const c = parseDigest('Digest realm="r", nonce="abc", qop="auth"')!; const m = /cnonce="([^"]+)"/.exec(a)!; r.writeHead(a === digestHeader(c, 'GET', '/dig', 'u', 'p', m[1]) ? 200 : 403); return r.end('digest-ok'); }
      r.end();
    }); });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok)); const u = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    try {
      const cc = tokenFromResponse((await send(tokenRequest({ tokenUrl: `${u}/token`, grant: 'client_credentials', clientId: 'a', clientSecret: 'b' }))).body.toString()); expect(cc.accessToken).toBe('tok-client_credentials');
      expect(tokenFromResponse((await send(tokenRequest({ tokenUrl: `${u}/token`, grant: 'password', clientId: 'a', username: 'u', password: 'pw' }))).body.toString()).accessToken).toBe('tok-password');
      expect(tokenFromResponse((await send(tokenRequest({ tokenUrl: `${u}/token`, grant: 'refresh_token', clientId: 'a', refreshToken: 'rt' }))).body.toString()).accessToken).toBe('tok-refresh_token');
      const first = await send(w({ url: `${u}/dig` })); expect(first.status).toBe(401); const ch = parseDigest(first.headers.find(([k]) => k.toLowerCase() === 'www-authenticate')![1])!;
      const second = await send(w({ url: `${u}/dig`, headers: [['Authorization', digestHeader(ch, 'GET', '/dig', 'u', 'p', 'cn')]] })); expect(second.status).toBe(200); expect(calls).toBe(3);
    } finally { srv.close(); }
  });
});
