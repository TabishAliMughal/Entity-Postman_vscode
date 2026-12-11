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
  const tabs = ['Params', 'Headers', 'Body', 'Auth', 'Assertions'];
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
      const m = el('select'); ['inherit', 'none', 'bearer', 'basic', 'apiKey', 'headerPair'].forEach((x) => { const o = el('option', { value: x, textContent: x }); if (x === a.type) o.selected = true; m.append(o); });
      m.onchange = () => { req.auth = { type: m.value }; changed(); renderPane(); };
      p.append(m, el('div', { className: 'warn', textContent: 'Use {{variables}} (mark them secret in the environment); literal secrets are saved in the file.' }));
      const fields = { bearer: ['token'], basic: ['username', 'password'], apiKey: ['name', 'value', 'in'], headerPair: ['idHeader', 'secretHeader', 'id', 'secret'] }[a.type] || [];
      fields.forEach((f) => { const i = el('input', { value: a[f] || '', placeholder: f }); i.setAttribute('aria-label', f); i.addEventListener('input', () => { a[f] = i.value; changed(); }); p.append(el('div', { className: 'row' }, i)); });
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
    const sl = $('status'); sl.textContent = r.error ? 'ERR ' + r.error : r.status + ' ' + r.statusText + '  ' + r.timeMs + ' ms  ' + r.size + ' B' + (r.truncated ? ' (truncated)' : '');
    sl.className = r.error ? 'sE' : 's' + String(r.status)[0];
    const bar = el('div', { className: 'tabs' }); ['Body', 'Headers', 'Raw request', 'Checks'].forEach((t) => { const b = el('button', { textContent: t }); b.setAttribute('aria-selected', String(t === rtab)); b.onclick = () => { rtab = t; renderResp(); }; bar.append(b); });
    c.append(bar);
    if (rtab === 'Body') { let t = r.body; if (r.pretty) { try { t = JSON.stringify(JSON.parse(r.body), null, 2); } catch (e) { /* keep raw */ } } c.append(el('pre', { textContent: t })); c.append(el('button', { textContent: 'Open in editor', onclick: () => vscode.postMessage({ type: 'openResponse' }) })); }
    else if (rtab === 'Headers') c.append(el('pre', { textContent: r.headers.map((h) => h[0] + ': ' + h[1]).join('\n') }));
    else if (rtab === 'Raw request') c.append(el('pre', { textContent: r.raw }));
    else c.append(el('pre', { textContent: (r.checks || []).map((k) => (k.ok ? 'PASS ' : 'FAIL ') + k.reason).join('\n') || 'No assertions.' }));
  }

  addEventListener('message', (ev) => {
    const m = ev.data;
    if (m.type === 'init') { req = m.request; layout = m.layout; $('url').value = req.url; $('method').value = req.method; if (![...$('method').options].some((o) => o.value === req.method)) $('method').append(el('option', { value: req.method, textContent: req.method })), ($('method').value = req.method); $('shell').value = m.shell; $('title').textContent = req.name; renderTabs(); renderPane(); renderResp(); applyLayout(); setLayout(layout.response, layout.size); }
    else if (m.type === 'curl') { $('curlText').textContent = m.text; $('curlNote').textContent = m.note || ''; lastGenerated = m.generated; $('warn').textContent = m.missing.length ? 'Undefined variables: ' + m.missing.join(', ') : ''; if (tab === 'Headers') renderPane(); }
    else if (m.type === 'response') { lastResp = m.response; setSending(false); renderResp(); $('live').textContent = m.response.error ? 'Send failed' : 'Response ' + m.response.status; }
    else if (m.type === 'sending') setSending(m.value);
    else if (m.type === 'layout') setLayout(m.layout.response, m.layout.size, true);
    else if (m.type === 'saved') $('saveState').textContent = m.ok ? 'saved' : '';
  });
  vscode.postMessage({ type: 'ready' });
})();
