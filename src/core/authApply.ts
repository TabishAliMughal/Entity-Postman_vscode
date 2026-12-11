import type { WireRequest, WireResponse, Auth } from './types';
import * as A from './auth';
import * as http from 'node:http';
import * as https from 'node:https';

export type Sender = (r: WireRequest) => Promise<WireResponse>;
export interface AuthEnv { secretValue(v: unknown): string; tokenCache: { get(k: string): A.Token | undefined; set(k: string, t: A.Token): void }; netrc?: string; openBrowser?(url: string): Promise<string>; prompt?(msg: string): Promise<string | undefined>; now?: () => number }

const s = (e: AuthEnv, v: unknown) => e.secretValue(v);

async function oauth2Token(a: Auth, base: WireRequest, send: Sender, env: AuthEnv): Promise<string> {
  const key = `${a.tokenUrl}|${a.clientId}|${a.grant}|${a.scope ?? ''}|${a.username ?? ''}`; const cached = env.tokenCache.get(key); const now = env.now?.() ?? Date.now();
  const valid: boolean = A.tokenValid(cached, now);
  if (valid) return cached!.accessToken;
  const common = { tokenUrl: String(a.tokenUrl), clientId: s(env, a.clientId), clientSecret: a.clientSecret ? s(env, a.clientSecret) : undefined, clientAuth: (a.clientAuth as 'header' | 'body') ?? 'header', scope: a.scope as string | undefined };
  const post = async (o: Parameters<typeof A.tokenRequest>[0]) => { const r = { ...A.tokenRequest(o), verifyTls: base.verifyTls, tls: base.tls, proxy: base.proxy }; const res = await send(r); if (res.error) throw new Error(`token request failed: ${res.error}`); if (res.status >= 400) throw new Error(`token endpoint returned ${res.status}: ${res.body.toString().slice(0, 200)}`); return A.tokenFromResponse(res.body.toString(), now); };
  let tok: A.Token | undefined;
  if (cached?.refreshToken) { try { tok = await post({ ...common, grant: 'refresh_token', refreshToken: cached.refreshToken }); if (!tok.refreshToken) tok.refreshToken = cached.refreshToken; } catch { tok = undefined; } }
  if (!tok) {
    const g = String(a.grant ?? 'client_credentials');
    if (g === 'client_credentials') tok = await post({ ...common, grant: 'client_credentials' });
    else if (g === 'password') tok = await post({ ...common, grant: 'password', username: s(env, a.username), password: s(env, a.password) });
    else if (g === 'authorization_code') {
      if (!env.openBrowser) throw new Error('authorization code flow needs the interactive host');
      const state = A.pkce().verifier.slice(0, 16); const p = A.pkce(); const redirectUri = String(a.redirectUri);
      const back = await env.openBrowser(A.authorizeUrl({ authUrl: String(a.authUrl), clientId: s(env, a.clientId), redirectUri, scope: a.scope as string, state, challenge: p.challenge }) + `&__state=${state}`);
      const r = A.parseRedirect(back, state); if (r.error || !r.code) throw new Error(`authorization failed: ${r.error ?? 'no code'}`);
      tok = await post({ ...common, grant: 'authorization_code', code: r.code, redirectUri, verifier: p.verifier });
    } else if (g === 'implicit') {
      if (!env.openBrowser) throw new Error('implicit flow needs the interactive host'); const state = A.pkce().verifier.slice(0, 16);
      const r = A.parseRedirect(await env.openBrowser(A.authorizeUrl({ authUrl: String(a.authUrl), clientId: s(env, a.clientId), redirectUri: String(a.redirectUri), scope: a.scope as string, state, responseType: 'token' })), state); if (!r.token) throw new Error(`implicit flow failed: ${r.error ?? 'no token'}`); tok = { accessToken: r.token };
    } else if (g === 'device_code') {
      const dr = await send({ ...A.tokenRequest({ tokenUrl: String(a.deviceUrl), grant: 'client_credentials', clientId: s(env, a.clientId) }), body: Buffer.from(new URLSearchParams({ client_id: s(env, a.clientId), ...(a.scope ? { scope: String(a.scope) } : {}) }).toString()) });
      const d = JSON.parse(dr.body.toString()); if (!d.device_code) throw new Error(d.error_description ?? 'device authorization failed'); await env.prompt?.(`Open ${d.verification_uri} and enter the code ${d.user_code}`);
      const deadline = now + (d.expires_in ?? 300) * 1000; let interval = (d.interval ?? 5) * 1000;
      for (;;) { await new Promise((r) => setTimeout(r, interval)); const res = await send({ ...A.tokenRequest({ ...common, grant: 'device_code', deviceCode: d.device_code }) }); const j = JSON.parse(res.body.toString() || '{}');
        if (j.access_token) { tok = A.tokenFromResponse(res.body.toString(), Date.now()); break; } if (j.error === 'slow_down') interval += 5000; else if (j.error !== 'authorization_pending') throw new Error(j.error_description ?? j.error ?? 'device flow failed'); if (Date.now() > deadline) throw new Error('device code expired'); }
    } else throw new Error(`unknown OAuth2 grant ${g}`);
  }
  env.tokenCache.set(key, tok!); return tok!.accessToken;
}

