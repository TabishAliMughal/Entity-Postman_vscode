(function () {
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  let st = vscode.getState() || {};
  let req = null, layout = { response: 'right', size: 50 }, lastResp = null;
  const el = (tag, props, ...kids) => { const e = document.createElement(tag); Object.assign(e, props || {}); kids.forEach((k) => e.append(k)); return e; };

  function applyLayout() {
    const wide = window.innerWidth >= 700;
    let pos = layout.response;
    if (!wide) pos = pos === 'left' ? 'top' : pos === 'right' ? 'bottom' : pos;
    const c = $('cards'); c.dataset.pos = pos;
    c.style.setProperty('--a', (100 - layout.size) + 'fr'); c.style.setProperty('--b', layout.size + 'fr');
    $('layoutSel').value = layout.response;
  }
  function setLayout(response, size, announce) {
    layout = { response: response || layout.response, size: Math.min(80, Math.max(20, size == null ? layout.size : size)) };
    applyLayout(); vscode.postMessage({ type: 'layout', layout });
    if (announce) $('live').textContent = 'Response card moved to the ' + layout.response;
    // keep DOM order equal to visual order for tab order
    const c = $('cards'), first = (layout.response === 'left' || layout.response === 'top') ? $('resCard') : $('reqCard');
    c.insertBefore(first, c.firstChild);
  }

  // drag the response header (or request header) to an edge
  const zones = {};
  ['left', 'right', 'top', 'bottom'].forEach((p) => { const z = el('div', { className: 'drop' }); z.dataset.p = p; $('cards').append(z); zones[p] = z; });
  function placeZones() {
    const r = $('cards').getBoundingClientRect(), w = r.width, h = r.height;
    const set = (z, s) => Object.assign(z.style, s);
    set(zones.left, { left: 0, top: 0, width: w * .25 + 'px', height: h + 'px' }); set(zones.right, { right: 0, top: 0, width: w * .25 + 'px', height: h + 'px' });
    set(zones.top, { left: 0, top: 0, width: w + 'px', height: h * .25 + 'px' }); set(zones.bottom, { left: 0, bottom: 0, width: w + 'px', height: h * .25 + 'px' });
  }
  function edge(ev) {
    const r = $('cards').getBoundingClientRect(), x = (ev.clientX - r.left) / r.width, y = (ev.clientY - r.top) / r.height;
    const d = { left: x, right: 1 - x, top: y, bottom: 1 - y }; const k = Object.keys(d).sort((a, b) => d[a] - d[b])[0]; return d[k] < .25 ? k : null;
  }
  [['resHead', false], ['reqHead', true]].forEach(([id, isReq]) => {
    const h = $(id); h.draggable = true;
    h.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', id); placeZones(); });
    h.addEventListener('dragend', () => Object.values(zones).forEach((z) => (z.style.display = 'none')));
  });
  $('cards').addEventListener('dragover', (e) => { e.preventDefault(); const k = edge(e); Object.entries(zones).forEach(([p, z]) => (z.style.display = p === k ? 'block' : 'none')); });
  $('cards').addEventListener('drop', (e) => {
    e.preventDefault(); const k = edge(e); Object.values(zones).forEach((z) => (z.style.display = 'none')); if (!k) return;
    const fromReq = e.dataTransfer.getData('text/plain') === 'reqHead';
    // moving the request card to an edge puts the response on the opposite side
    const opp = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
    setLayout(fromReq ? opp[k] : k, null, true);
  });
  $('layoutSel').addEventListener('change', (e) => setLayout(e.target.value, null, true));
  $('resetLayout').addEventListener('click', () => setLayout('right', 50, true));
  const sp = $('splitter');
  sp.addEventListener('keydown', (e) => {
    const horiz = layout.response === 'left' || layout.response === 'right'; const total = horiz ? $('cards').clientWidth : $('cards').clientHeight;
    const keys = horiz ? { ArrowLeft: layout.response === 'right' ? 1 : -1, ArrowRight: layout.response === 'right' ? -1 : 1 } : { ArrowUp: layout.response === 'bottom' ? 1 : -1, ArrowDown: layout.response === 'bottom' ? -1 : 1 };
    if (e.key === 'Enter') return setLayout(null, 50);
    if (keys[e.key] !== undefined) { e.preventDefault(); setLayout(null, layout.size + (keys[e.key] * 16 * 100) / total); }
  });
  sp.addEventListener('dblclick', () => setLayout(null, 50));
  sp.addEventListener('mousedown', (e) => {
    e.preventDefault(); const move = (m) => {
      const r = $('cards').getBoundingClientRect(), pos = layout.response; let f;
      if (pos === 'right') f = 1 - (m.clientX - r.left) / r.width; else if (pos === 'left') f = (m.clientX - r.left) / r.width;
      else if (pos === 'bottom') f = 1 - (m.clientY - r.top) / r.height; else f = (m.clientY - r.top) / r.height;
      setLayout(null, f * 100);
    };
    const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  });
  addEventListener('resize', applyLayout);

  // request editing
  const tabs = ['Params', 'Headers', 'Body', 'Auth', 'Assertions', 'Scripts', 'Settings', 'Docs'];
  function lines(list) { return (list || []).map((h) => (h.enabled === false ? '# ' : '') + h.name + ': ' + h.value).join('\n'); }
  function parseLines(t) { return t.split('\n').filter((l) => l.trim()).map((l) => { const off = l.startsWith('# '); const s = off ? l.slice(2) : l; const i = s.indexOf(':'); return { name: (i < 0 ? s : s.slice(0, i)).trim(), value: i < 0 ? '' : s.slice(i + 1).trim(), enabled: !off }; }); }
  let tab = st.tab || 'Headers';
  function renderTabs() {
    const bar = $('tabs'); bar.textContent = ''; bar.setAttribute('role', 'tablist');
    tabs.forEach((t) => { const b = el('button', { textContent: t }); b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(t === tab)); b.onclick = () => { tab = t; vscode.setState({ ...st, tab }); renderTabs(); renderPane(); }; bar.append(b); });
  }
  function renderPane() {
    const p = $('pane'); p.textContent = '';
    const area = (val, on, ph) => { const t = el('textarea', { value: val, placeholder: ph || '' }); t.addEventListener('input', () => { on(t.value); changed(); }); return t; };
    if (tab === 'Params') p.append(el('div', { textContent: 'One per line: name: value. Disabled rows start with "# ".' }), area(lines(req.params), (v) => (req.params = parseLines(v))));
    else if (tab === 'Headers') {
      p.append(el('div', { textContent: 'One per line: name: value. Disabled rows start with "# ". An empty value is sent as a truly empty header.' }), area(lines(req.headers), (v) => (req.headers = parseLines(v))));
      (lastGenerated || []).forEach((g) => p.append(el('div', { className: 'locked', textContent: 'generated (locked): ' + g.name + ': ' + g.value })));
    } else if (tab === 'Body') {
      const b = (req.body = req.body || { mode: 'none' });
      const m = el('select'); ['none', 'json', 'text', 'xml', 'html', 'javascript', 'form', 'graphql'].forEach((x) => { const o = el('option', { value: x, textContent: x }); if (x === b.mode) o.selected = true; m.append(o); });
      m.onchange = () => { b.mode = m.value; changed(); renderPane(); };
      p.append(m);
      if (b.mode === 'form') p.append(area(lines(b.form), (v) => (b.form = parseLines(v))));
      else if (b.mode === 'graphql') { p.append(area(b.query || '', (v) => (b.query = v), 'query')); p.append(area(b.variables || '', (v) => (b.variables = v), 'variables (JSON)')); }
      else if (b.mode !== 'none') {
        const bad = el('div', { className: 'warn' }); const t = area(b.text || '', (v) => { b.text = v; if (b.mode === 'json') { try { JSON.parse(v); bad.textContent = ''; } catch (e) { bad.textContent = 'Invalid JSON: ' + e.message + ' (still sendable)'; } } });
        p.append(t, bad);
        if (b.mode === 'json') p.append(el('button', { textContent: 'Format JSON', onclick: () => { try { b.text = JSON.stringify(JSON.parse(b.text), null, 2); renderPane(); changed(); } catch (e) { bad.textContent = 'Invalid JSON: ' + e.message; } } }));
      }
    } else if (tab === 'Auth') {
      const a = (req.auth = req.auth || { type: 'inherit' });
      const m = el('select'); ['inherit', 'none', 'bearer', 'basic', 'apiKey', 'headerPair', 'oauth2', 'jwt', 'digest', 'awsSigV4', 'oauth1', 'hawk', 'wsse', 'ntlm', 'edgegrid', 'asap', 'netrc', 'kerberos'].forEach((x) => { const o = el('option', { value: x, textContent: x }); if (x === a.type) o.selected = true; m.append(o); });
      m.onchange = () => { req.auth = { type: m.value }; changed(); renderPane(); };
      p.append(m, el('div', { className: 'warn', textContent: 'Use {{variables}} (mark them secret in the environment); literal secrets are saved in the file.' }));
      const fields = { bearer: ['token'], basic: ['username', 'password'], apiKey: ['name', 'value', 'in'], headerPair: ['idHeader', 'secretHeader', 'id', 'secret'], oauth2: ['grant', 'tokenUrl', 'authUrl', 'redirectUri', 'clientId', 'clientSecret', 'scope', 'username', 'password', 'clientAuth'], jwt: ['alg', 'secret', 'payload'], digest: ['username', 'password'], awsSigV4: ['accessKey', 'secretKey', 'region', 'service', 'sessionToken'], oauth1: ['consumerKey', 'consumerSecret', 'token', 'tokenSecret', 'method'], hawk: ['id', 'key', 'algorithm'], wsse: ['username', 'password'], ntlm: ['username', 'password', 'domain', 'workstation'], edgegrid: ['clientToken', 'clientSecret', 'accessToken'], asap: ['issuer', 'audience', 'keyId', 'privateKey'] }[a.type] || [];
      const at = (req.authTest = req.authTest || { mode: 'correct' });
      const sel = (label, key, opts) => { const x = el('select'); x.setAttribute('aria-label', label); opts.forEach((o) => { const op = el('option', { value: o, textContent: o }); if ((at[key] || opts[0]) === o) op.selected = true; x.append(op); }); x.onchange = () => { at[key] = x.value; changed(); }; return el('div', { className: 'row' }, el('span', { textContent: label }), x); };
      p.append(sel('Auth test mode', 'mode', ['correct', 'wrong', 'none', 'query', 'alternate']));
      if (a.type === 'headerPair') p.append(sel('Id field', 'idMode', ['valid', 'wrong', 'missing', 'empty']), sel('Secret field', 'secretMode', ['valid', 'wrong', 'missing', 'empty']));
      if (at.mode === 'alternate') { const i = el('input', { value: at.identity || '', placeholder: 'identity name from the environment' }); i.setAttribute('aria-label', 'Identity'); i.oninput = () => { at.identity = i.value; changed(); }; p.append(el('div', { className: 'row' }, i)); }
      fields.forEach((f) => { const i = el('input', { value: a[f] || '', placeholder: f }); i.setAttribute('aria-label', f); i.addEventListener('input', () => { a[f] = i.value; changed(); }); p.append(el('div', { className: 'row' }, i)); });
    } else if (tab === 'Scripts') {
      const sc = (req.scripts = req.scripts || { enabled: false, preRequest: '', postResponse: '' });
      const cb = el('input', { type: 'checkbox', checked: !!sc.enabled }); cb.setAttribute('aria-label', 'Enable scripts'); cb.onchange = () => { sc.enabled = cb.checked; changed(); };
      p.append(el('label', {}, cb, document.createTextNode(' Enable scripts (sandboxed, trusted workspaces only; imported scripts start disabled)')), el('div', { textContent: 'Pre-request' }), area(sc.preRequest || '', (v) => (sc.preRequest = v)), el('div', { textContent: 'Post-response (pm.test, pm.expect, pm.environment.set ...)' }), area(sc.postResponse || '', (v) => (sc.postResponse = v)));
    } else if (tab === 'Settings') {
      const st = (req.settings = req.settings || {});
      const num = (label, key, def) => { const i = el('input', { type: 'number', value: st[key] ?? def }); i.setAttribute('aria-label', label); i.oninput = () => { st[key] = Number(i.value); changed(); }; return el('div', { className: 'row' }, el('span', { textContent: label }), i); };
      const chk = (label, key, def) => { const i = el('input', { type: 'checkbox', checked: st[key] === undefined ? def : !!st[key] }); i.setAttribute('aria-label', label); i.onchange = () => { st[key] = i.checked; changed(); renderPane(); }; return el('label', {}, i, document.createTextNode(' ' + label)); };
      p.append(num('Timeout (s)', 'timeoutSeconds', 60), chk('Follow redirects', 'followRedirects', false), num('Max redirects', 'maxRedirects', 10), chk('Verify TLS certificate', 'verifyTls', true), chk('Send cookies', 'sendCookies', true), chk('Encode URL', 'encodeUrl', true));
      if (st.verifyTls === false) p.append(el('div', { className: 'warn', textContent: 'TLS verification is OFF for this request.' }));
      const tr = el('select'); tr.setAttribute('aria-label', 'Transport'); ['built-in', 'curl'].forEach((o) => { const op = el('option', { value: o, textContent: o === 'curl' ? 'system curl (HTTP/3, Kerberos)' : 'built-in' }); if ((st.transport || 'built-in') === o) op.selected = true; tr.append(op); }); tr.onchange = () => { st.transport = tr.value; changed(); }; p.append(el('div', { className: 'row' }, el('span', { textContent: 'Transport' }), tr));
      const cert = el('input', { value: req.certificate || 'auto', placeholder: 'auto, none or a name from certs.json' }); cert.setAttribute('aria-label', 'Certificate'); cert.oninput = () => { req.certificate = cert.value; changed(); }; p.append(el('div', { className: 'row' }, el('span', { textContent: 'Certificate' }), cert));
      const ex = req.examples || []; p.append(el('div', { textContent: ex.length ? 'Examples: ' + ex.map((e) => e.name + ' (' + e.status + ')').join(', ') : 'No saved examples (use "Entity API: Save Response as Example").' }));
    } else if (tab === 'Docs') {
      p.append(el('div', { textContent: 'Description (Markdown, shown as text; never executed)' }), area(req.description || '', (v) => (req.description = v)));
    } else if (tab === 'Assertions') {
      p.append(el('div', { textContent: 'JSON list (data only, never run as code): [{"type":"status","equals":200}]' }));
      const bad = el('div', { className: 'warn' });
      p.append(area(JSON.stringify(req.assertions || [], null, 2), (v) => { try { req.assertions = JSON.parse(v); bad.textContent = ''; } catch (e) { bad.textContent = 'Invalid JSON'; } }), bad);
    }
  }
  let lastGenerated = [], timer;
  function changed() { clearTimeout(timer); timer = setTimeout(() => vscode.postMessage({ type: 'update', request: req }), 150); }
  $('method').addEventListener('change', () => { req.method = $('method').value; changed(); });
  $('url').addEventListener('input', () => { req.url = $('url').value; changed(); });
  $('url').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSend(); });
  $('send').addEventListener('click', () => (sending ? vscode.postMessage({ type: 'cancel' }) : doSend()));
  $('save').addEventListener('click', () => vscode.postMessage({ type: 'save', request: req }));
  $('shell').addEventListener('change', () => vscode.postMessage({ type: 'shell', shell: $('shell').value }));
  $('copyCurl').addEventListener('click', () => vscode.postMessage({ type: 'copyCurl' }));
  $('reveal').addEventListener('click', () => vscode.postMessage({ type: 'copyCurlRunnable' }));
  let sending = false;
  function doSend() { vscode.postMessage({ type: 'send', request: req }); }
  function setSending(v) { sending = v; $('send').textContent = v ? 'Cancel' : 'Send'; }

  // response
  let rtab = 'Body';
  function renderResp() {
    const c = $('resBody'); c.textContent = ''; const r = lastResp; if (!r) { c.textContent = 'Press Send (Ctrl+Enter). The response appears here.'; return; }
    const sl = $('status'); sl.textContent = r.error ? 'ERR ' + r.error : r.status + ' ' + r.statusText + '  ' + r.timeMs + ' ms  ' + r.size + ' B' + (r.truncated ? ' (truncated)' : '') + (r.timeline && r.timeline.certUsed ? '  cert: ' + r.timeline.certUsed : '') + (r.correlation ? '  id: ' + r.correlation : '');
    sl.className = r.error ? 'sE' : 's' + String(r.status)[0];
    const bar = el('div', { className: 'tabs' }); ['Body', 'Headers', 'Preview', 'Hex', 'Table', 'Filter', 'Timeline', 'Raw request', 'Checks'].forEach((t) => { const b = el('button', { textContent: t }); b.setAttribute('aria-selected', String(t === rtab)); b.onclick = () => { rtab = t; renderResp(); }; bar.append(b); });
    c.append(bar);
    if (rtab === 'Body') { let t = r.body; if (r.pretty) { try { t = JSON.stringify(JSON.parse(r.body), null, 2); } catch (e) { /* keep raw */ } } c.append(el('pre', { textContent: t })); c.append(el('button', { textContent: 'Open in editor', onclick: () => vscode.postMessage({ type: 'openResponse' }) })); }
    else if (rtab === 'Preview') {
      if (r.image) c.append(el('img', { src: r.image, alt: 'Response image', style: 'max-width:100%' }));
      else if (r.html) { const f = el('iframe', { sandbox: '', title: 'HTML preview (no scripts, no network)', style: 'width:100%;height:300px;border:1px solid var(--vscode-panel-border)' }); f.setAttribute('sandbox', ''); f.srcdoc = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' + r.html; c.append(f); }
      else c.append(el('div', { textContent: 'No preview for this content type.' }));
    } else if (rtab === 'Hex') c.append(el('pre', { textContent: r.hex || '' }));
    else if (rtab === 'Table') {
      if (!r.table) c.append(el('div', { textContent: 'The response is not a JSON array of objects.' }));
      else { const t = el('table'); const hr = el('tr'); r.table.columns.forEach((col, i) => { const th = el('th', { textContent: col, tabIndex: 0 }); th.setAttribute('role', 'button'); th.onclick = th.onkeydown = (e) => { if (e.type === 'keydown' && e.key !== 'Enter') return; r.table.rows.sort((a, b) => (a[i] > b[i] ? 1 : a[i] < b[i] ? -1 : 0)); renderResp(); }; hr.append(th); }); t.append(hr);
        r.table.rows.slice(0, 500).forEach((row) => { const tr = el('tr'); row.forEach((v) => tr.append(el('td', { textContent: v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v) }))); t.append(tr); }); c.append(t);
        const num = r.table.columns.findIndex((_, i) => r.table.rows.every((row) => typeof row[i] === 'number'));
        if (num >= 0) { const max = Math.max(...r.table.rows.map((x) => x[num]), 1); const NS = 'http://www.w3.org/2000/svg'; const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('width', '480'); svg.setAttribute('height', '120'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Bar chart of ' + r.table.columns[num]); const bw = 480 / Math.min(r.table.rows.length, 100); r.table.rows.slice(0, 100).forEach((row, i) => { const rc = document.createElementNS(NS, 'rect'); const h = (row[num] / max) * 110; rc.setAttribute('x', i * bw); rc.setAttribute('y', 120 - h); rc.setAttribute('width', Math.max(bw - 1, 1)); rc.setAttribute('height', h); rc.setAttribute('fill', 'currentColor'); svg.append(rc); }); c.append(svg); } }
    } else if (rtab === 'Filter') {
      const i = el('input', { placeholder: '$.data[0].id (JSONPath, no code is evaluated)', value: r.filter || '' }); i.setAttribute('aria-label', 'JSONPath filter'); const out = el('pre', { textContent: r.filterResult || '' });
      i.oninput = () => vscode.postMessage({ type: 'filter', path: i.value }); r.filter = i.value; c.append(i, out); window.__filterOut = out;
    } else if (rtab === 'Timeline') { const t = r.timeline || {}; c.append(el('pre', { textContent: ['Connect: ' + (t.connectMs ?? '-') + ' ms', 'TLS: ' + (t.tlsMs ?? '-') + ' ms', 'First byte: ' + (t.firstByteMs ?? '-') + ' ms', 'Total: ' + (t.totalMs ?? r.timeMs) + ' ms', 'Remote IP: ' + (t.remoteIp ?? '-'), 'Protocol: ' + (t.protocol ?? '-'), t.cert ? 'Certificate: ' + t.cert.subject + ' (expires ' + t.cert.validTo + ')' : '', t.certUsed ? 'Client certificate: ' + t.certUsed : '', t.proxy ? 'Proxy: ' + t.proxy : '', r.correlation ? 'Correlation id: ' + r.correlation : ''].filter(Boolean).join('\n') }));
    } else if (rtab === 'Headers') c.append(el('pre', { textContent: r.headers.map((h) => h[0] + ': ' + h[1]).join('\n') }));
    else if (rtab === 'Raw request') c.append(el('pre', { textContent: r.raw }));
    else c.append(el('pre', { textContent: (r.checks || []).map((k) => (k.ok ? 'PASS ' : 'FAIL ') + k.reason).join('\n') || 'No assertions.' }));
  }

  // `{{` completion and hover for every text field (FR-032); secrets only ever arrive masked from the host.
  let varList = []; let pop; let popItems = []; let popIdx = 0; let popTarget; let popFrom = 0;
  const closePop = () => { if (pop) { pop.remove(); pop = undefined; } };
  const openBrace = (t, pos) => { const b = t.slice(0, pos); const i = b.lastIndexOf('{{'); if (i < 0 || b.indexOf('}}', i) >= 0) return undefined; const pre = b.slice(i + 2); return /^[\w.$-]*$/.test(pre) ? { from: i + 2, prefix: pre } : undefined; };
  const paintPop = () => { pop.textContent = ''; popItems.forEach((v, i) => { const o = document.createElement('div'); o.setAttribute('role', 'option'); o.setAttribute('aria-selected', String(i === popIdx)); o.className = 'opt' + (i === popIdx ? ' sel' : ''); o.textContent = v.name + '  (' + v.scope + ')  ' + v.preview; o.onmousedown = (e) => { e.preventDefault(); popIdx = i; pick(); }; pop.append(o); }); };
  const pick = () => { const v = popItems[popIdx]; const t = popTarget; if (!v || !t) return closePop(); const pos = t.selectionStart; const after = t.value.slice(pos); t.value = t.value.slice(0, popFrom) + v.name + (after.startsWith('}}') ? '' : '}}') + after; const np = popFrom + v.name.length + 2; t.setSelectionRange(np, np); closePop(); t.dispatchEvent(new Event('input', { bubbles: true })); };
  document.addEventListener('input', (e) => {
    const t = e.target; if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) || t.type === 'checkbox') return closePop();
    const o = openBrace(t.value, t.selectionStart); if (!o) return closePop(); const q = o.prefix.toLowerCase(); popItems = varList.filter((v) => v.name.toLowerCase().includes(q)).slice(0, 20); if (!popItems.length) return closePop();
    popTarget = t; popFrom = o.from; popIdx = 0; if (!pop) { pop = document.createElement('div'); pop.id = 'varpop'; pop.setAttribute('role', 'listbox'); pop.setAttribute('aria-label', 'Variables'); document.body.append(pop); }
    const r = t.getBoundingClientRect(); pop.style.left = Math.max(0, r.left) + 'px'; pop.style.top = r.bottom + 'px'; paintPop(); $('live').textContent = popItems.length + ' variables available';
  });
  document.addEventListener('keydown', (e) => { if (!pop) return; if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { popIdx = (popIdx + (e.key === 'ArrowDown' ? 1 : popItems.length - 1)) % popItems.length; paintPop(); e.preventDefault(); } else if (e.key === 'Enter' || e.key === 'Tab') { pick(); e.preventDefault(); } else if (e.key === 'Escape') { closePop(); e.preventDefault(); } }, true);
  document.addEventListener('focusout', () => setTimeout(closePop, 100));
  document.addEventListener('mouseover', (e) => { const t = e.target; if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement)) return; const names = [...t.value.matchAll(/\{\{\s*([^{}\s]+)[^{}]*\}\}/g)].map((m) => m[1]); if (!names.length) return; t.title = names.map((n) => { const v = varList.find((x) => x.name === n); return v ? n + ' = ' + v.preview + ' (' + v.scope + ')' : n + ' is not defined'; }).join('\n'); });
  addEventListener('message', (ev) => {
    const m = ev.data;
    if (m.type === 'vars') { varList = m.vars; return; }
    if (m.type === 'init') { req = m.request; layout = m.layout; $('url').value = req.url; $('method').value = req.method; if (![...$('method').options].some((o) => o.value === req.method)) $('method').append(el('option', { value: req.method, textContent: req.method })), ($('method').value = req.method); $('shell').value = m.shell; $('title').textContent = req.name; if (m.last) $('saveState').textContent = 'last: ' + m.last.status + (m.last.reason ? ' - ' + m.last.reason : ''); renderTabs(); renderPane(); renderResp(); applyLayout(); setLayout(layout.response, layout.size); }
    else if (m.type === 'curl') { $('curlText').textContent = m.text; $('curlNote').textContent = m.note || ''; lastGenerated = m.generated; $('warn').textContent = m.missing.length ? 'Undefined variables: ' + m.missing.join(', ') : ''; if (tab === 'Headers') renderPane(); }
    else if (m.type === 'response') { lastResp = m.response; setSending(false); renderResp(); $('live').textContent = m.response.error ? 'Send failed' : 'Response ' + m.response.status; }
    else if (m.type === 'filterResult') { if (lastResp) lastResp.filterResult = m.text; if (window.__filterOut) window.__filterOut.textContent = m.text; }
    else if (m.type === 'sending') setSending(m.value);
    else if (m.type === 'layout') setLayout(m.layout.response, m.layout.size, true);
    else if (m.type === 'saved') $('saveState').textContent = m.ok ? 'saved' : '';
  });
  vscode.postMessage({ type: 'ready' });
})();
