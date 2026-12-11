import type { WireRequest } from './types';
export type Target = 'fetch' | 'node' | 'python' | 'php' | 'csharp' | 'go' | 'java' | 'ruby' | 'swift' | 'kotlin';
export const TARGETS: Target[] = ['fetch', 'node', 'python', 'php', 'csharp', 'go', 'java', 'ruby', 'swift', 'kotlin'];
const js = (s: string) => JSON.stringify(s);
const body = (r: WireRequest) => r.body?.toString('utf8');

export function generate(t: Target, r: WireRequest, redact?: (n: string, v: string) => string): string {
  const hs = r.headers.map(([n, v]) => [n, redact ? redact(n, v) : v] as [string, string]); const b = body(r);
  const hobj = (ind: string, sep = ': ') => hs.map(([n, v]) => `${ind}${js(n)}${sep}${js(v)}`).join(',\n');
  switch (t) {
    case 'fetch': return `const res = await fetch(${js(r.url)}, {\n  method: ${js(r.method)},\n  headers: {\n${hobj('    ')}\n  }${b !== undefined ? `,\n  body: ${js(b)}` : ''}\n});\nconsole.log(res.status, await res.text());`;
    case 'node': return `const https = require(${js(r.url.startsWith('https') ? 'https' : 'http')});\nconst req = https.request(${js(r.url)}, {\n  method: ${js(r.method)},\n  headers: {\n${hobj('    ')}\n  }\n}, (res) => {\n  const chunks = [];\n  res.on('data', (c) => chunks.push(c));\n  res.on('end', () => console.log(res.statusCode, Buffer.concat(chunks).toString()));\n});\n${b !== undefined ? `req.write(${js(b)});\n` : ''}req.end();`;
    case 'python': return `import requests\n\nres = requests.request(${JSON.stringify(r.method)}, ${JSON.stringify(r.url)},\n    headers={\n${hobj('        ')}\n    }${b !== undefined ? `,\n    data=${JSON.stringify(b)}.encode('utf-8')` : ''}${r.verifyTls ? '' : ',\n    verify=False'}${r.followRedirects ? '' : ',\n    allow_redirects=False'})\nprint(res.status_code, res.text)`;
    case 'php': return `<?php\n$ch = curl_init(${js(r.url)});\ncurl_setopt_array($ch, [\n  CURLOPT_CUSTOMREQUEST => ${js(r.method)},\n  CURLOPT_RETURNTRANSFER => true,\n  CURLOPT_HTTPHEADER => [\n${hs.map(([n, v]) => `    ${js(`${n}: ${v}`)}`).join(',\n')}\n  ]${b !== undefined ? `,\n  CURLOPT_POSTFIELDS => ${js(b)}` : ''}\n]);\n$out = curl_exec($ch);\necho curl_getinfo($ch, CURLINFO_HTTP_CODE), " ", $out;`;
    case 'csharp': return `using var client = new HttpClient();\nvar req = new HttpRequestMessage(new HttpMethod(${js(r.method)}), ${js(r.url)});\n${hs.map(([n, v]) => `req.Headers.TryAddWithoutValidation(${js(n)}, ${js(v)});`).join('\n')}\n${b !== undefined ? `req.Content = new StringContent(${js(b)});\n` : ''}var res = await client.SendAsync(req);\nConsole.WriteLine($"{(int)res.StatusCode} {await res.Content.ReadAsStringAsync()}");`;
    case 'go': return `package main\n\nimport (\n\t"fmt"\n\t"io"\n\t"net/http"\n\t"strings"\n)\n\nfunc main() {\n\treq, _ := http.NewRequest(${js(r.method)}, ${js(r.url)}, strings.NewReader(${js(b ?? '')}))\n${hs.map(([n, v]) => `\treq.Header.Add(${js(n)}, ${js(v)})`).join('\n')}\n\tres, err := http.DefaultClient.Do(req)\n\tif err != nil {\n\t\tpanic(err)\n\t}\n\tdefer res.Body.Close()\n\tdata, _ := io.ReadAll(res.Body)\n\tfmt.Println(res.StatusCode, string(data))\n}`;
    case 'java': return `HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(${js(r.url)}))\n    .method(${js(r.method)}, ${b !== undefined ? `HttpRequest.BodyPublishers.ofString(${js(b)})` : 'HttpRequest.BodyPublishers.noBody()'});\n${hs.map(([n, v]) => `b.header(${js(n)}, ${js(v)});`).join('\n')}\nHttpResponse<String> res = HttpClient.newHttpClient().send(b.build(), HttpResponse.BodyHandlers.ofString());\nSystem.out.println(res.statusCode() + " " + res.body());`;
    case 'ruby': return `require 'net/http'\nuri = URI(${js(r.url)})\nreq = Net::HTTPGenericRequest.new(${js(r.method)}, ${b !== undefined}, true, uri)\n${hs.map(([n, v]) => `req[${js(n)}] = ${js(v)}`).join('\n')}\n${b !== undefined ? `req.body = ${js(b)}\n` : ''}res = Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == 'https') { |h| h.request(req) }\nputs "#{res.code} #{res.body}"`;
    case 'swift': return `var req = URLRequest(url: URL(string: ${js(r.url)})!)\nreq.httpMethod = ${js(r.method)}\n${hs.map(([n, v]) => `req.setValue(${js(v)}, forHTTPHeaderField: ${js(n)})`).join('\n')}\n${b !== undefined ? `req.httpBody = ${js(b)}.data(using: .utf8)\n` : ''}let (data, res) = try await URLSession.shared.data(for: req)\nprint((res as! HTTPURLResponse).statusCode, String(data: data, encoding: .utf8)!)`;
    case 'kotlin': return `val client = OkHttpClient()\nval req = Request.Builder().url(${js(r.url)})\n${hs.map(([n, v]) => `    .addHeader(${js(n)}, ${js(v)})`).join('\n')}\n    .method(${js(r.method)}, ${b !== undefined ? `${js(b)}.toRequestBody()` : 'null'})\n    .build()\nclient.newCall(req).execute().use { println("\${it.code} \${it.body?.string()}") }`;
  }
}

export function shellScript(reqs: { name: string; wire: WireRequest }[], shell: 'bash' | 'powershell', toCurl: (w: WireRequest) => string): string {
  const head = shell === 'bash' ? '#!/usr/bin/env bash\nset -u\n' : '$ErrorActionPreference = "Continue"\n';
  return head + reqs.map((r) => `\n# ${r.name.replace(/[\r\n]/g, ' ')}\n${toCurl(r.wire)}`).join('\n') + '\n';
}
