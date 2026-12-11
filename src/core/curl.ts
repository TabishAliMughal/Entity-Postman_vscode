import type { WireRequest } from './types';
export type Shell = 'bash' | 'cmd' | 'powershell' | 'powershell5';

const q = {
  bash: (s: string) => `'${s.replace(/'/g, `'\\''`)}'`,
  cmd: (s: string) => `"${s.replace(/"/g, '""').replace(/%/g, '%%')}"`,
  powershell: (s: string) => `'${s.replace(/'/g, "''")}'`,
  powershell5: (s: string) => `'${s.replace(/'/g, "''")}'`,
};
const cont: Record<Shell, string> = { bash: ' \\\n  ', cmd: ' ^\n  ', powershell: ' `\n  ', powershell5: ' `\n  ' };

export interface CurlOptions { shell?: Shell; redact?: (name: string, value: string) => string; bodyFile?: string; note?: string[] }

export function toCurl(r: WireRequest, o: CurlOptions = {}): string {
  const sh = o.shell ?? 'bash'; const Q = q[sh];
  const bin = sh === 'powershell5' || sh === 'cmd' ? 'curl.exe' : 'curl';
  const p: string[] = [bin];
  if (/[\[\]{}]/.test(r.url)) p.push('--globoff');
  if (r.method !== 'GET' || r.body) p.push(r.method === 'HEAD' ? '-I' : `-X ${r.method}`);
  if (r.followRedirects) p.push(`-L --max-redirs ${r.maxRedirects}`);
  if (!r.verifyTls) p.push('-k');
  p.push(`--max-time ${Math.ceil(r.timeoutMs / 1000)}`);
  p.push('--compressed');
  for (const [n, v0] of r.headers) {
    const v = o.redact ? o.redact(n, v0) : v0;
    p.push(v === '' ? `-H ${Q(`${n};`)}` : `-H ${Q(`${n}: ${v}`)}`);
  }
  if (r.body && r.body.length) {
    const text = r.body.toString('utf8');
    const risky = sh !== 'bash' && (/["'\r\n]/.test(text) || /[^\x00-\x7f]/.test(text));
    if (o.bodyFile || risky) p.push(`--data-binary ${sh === 'bash' ? Q('@' + (o.bodyFile ?? 'body.bin')) : `"@${o.bodyFile ?? 'body.bin'}"`}`);
    else p.push(`--data-raw ${Q(text)}`);
  }
  p.push(Q(r.url));
  return p.join(cont[sh]);
}

export function maskHeader(name: string, value: string): string {
  return /^(authorization|proxy-authorization|cookie|x-api-key|client-secret|x-auth-token)$/i.test(name) || /secret|token|password/i.test(name) ? `<secret:${name}>` : value;
}