const setH = (r: WireRequest, n: string, v: string) => { r.headers = r.headers.filter(([k]) => k.toLowerCase() !== n.toLowerCase()); r.headers.push([n, v]); };

// Applies the auth types that the sync pipeline does not know (FR-044..046); mutates and returns the wire request.
export async function applyAuth(wire: WireRequest, a: Auth | undefined, send: Sender, env: AuthEnv): Promise<WireRequest> {
  if (!a) return wire;
  switch (a.type) {
    case 'oauth2': setH(wire, 'Authorization', `${a.tokenPrefix ?? 'Bearer'} ${await oauth2Token(a, wire, send, env)}`); break;
    case 'jwt': { const now = Math.floor((env.now?.() ?? Date.now()) / 1000); setH(wire, 'Authorization', `Bearer ${A.signJwt({ iat: now, exp: now + Number(a.ttl ?? 3600), ...(JSON.parse(String(a.payload ?? '{}'))) }, s(env, a.secret), String(a.alg ?? 'HS256'))}`); break; }
    case 'awsSigV4': A.signSigV4(wire, { accessKey: s(env, a.accessKey), secretKey: s(env, a.secretKey), region: String(a.region), service: String(a.service), sessionToken: a.sessionToken ? s(env, a.sessionToken) : undefined }); break;
    case 'oauth1': A.signOAuth1(wire, { consumerKey: s(env, a.consumerKey), consumerSecret: s(env, a.consumerSecret), token: a.token ? s(env, a.token) : undefined, tokenSecret: a.tokenSecret ? s(env, a.tokenSecret) : undefined, method: a.method as never }); break;
    case 'hawk': A.signHawk(wire, { id: s(env, a.id), key: s(env, a.key), algorithm: a.algorithm as never, ext: a.ext as string, payload: !!a.payload }); break;
    case 'wsse': setH(wire, 'X-WSSE', A.wsseHeader(s(env, a.username), s(env, a.password))); setH(wire, 'Authorization', 'WSSE profile="UsernameToken"'); break;
    case 'edgegrid': A.signEdgeGrid(wire, { clientToken: s(env, a.clientToken), clientSecret: s(env, a.clientSecret), accessToken: s(env, a.accessToken) }); break;
    case 'asap': setH(wire, 'Authorization', `Bearer ${A.asapToken({ issuer: String(a.issuer), audience: String(a.audience), keyId: String(a.keyId), privateKey: s(env, a.privateKey) })}`); break;
    case 'netrc': { const c = env.netrc ? A.netrcLookup(env.netrc, new URL(wire.url).hostname) : undefined; if (!c) throw new Error('no matching machine entry in .netrc'); setH(wire, 'Authorization', `Basic ${Buffer.from(`${c.login}:${c.password}`).toString('base64')}`); break; }
  }
  return wire;
}

// Digest and NTLM need a challenge round trip; this wraps the sender for those two (FR-045, 046).
export async function sendWithChallenge(wire: WireRequest, a: Auth | undefined, send: Sender, env: AuthEnv): Promise<WireResponse> {
  if (a?.type === 'digest') {
    const first = await send(wire); const ch = first.headers.find(([k]) => k.toLowerCase() === 'www-authenticate'); const dc = ch && A.parseDigest(ch[1]);
    if (first.status !== 401 || !dc) return first; const u = new URL(wire.url);
    return send({ ...wire, headers: [...wire.headers.filter(([k]) => k.toLowerCase() !== 'authorization'), ['Authorization', A.digestHeader(dc, wire.method, u.pathname + u.search, s(env, a.username), s(env, a.password))]] });
  }
  if (a?.type === 'ntlm') {
    const user = s(env, a.username); const pass = s(env, a.password); const domain = String(a.domain ?? ''); const ws = String(a.workstation ?? '');
    const agent = wire.url.startsWith('https') ? new https.Agent({ keepAlive: true, maxSockets: 1 }) : new http.Agent({ keepAlive: true, maxSockets: 1 }); // NTLM authenticates the connection
    const first = await send({ ...wire, agent, headers: [...wire.headers, ['Authorization', `NTLM ${A.ntlmType1(domain, ws).toString('base64')}`]], body: undefined });
    const m = /NTLM\s+([A-Za-z0-9+/=]+)/i.exec(first.headers.filter(([k]) => k.toLowerCase() === 'www-authenticate').map(([, v]) => v).join(', ')); if (first.status !== 401 || !m) return first;
    return send({ ...wire, agent, headers: [...wire.headers, ['Authorization', `NTLM ${A.ntlmType3(A.ntlmParseType2(Buffer.from(m[1], 'base64')), user, pass, domain, ws).toString('base64')}`]] });
  }
  return send(wire);
}
