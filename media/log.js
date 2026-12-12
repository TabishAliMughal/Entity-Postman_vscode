(function () {
  const vs = acquireVsCodeApi(); const b = document.body; const run = b.dataset.mode === 'run';
  const el = (t, p, ...k) => { const e = document.createElement(t); Object.assign(e, p || {}); e.append(...k); return e; };
  const top = el('div', { id: 'top' }); const flt = el('input', { id: 'flt', placeholder: run ? 'Filter by request name or status' : 'Filter messages' }); flt.setAttribute('aria-label', 'Filter');
  const dir = el('select'); dir.setAttribute('aria-label', 'Direction'); (run ? ['all', 'PASS', 'FAIL', 'ERR', 'SKIP'] : ['all', 'in', 'out', 'info', 'error']).forEach((o) => dir.append(el('option', { value: o, textContent: o })));
  const clear = el('button', { textContent: 'Clear' }); const stop = el('button', { textContent: 'Stop', className: 'primary' }); const stat = el('span', { id: 'stat', role: 'status' });
  top.append(flt, dir, clear); if (b.dataset.stop) top.append(stop); top.append(stat);
  const list = el('div', { id: 'list' }); list.setAttribute('role', run ? 'region' : 'log'); list.setAttribute('aria-label', run ? 'Run results' : 'Messages');
  const sum = el('div', { id: 'sum', role: 'status' }); b.append(top);
  let table, tbody; const rows = []; const ents = [];
  if (run) { table = el('table'); table.append(el('thead', {}, el('tr', {}, ...['#', 'Request', 'Status', 'HTTP', 'ms', 'Reason'].map((h) => el('th', { textContent: h }))))); tbody = el('tbody'); table.append(tbody); list.append(table); }
  b.append(list); if (run) b.append(sum);
  const ok = (x) => { const f = flt.value.toLowerCase(); const d = dir.value; if (run) return (d === 'all' || x.status === d) && (!f || (x.name + ' ' + x.status + ' ' + x.reason).toLowerCase().includes(f)); return (d === 'all' || x.dir === d) && (!f || x.text.toLowerCase().includes(f)); };
  const time = (t) => new Date(t).toISOString().slice(11, 23);
  const draw = () => {
    if (run) { tbody.textContent = ''; for (const r of rows.filter(ok)) tbody.append(el('tr', {}, el('td', { textContent: String(r.iter) }), el('td', { textContent: r.name }), el('td', { textContent: r.status, className: r.status }), el('td', { textContent: r.httpStatus == null ? '' : String(r.httpStatus) }), el('td', { textContent: r.ms == null ? '' : String(r.ms) }), el('td', { textContent: r.reason }))); const c = (s) => rows.filter((r) => r.status === s).length; sum.textContent = rows.length + ' results: ' + c('PASS') + ' passed, ' + (c('FAIL') + c('ERR')) + ' failed, ' + c('SKIP') + ' skipped'; return; }
    const stick = list.scrollTop + list.clientHeight >= list.scrollHeight - 20; list.textContent = '';
    for (const x of ents.filter(ok)) { const n = el('div', { className: 'ent ' + x.dir + ' clip' }, el('span', { className: 'm', textContent: time(x.at) + ' ' }), el('span', { className: 'd', textContent: x.dir === 'in' ? '<- ' : x.dir === 'out' ? '-> ' : '-- ' }), x.label ? el('b', { textContent: x.label + ' ' }) : '', el('span', { className: 't', textContent: x.text })); n.onclick = () => n.classList.toggle('clip'); list.append(n); }
    if (stick) list.scrollTop = list.scrollHeight;
  };
  flt.oninput = draw; dir.onchange = draw; clear.onclick = () => { rows.length = 0; ents.length = 0; draw(); }; stop.onclick = () => vs.postMessage({ type: 'stop' });
  if (b.dataset.send) { const inp = el('input', { placeholder: b.dataset.hint || 'Message' }); inp.setAttribute('aria-label', 'Message to send'); const go = el('button', { textContent: 'Send', className: 'primary' }); const send = () => { if (inp.value !== '') { vs.postMessage({ type: 'send', text: inp.value }); inp.value = ''; } }; go.onclick = send; inp.onkeydown = (e) => { if (e.key === 'Enter') send(); }; b.append(el('div', { id: 'sendbar' }, inp, go)); }
  window.addEventListener('message', (ev) => { const m = ev.data; if (m.type === 'entry') { ents.push(m.e); if (ents.length > 5000) ents.shift(); draw(); } else if (m.type === 'row') { rows.push(m.r); draw(); } else if (m.type === 'status') stat.textContent = m.text; });
  vs.postMessage({ type: 'ready' });
})();
