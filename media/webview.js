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
    $('splitter').setAttribute('aria-valuenow', Math.round(layout.size));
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
  sp.setAttribute('aria-valuemin', '20'); sp.setAttribute('aria-valuemax', '80'); sp.setAttribute('aria-valuenow', '50');
  addEventListener('resize', applyLayout);

  // request editing
  const tabs = ['Params', 'Headers', 'Body', 'Auth', 'Assertions', 'Extract', 'Scripts', 'Settings', 'Docs'];
  function lines(list) { return (list || []).map((h) => (h.enabled === false ? '# ' : '') + h.name + ': ' + h.value).join('\n'); }
  function parseLines(t) { return t.split('\n').filter((l) => l.trim()).map((l) => { const off = l.startsWith('# '); const s = off ? l.slice(2) : l; const i = s.indexOf(':'); return { name: (i < 0 ? s : s.slice(0, i)).trim(), value: i < 0 ? '' : s.slice(i + 1).trim(), enabled: !off }; }); }
  let tab = st.tab || 'Headers';
  const uncomment = (s) => s.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str || '');
  // shown indented when it is valid and has no comments to lose; the file changes only if the user edits
  const pretty = (b) => { if (b.mode === 'json') { try { return JSON.stringify(JSON.parse(b.text), null, 2); } catch (e) { /* as typed */ } } return b.text || ''; };
  // ARIA tab pattern: one tab stop, arrows move between tabs.
  function tabBar(bar, names, current, choose) {
    bar.textContent = ''; bar.setAttribute('role', 'tablist');
    names.forEach((t, i) => {
      const b = el('button', { textContent: t, tabIndex: t === current ? 0 : -1 }); b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(t === current)); b.onclick = () => choose(t);
      b.onkeydown = (e) => {
        const n = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? names.length - 1 : null; if (n === null) return;
        e.preventDefault(); choose(names[(n + names.length) % names.length]); bar.isConnected && bar.querySelector('[aria-selected=true]').focus();
      };
      bar.append(b);
    });
  }
  function renderTabs() { tabBar($('tabs'), tabs, tab, (t) => { tab = t; vscode.setState({ ...st, tab }); renderTabs(); renderPane(); }); }
  function renderDesc() { const d = $('desc'); d.textContent = ''; if (req.description) d.append(window.renderMarkdown(document, req.description)); }
  function renderScenario(last) {
    const s = $('scenario'); s.textContent = '';
    const want = (req.assertions || []).filter((a) => a.type === 'status').map((a) => (a.in ? a.in.join(' or ') : a.equals)).join(', ') || (req.expected && req.expected.status);
    if (lastShown !== undefined && last === undefined) last = lastShown; lastShown = last;
    if (want !== undefined && want !== '') s.append(el('span', { textContent: 'Expected status ' + want }));
    if (last) s.append(el('span', { className: 'r' + last.status, textContent: 'Last result: ' + last.status + (last.reason ? ' - ' + last.reason : '') + (last.at ? ' (' + new Date(last.at).toLocaleString() + ')' : '') }));
  }
  let lastShown;
  function renderPane() {
    const p = $('pane'); p.textContent = '';
    const area = (val, on, ph) => { const t = el('textarea', { value: val, placeholder: ph || '' }); t.setAttribute('aria-label', ph || tab); t.addEventListener('input', () => { on(t.value); changed(); }); return t; };
    if (tab === 'Params') p.append(el('div', { textContent: 'One per line: name: value. Disabled rows start with "# ".' }), area(lines(req.params), (v) => (req.params = parseLines(v))));
    else if (tab === 'Headers') {
      p.append(el('div', { textContent: 'One per line: name: value. Disabled rows start with "# ". An empty value is sent as a truly empty header.' }), area(lines(req.headers), (v) => (req.headers = parseLines(v))));
      (lastGenerated || []).forEach((g) => p.append(el('div', { className: 'locked', textContent: 'generated (locked): ' + g.name + ': ' + g.value })));
    } else if (tab === 'Body') {
      const b = (req.body = req.body || { mode: 'none' });
      const m = el('select'); m.setAttribute('aria-label', 'Body mode'); ['none', 'json', 'text', 'xml', 'html', 'javascript', 'form', 'multipart', 'binary', 'graphql'].forEach((x) => { const o = el('option', { value: x, textContent: x }); if (x === b.mode) o.selected = true; m.append(o); });
      m.onchange = () => { b.mode = m.value; changed(); renderPane(); };
      p.append(m);
      if (b.mode === 'form') p.append(area(lines(b.form), (v) => (b.form = parseLines(v))));
      else if (b.mode === 'multipart') p.append(el('div', { textContent: 'One per line: name: value, or name: @path/in/workspace (optionally ;type=mime) to send a file.' }), area(lines(b.form), (v) => (b.form = parseLines(v)), 'multipart fields'));
      else if (b.mode === 'binary') { const f = el('input', { value: b.file || '', placeholder: 'file path, relative to the workspace folder' }); f.setAttribute('aria-label', 'Body file'); f.oninput = () => { b.file = f.value; changed(); }; p.append(el('div', { className: 'row' }, f)); }
      else if (b.mode === 'graphql') {
        const q = area(b.query || '', (v) => (b.query = v), 'query'); const ask = () => vscode.postMessage({ type: 'gqlComplete', query: q.value, offset: q.selectionStart });
        gqlBox = q; q.addEventListener('input', ask); q.addEventListener('keydown', (e) => { if (e.ctrlKey && e.key === ' ') { e.preventDefault(); gqlAsked = true; ask(); } });
        const on = el('input', { value: b.operationName || '', placeholder: 'operation name (optional)' }); on.setAttribute('aria-label', 'Operation name'); on.oninput = () => { b.operationName = on.value; changed(); };
        p.append(q, area(b.variables || '', (v) => (b.variables = v), 'variables (JSON)'), el('div', { className: 'row' }, on), el('button', { textContent: 'Fetch schema (enables field completion)', onclick: () => vscode.postMessage({ type: 'introspect', request: req }) }));
      }
      else if (b.mode !== 'none') {
        const bad = el('div', { className: 'warn' }); const check = (v) => { if (b.mode !== 'json' || !v.trim()) return (bad.textContent = ''); try { JSON.parse(uncomment(v)); bad.textContent = ''; } catch (e) { bad.textContent = 'Invalid JSON: ' + e.message + ' (still sendable)'; } };
        const t = area(pretty(b), (v) => { b.text = v; check(v); }); check(t.value);
        p.append(t, bad);
        if (b.mode === 'json') p.append(el('button', { textContent: 'Format JSON', onclick: () => { try { b.text = JSON.stringify(JSON.parse(b.text), null, 2); renderPane(); changed(); } catch (e) { bad.textContent = 'Invalid JSON: ' + e.message; } } }));
      }
    } else if (tab === 'Auth') {
      const a = (req.auth = req.auth || { type: 'inherit' });
      const m = el('select'); m.setAttribute('aria-label', 'Auth type'); ['inherit', 'none', 'bearer', 'basic', 'apiKey', 'headerPair', 'oauth2', 'jwt', 'digest', 'awsSigV4', 'oauth1', 'hawk', 'wsse', 'ntlm', 'edgegrid', 'asap', 'netrc', 'kerberos'].forEach((x) => { const o = el('option', { value: x, textContent: x }); if (x === a.type) o.selected = true; m.append(o); });
      m.onchange = () => { req.auth = { type: m.value }; changed(); renderPane(); };
      p.append(m, el('div', { className: 'warn', textContent: 'Use {{variables}} (mark them secret in the environment); literal secrets are saved in the file.' }));
      const fields = { bearer: ['token'], basic: ['username', 'password'], apiKey: ['name', 'value', 'in'], headerPair: ['idHeader', 'secretHeader', 'id', 'secret'], oauth2: ['grant', 'tokenUrl', 'authUrl', 'redirectUri', 'clientId', 'clientSecret', 'scope', 'username', 'password', 'clientAuth'], jwt: ['alg', 'secret', 'payload'], digest: ['username', 'password'], awsSigV4: ['accessKey', 'secretKey', 'region', 'service', 'sessionToken'], oauth1: ['consumerKey', 'consumerSecret', 'token', 'tokenSecret', 'method'], hawk: ['id', 'key', 'algorithm'], wsse: ['username', 'password'], ntlm: ['username', 'password', 'domain', 'workstation'], edgegrid: ['clientToken', 'clientSecret', 'accessToken'], asap: ['issuer', 'audience', 'keyId', 'privateKey'] }[a.type] || [];
      const at = (req.authTest = req.authTest || { mode: 'correct' });
      const sel = (label, key, opts) => { const x = el('select'); x.setAttribute('aria-label', label); opts.forEach((o) => { const op = el('option', { value: o, textContent: o }); if ((at[key] || opts[0]) === o) op.selected = true; x.append(op); }); x.onchange = () => { at[key] = x.value; changed(); }; return el('div', { className: 'row' }, el('span', { textContent: label }), x); };
      p.append(sel('Auth test mode', 'mode', ['correct', 'wrong', 'none', 'query', 'alternate']));
      if (a.type === 'headerPair') p.append(sel('Id field', 'idMode', ['valid', 'wrong', 'missing', 'empty']), sel('Secret field', 'secretMode', ['valid', 'wrong', 'missing', 'empty']));
      if (at.mode === 'alternate') { const i = el('input', { value: at.identity || '', placeholder: 'identity name from the environment' }); i.setAttribute('aria-label', 'Identity'); i.oninput = () => { at.identity = i.value; changed(); }; p.append(el('div', { className: 'row' }, i)); }
      fields.forEach((f) => { const i = el('input', { value: a[f] || '', placeholder: f }); i.setAttribute('aria-label', f); i.addEventListener('input', () => { a[f] = i.value; changed(); }); p.append(el('div', { className: 'row' }, i)); });
    } else if (tab === 'Extract') {
      p.append(el('div', { textContent: 'Copy values from the response into variables after each send. "environment" writes to the gitignored local file (or SecretStorage for a secret).' }));
      const list = (req.extract = req.extract || []);
      list.forEach((x, i) => {
        const pick = (label, key, opts) => { const s = el('select'); s.setAttribute('aria-label', label); opts.forEach((o) => { const op = el('option', { value: o, textContent: o }); if (x[key] === o) op.selected = true; s.append(op); }); s.onchange = () => { x[key] = s.value; changed(); renderPane(); }; return s; };
        const text = (label, key) => { const t = el('input', { value: x[key] || '', placeholder: label }); t.setAttribute('aria-label', label); t.oninput = () => { x[key] = t.value; changed(); }; return t; };
        const row = el('div', { className: 'row extract' }, pick('From', 'from', ['jsonPath', 'header', 'regex', 'status']));
        if (x.from === 'jsonPath') row.append(text('JSONPath, e.g. $.token', 'path')); else if (x.from === 'header') row.append(text('Header name', 'name')); else if (x.from === 'regex') row.append(text('Pattern with one group', 'pattern'));
        row.append(text('Variable name', 'variable'), pick('Scope', 'scope', ['runtime', 'environment']), el('button', { textContent: 'Remove', onclick: () => { list.splice(i, 1); changed(); renderPane(); } }));
        p.append(row);
      });
      p.append(el('button', { textContent: 'Add extraction', onclick: () => { list.push({ from: 'jsonPath', path: '$.', variable: '', scope: 'runtime' }); changed(); renderPane(); } }));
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
      p.append(el('div', { textContent: 'Description (Markdown; shown above the request details)' }), area(req.description || '', (v) => { req.description = v; renderDesc(); }, 'Description'));
    } else if (tab === 'Assertions') {
      p.append(el('div', { textContent: 'JSON list (data only, never run as code): [{"type":"status","equals":200}]' }));
      const bad = el('div', { className: 'warn' });
      p.append(area(JSON.stringify(req.assertions || [], null, 2), (v) => { try { req.assertions = JSON.parse(v); bad.textContent = ''; renderScenario(); } catch (e) { bad.textContent = 'Invalid JSON'; } }), bad);
    }
  }
  let lastGenerated = [], timer;
  function changed() { clearTimeout(timer); timer = setTimeout(() => vscode.postMessage({ type: 'update', request: req }), 150); }
  $('method').addEventListener('input', () => { req.method = $('method').value.trim().toUpperCase() || 'GET'; changed(); });
  // a datalist only offers what matches the current text, so clear it while the user is choosing
  $('method').addEventListener('focus', () => { $('method').placeholder = $('method').value; $('method').value = ''; });
  $('method').addEventListener('blur', () => { if (!$('method').value) $('method').value = req.method; });
  $('copyUrl').addEventListener('click', () => vscode.postMessage({ type: 'copy', what: 'url' }));
  $('url').addEventListener('input', () => { req.url = $('url').value; changed(); });
  $('url').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSend(); });
  $('details').addEventListener('toggle', () => vscode.postMessage({ type: 'details', open: $('details').open }));
  $('runTerminal').addEventListener('click', () => vscode.postMessage({ type: 'runTerminal', request: req }));
  addEventListener('keydown', (e) => { if (e.key !== 'Escape' || pop) return; if ($('more').open) { $('more').open = false; $('more').querySelector('summary').focus(); } else if (sending) vscode.postMessage({ type: 'cancel' }); });
  addEventListener('click', (e) => { if (!$('more').contains(e.target)) $('more').open = false; });
  $('send').addEventListener('click', () => (sending ? vscode.postMessage({ type: 'cancel' }) : doSend()));
  $('save').addEventListener('click', () => vscode.postMessage({ type: 'save', request: req }));
  $('shell').addEventListener('change', () => vscode.postMessage({ type: 'shell', shell: $('shell').value }));
  $('copyCurl').addEventListener('click', () => vscode.postMessage({ type: 'copyCurl' }));
  $('reveal').addEventListener('click', () => vscode.postMessage({ type: 'copyCurlRunnable' }));
  let sending = false;
  function doSend() { vscode.postMessage({ type: 'send', request: req }); }
  function setSending(v) { sending = v; $('send').textContent = v ? 'Cancel' : 'Send'; }
  let gqlBox, gqlAsked = false;
  function banners(list) {
    const c = $('banners'); c.textContent = '';
    list.forEach((b) => { const d = el('div', { className: 'banner' }, el('span', { textContent: b.text })); if (b.action) d.append(el('button', { textContent: b.label, onclick: () => vscode.postMessage({ type: b.action, name: b.arg }) })); if (b.action === 'createEnv') d.append(el('button', { textContent: 'Use a full URL', onclick: () => $('url').select() })); c.append(d); });
  }

  // response
  let rtab = 'Body';
  function responseStates(c, r) {
    const note = (text, label, fn) => c.append(el('div', { className: 'banner' }, el('span', { textContent: text }), el('button', { textContent: label, onclick: fn })));
    if (r.tlsFailed) note('The server certificate could not be verified.', 'Send once without verify', () => vscode.postMessage({ type: 'sendInsecure' }));
    if (r.redirect) note('Redirect to ' + r.redirect + ' not followed.', 'Follow redirects', () => { (req.settings = req.settings || {}).followRedirects = true; changed(); doSend(); });
    if (r.truncated) note('The response is larger than the limit (entityApi.responseCapMB); only the first part was kept.', 'Open in editor', () => vscode.postMessage({ type: 'openResponse' }));
    if (r.error) c.append(el('div', { className: 'sE', textContent: r.error }));
  }
  function renderResp() {
    const c = $('resBody'); c.textContent = ''; const r = lastResp; if (!r) { $('status').textContent = ''; c.textContent = 'Press Send (Ctrl+Enter). The response appears here.'; return; }
    const sl = $('status'); sl.textContent = r.error ? 'ERR ' + r.error : r.status + ' ' + r.statusText + '  ' + r.timeMs + ' ms  ' + r.size + ' B' + (r.truncated ? ' (truncated)' : '') + (r.timeline && r.timeline.certUsed ? '  cert: ' + r.timeline.certUsed : '') + (r.correlation ? '  id: ' + r.correlation : '');
    sl.className = r.error ? 'sE' : 's' + String(r.status)[0];
    responseStates(c, r); if (r.error) return;
    const bar = el('div', { className: 'tabs' }); tabBar(bar, ['Body', 'Headers', 'Preview', 'Hex', 'Table', 'Filter', 'Timeline', 'Raw request', 'Checks'], rtab, (t) => { rtab = t; renderResp(); });
    c.append(bar);
    const copy = (what, label, text) => el('button', { textContent: label, onclick: () => vscode.postMessage({ type: 'copy', what, text }) });
    if (rtab === 'Body') bodyView(c, r, copy);
    else if (rtab === 'Preview') {
      if (r.image) c.append(el('img', { src: r.image, alt: 'Response image', className: 'media' }));
      else if (r.audio) c.append(el('audio', { src: r.audio, controls: true, className: 'media' }));
      else if (r.pdf) c.append(el('button', { textContent: 'Open PDF in the system viewer', onclick: () => vscode.postMessage({ type: 'openPdf' }) }));
      else if (r.html) { const f = el('iframe', { title: 'HTML preview (no scripts, no network)', className: 'preview' }); f.setAttribute('sandbox', ''); f.srcdoc = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' + r.html; c.append(f); }
      else c.append(el('div', { textContent: 'No preview for this content type.' }));
    } else if (rtab === 'Hex') c.append(el('pre', { textContent: r.hex || '' }), el('div', { textContent: 'Base64' + (r.size > 65536 ? ' (first 64 KB)' : '') }), el('pre', { textContent: r.base64 || '' }), copy('shown', 'Copy base64', r.base64));
    else if (rtab === 'Table') {
      if (!r.table) c.append(el('div', { textContent: 'The response is not a JSON array of objects.' }));
      else { const t = el('table'); const hr = el('tr'); r.table.columns.forEach((col, i) => { const th = el('th', { textContent: col, tabIndex: 0 }); th.onclick = th.onkeydown = (e) => { if (e.type === 'keydown' && e.key !== 'Enter') return; r.table.rows.sort((a, b) => (a[i] > b[i] ? 1 : a[i] < b[i] ? -1 : 0)); renderResp(); }; hr.append(th); }); t.append(hr);
        r.table.rows.slice(0, 500).forEach((row) => { const tr = el('tr'); row.forEach((v) => tr.append(el('td', { textContent: v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v) }))); t.append(tr); }); c.append(t);
        const num = r.table.columns.findIndex((_, i) => r.table.rows.every((row) => typeof row[i] === 'number'));
        if (num >= 0) { const max = Math.max(...r.table.rows.map((x) => x[num]), 1); const NS = 'http://www.w3.org/2000/svg'; const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('width', '480'); svg.setAttribute('height', '120'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Bar chart of ' + r.table.columns[num]); const bw = 480 / Math.min(r.table.rows.length, 100); r.table.rows.slice(0, 100).forEach((row, i) => { const rc = document.createElementNS(NS, 'rect'); const h = (row[num] / max) * 110; rc.setAttribute('x', i * bw); rc.setAttribute('y', 120 - h); rc.setAttribute('width', Math.max(bw - 1, 1)); rc.setAttribute('height', h); rc.setAttribute('fill', 'currentColor'); svg.append(rc); }); c.append(svg); } }
    } else if (rtab === 'Filter') {
      const i = el('input', { placeholder: '$.data[0].id or //item/@id (JSONPath or XPath, no code is evaluated)', value: r.filter || '' }); i.setAttribute('aria-label', 'JSONPath or XPath filter'); const out = el('pre', { textContent: r.filterResult || '' });
      i.oninput = () => vscode.postMessage({ type: 'filter', path: i.value }); r.filter = i.value; c.append(i, out); window.__filterOut = out;
    } else if (rtab === 'Timeline') { const t = r.timeline || {}; c.append(el('pre', { textContent: ['DNS: ' + (t.dnsMs ?? '-') + ' ms', 'Connect: ' + (t.connectMs ?? '-') + ' ms', 'TLS: ' + (t.tlsMs ?? '-') + ' ms', 'First byte: ' + (t.firstByteMs ?? '-') + ' ms', 'Download: ' + (t.downloadMs ?? '-') + ' ms', 'Total: ' + (t.totalMs ?? r.timeMs) + ' ms', 'Remote IP: ' + (t.remoteIp ?? '-'), 'Protocol: ' + (t.protocol ?? '-'), t.cert ? 'Certificate: ' + t.cert.subject + ' (expires ' + t.cert.validTo + ')' : '', t.certUsed ? 'Client certificate: ' + t.certUsed : '', t.proxy ? 'Proxy: ' + t.proxy : '', r.correlation ? 'Correlation id: ' + r.correlation : ''].filter(Boolean).join('\n') }));
    } else if (rtab === 'Headers') c.append(el('pre', { textContent: r.headers.map((h) => h[0] + ': ' + h[1]).join('\n') }), copy('headers', 'Copy headers'));
    else if (rtab === 'Raw request') c.append(el('pre', { textContent: r.raw }));
    else c.append(el('pre', { textContent: (r.checks || []).map((k) => (k.ok ? 'PASS ' : 'FAIL ') + k.reason).join('\n') || 'No assertions.' }));
  }

  let rawBody = false, needle = '';
  // XML and HTML one tag per line; a parser is not needed for reading
  const indent = (s) => { let d = 0; return s.replace(/>\s*</g, '>\n<').split('\n').map((l) => { if (/^<\//.test(l)) d = Math.max(0, d - 1); const out = '  '.repeat(d) + l; if (/^<[^!?/][^>]*>$/.test(l) && !l.endsWith('/>') && !/^<(br|img|meta|link|input|hr)\b/i.test(l)) d++; return out; }).join('\n'); };
  // tokens become spans with textContent only, so nothing in a response can turn into markup
  function paint(pre, text, kind) {
    const re = kind === 'json' ? /("(?:\\.|[^"\\])*"(?=\s*:))|("(?:\\.|[^"\\])*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/g : kind === 'markup' ? /(<\/?[\w:.-]*|\/?>)|("[^"]*")|(<!--[\s\S]*?-->)/g : null;
    const cls = kind === 'json' ? ['tKey', 'tStr', 'tNum'] : ['tKey', 'tStr', 'tNum'];
    const find = needle.toLowerCase(); let hits = 0;
    const put = (parent, s) => { if (!find) return parent.append(s); const low = s.toLowerCase(); let at = 0; for (let i = low.indexOf(find); i >= 0; i = low.indexOf(find, at)) { parent.append(s.slice(at, i), el('mark', { textContent: s.slice(i, i + find.length) })); hits++; at = i + find.length; } parent.append(s.slice(at)); };
    let last = 0;
    if (re && text.length < 200000) for (let m = re.exec(text); m; m = re.exec(text)) { put(pre, text.slice(last, m.index)); const span = el('span', { className: cls[m[1] ? 0 : m[2] ? 1 : 2] }); put(span, m[0]); pre.append(span); last = re.lastIndex; }
    put(pre, text.slice(last)); return hits;
  }
  function bodyView(c, r, copy) {
    let text = r.body, kind = r.pretty ? 'json' : r.xml || r.html ? 'markup' : '';
    if (!rawBody) { if (kind === 'json') { try { text = JSON.stringify(JSON.parse(r.body), null, 2); } catch (e) { /* keep raw */ } } else if (kind === 'markup') text = indent(r.body); } else kind = '';
    const pre = el('pre'), count = el('span'); count.setAttribute('role', 'status');
    const find = el('input', { value: needle, placeholder: 'Search in body' }); find.setAttribute('aria-label', 'Search in body');
    const show = () => { pre.textContent = ''; const n = paint(pre, text, kind); count.textContent = needle ? n + ' found' : ''; const first = pre.querySelector('mark'); if (first && first.scrollIntoView) first.scrollIntoView({ block: 'nearest' }); };
    find.oninput = () => { needle = find.value; show(); };
    const raw = el('button', { textContent: rawBody ? 'Pretty' : 'Raw', onclick: () => { rawBody = !rawBody; renderResp(); } });
    c.append(el('div', { className: 'row' }, raw, find, count, el('button', { textContent: 'Copy', onclick: () => vscode.postMessage({ type: 'copy', what: 'shown', text }) }), el('button', { textContent: 'Open in editor', onclick: () => vscode.postMessage({ type: 'openResponse' }) }), el('button', { textContent: 'Save to file', onclick: () => vscode.postMessage({ type: 'saveResponse' }) })), pre);
    show();
  }

  // `{{` completion and hover for every text field (FR-032); secrets only ever arrive masked from the host.
  let varList = []; let pop; let popItems = []; let popIdx = 0; let popTarget; let popFrom = 0;
  const closePop = () => { if (pop) { pop.remove(); pop = undefined; } };
  function showPop(t, items, from, close) {
    popItems = items; popTarget = t; popFrom = from; popIdx = 0; popClose = close; if (!items.length) return closePop();
    if (!pop) { pop = document.createElement('div'); pop.id = 'varpop'; pop.setAttribute('role', 'listbox'); document.body.append(pop); }
    pop.setAttribute('aria-label', close ? 'Variables' : 'Fields');
    const r = t.getBoundingClientRect(); pop.style.left = Math.max(0, r.left) + 'px'; pop.style.top = r.bottom + 'px'; paintPop(); $('live').textContent = items.length + ' suggestions available';
  }
  let popClose = true;
  const openBrace = (t, pos) => { const b = t.slice(0, pos); const i = b.lastIndexOf('{{'); if (i < 0 || b.indexOf('}}', i) >= 0) return undefined; const pre = b.slice(i + 2); return /^[\w.$-]*$/.test(pre) ? { from: i + 2, prefix: pre } : undefined; };
  const paintPop = () => { pop.textContent = ''; popItems.forEach((v, i) => { const o = document.createElement('div'); o.setAttribute('role', 'option'); o.setAttribute('aria-selected', String(i === popIdx)); o.className = 'opt' + (i === popIdx ? ' sel' : ''); o.textContent = v.scope ? v.name + '  (' + v.scope + ')  ' + v.preview : v.name; o.onmousedown = (e) => { e.preventDefault(); popIdx = i; pick(); }; pop.append(o); }); };
  const pick = () => { const v = popItems[popIdx]; const t = popTarget; if (!v || !t) return closePop(); const pos = t.selectionStart; const after = t.value.slice(pos); t.value = t.value.slice(0, popFrom) + v.name + (!popClose || after.startsWith('}}') ? '' : '}}') + after; const np = popFrom + v.name.length + (popClose ? 2 : 0); t.setSelectionRange(np, np); closePop(); t.dispatchEvent(new Event('input', { bubbles: true })); };
  document.addEventListener('input', (e) => {
    const t = e.target; if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) || t.type === 'checkbox') return closePop();
    const o = openBrace(t.value, t.selectionStart); if (!o) return closePop(); const q = o.prefix.toLowerCase(); showPop(t, varList.filter((v) => v.name.toLowerCase().includes(q)).slice(0, 20), o.from, true);
  });
  document.addEventListener('keydown', (e) => { if (!pop) return; if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { popIdx = (popIdx + (e.key === 'ArrowDown' ? 1 : popItems.length - 1)) % popItems.length; paintPop(); e.preventDefault(); } else if (e.key === 'Enter' || e.key === 'Tab') { pick(); e.preventDefault(); } else if (e.key === 'Escape') { closePop(); e.preventDefault(); } }, true);
  document.addEventListener('focusout', () => setTimeout(closePop, 100));
  document.addEventListener('mouseover', (e) => { const t = e.target; if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement)) return; const names = [...t.value.matchAll(/\{\{\s*([^{}\s]+)[^{}]*\}\}/g)].map((m) => m[1]); if (!names.length) return; t.title = names.map((n) => { const v = varList.find((x) => x.name === n); return v ? n + ' = ' + v.preview + ' (' + v.scope + ')' : n + ' is not defined'; }).join('\n'); });
  addEventListener('message', (ev) => {
    const m = ev.data;
    if (m.type === 'vars') { varList = m.vars; return; }
    if (m.type === 'init') { req = m.request; layout = m.layout; $('url').value = req.url; $('method').value = req.method; $('details').open = !!m.details; lastShown = m.last; renderDesc(); renderScenario(m.last); $('shell').value = m.shell; $('title').textContent = req.name; renderTabs(); renderPane(); renderResp(); applyLayout(); setLayout(layout.response, layout.size); }
    else if (m.type === 'curl') { $('curlText').textContent = m.text; $('curlNote').textContent = m.note || ''; lastGenerated = m.generated; $('warn').textContent = m.missing.length ? 'Undefined variables: ' + m.missing.join(', ') : ''; if (tab === 'Headers' && !$('pane').contains(document.activeElement)) renderPane(); }
    else if (m.type === 'response') { lastResp = m.response; setSending(false); renderResp(); if (m.last) renderScenario(m.last); $('live').textContent = m.response.error ? 'Send failed' : 'Response ' + m.response.status; }
    else if (m.type === 'banners') banners(m.banners);
    else if (m.type === 'gqlFields') {
      if (gqlBox && document.activeElement === gqlBox && !openBrace(gqlBox.value, gqlBox.selectionStart)) {
        const typing = /\w$/.test(gqlBox.value.slice(0, gqlBox.selectionStart)) || gqlAsked; if (typing) showPop(gqlBox, m.items.map((name) => ({ name })), m.from, false);
        if (gqlAsked && m.noSchema) $('live').textContent = 'No schema yet. Use Fetch schema.'; gqlAsked = false;
      }
    }
    else if (m.type === 'filterResult') { if (lastResp) lastResp.filterResult = m.text; if (window.__filterOut) window.__filterOut.textContent = m.text; }
    else if (m.type === 'sending') setSending(m.value);
    else if (m.type === 'examples') { req.examples = m.examples; renderPane(); }
    else if (m.type === 'layout') setLayout(m.layout.response, m.layout.size, true);
    else if (m.type === 'saved') $('saveState').textContent = m.ok ? 'saved' : '';
  });
  vscode.postMessage({ type: 'ready' });
})();
