import type { WireRequest } from './types';
export type Shell = 'bash' | 'cmd' | 'powershell' | 'powershell5';

// PowerShell also ends a single-quoted string at the typographic quotes.
const ps = (s: string) => `'${s.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;
const q = {
  bash: (s: string) => `'${s.replace(/'/g, `'\\''`)}'`,
  // curl.exe argv rules: backslashes before a quote are doubled. Percent is written outside the quotes so a paste at the prompt does not expand it.
  cmd: (s: string) => `"${s.replace(/(\\*)"/g, '$1$1""').replace(/(\\+)$/, '$1$1').replace(/%/g, '"^%"')}"`,
  powershell: ps,
  // 5.1 passes embedded quotes through unescaped, and only doubles nothing itself when it wraps an argument in quotes.
  powershell5: (s: string) => ps(s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, /\s/.test(s) ? '$1$1' : '$1')),
};
const cont: Record<Shell, string> = { bash: ' \\\n  ', cmd: ' ^\n  ', powershell: ' `\n  ', powershell5: ' `\n  ' };

export interface CurlOptions { shell?: Shell; redact?: (name: string, value: string) => string; bodyFile?: string; note?: string[]; windows?: boolean }

export function toCurl(r: WireRequest, o: CurlOptions = {}): string {
  const sh = o.shell ?? 'bash'; const Q = q[sh];
  // Git Bash on Windows also hands non-ASCII to curl.exe through the ANSI code page and drops CR from scripts.
  const windows = o.windows ?? (sh !== 'bash' || process.platform === 'win32');
  const bin = sh === 'powershell5' || sh === 'cmd' ? 'curl.exe' : 'curl';
  const p: string[] = [bin];
  if (/[\[\]{}]/.test(r.url)) p.push('--globoff');
  if (r.method !== 'GET' || r.body) p.push(r.method === 'HEAD' ? '-I' : `-X ${r.method}`);
  if (r.followRedirects) p.push(`-L --max-redirs ${r.maxRedirects}`);
  if (!r.verifyTls) p.push('-k');
  p.push(`--max-time ${Math.ceil(r.timeoutMs / 1000)}`);
  p.push('--compressed');
  if (r.headers.some(([n, v]) => /^accept$/i.test(n) && v.includes('text/event-stream'))) p.push('-N');
  for (const [n, v0] of r.headers) {
    const v = o.redact ? o.redact(n, v0) : v0;
    if (windows && /[^\x00-\x7f]/.test(v)) o.note?.push(`header ${n} has non-ASCII text that this shell cannot pass reliably`);
    p.push(v === '' ? `-H ${Q(`${n};`)}` : `-H ${Q(`${n}: ${v}`)}`);
  }
  if (r.body && r.body.length) {
    const text = r.body.toString('utf8');
    const risky = (sh !== 'bash' && (/["'\r\n]/.test(text) || text.length > 7000)) || (windows && /\r|[^\x00-\x7f]/.test(text));
    if (risky) o.note?.push(`save the body as ${o.bodyFile ?? 'body.bin'} in the current folder first`);
    if (o.bodyFile || risky) p.push(`--data-binary ${sh === 'bash' ? Q('@' + (o.bodyFile ?? 'body.bin')) : `"@${o.bodyFile ?? 'body.bin'}"`}`);
    else p.push(`--data-raw ${Q(text)}`);
  }
  p.push(Q(r.url));
  const out = p.join(cont[sh]);
  if (sh === 'cmd' && out.length > 8000) o.note?.push('longer than the 8191 character limit of cmd.exe; use PowerShell or bash');
  return out;
}

export function maskHeader(name: string, value: string): string {
  return /^(authorization|proxy-authorization|cookie|x-api-key|client-secret|x-auth-token)$/i.test(name) || /secret|token|password/i.test(name) ? `<secret:${name}>` : value;
}
