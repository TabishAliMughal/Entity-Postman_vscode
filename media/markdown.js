// A small Markdown subset built with DOM nodes only: text is never parsed as HTML, so nothing in a description can run (FR-028).
(function (root) {
  const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[[^\]]*\]\([^)\s]+\))/;
  function inline(doc, parent, text) {
    let m;
    while ((m = INLINE.exec(text))) {
      if (m.index) parent.append(doc.createTextNode(text.slice(0, m.index)));
      const t = m[0];
      const node = doc.createElement(m[1] ? 'code' : m[2] ? 'strong' : m[3] ? 'em' : 'a');
      if (m[4]) {
        const [, label, href] = /^\[([^\]]*)\]\(([^)]+)\)$/.exec(t);
        if (/^https?:\/\//i.test(href)) node.setAttribute('href', href);
        node.textContent = label || href;
      } else node.textContent = m[2] ? t.slice(2, -2) : t.slice(1, -1);
      parent.append(node);
      text = text.slice(m.index + t.length);
    }
    if (text) parent.append(doc.createTextNode(text));
  }
  function render(doc, source) {
    const out = doc.createDocumentFragment();
    const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
    const add = (tag, text) => { const e = doc.createElement(tag); if (text !== undefined) inline(doc, e, text); out.append(e); return e; };
    for (let i = 0; i < lines.length; ) {
      const l = lines[i]; let m;
      if (!l.trim()) i++;
      else if (l.startsWith('```')) {
        const code = []; for (i++; i < lines.length && !lines[i].startsWith('```'); i++) code.push(lines[i]); i++;
        add('pre').textContent = code.join('\n');
      } else if ((m = /^(#{1,6})\s+(.*)$/.exec(l))) { add('h' + Math.min(m[1].length + 1, 6), m[2]); i++; }
      else if (/^\s*([-*]|\d+\.)\s+/.test(l)) {
        const list = add(/^\s*\d/.test(l) ? 'ol' : 'ul');
        for (; i < lines.length && (m = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(lines[i])); i++) { const li = doc.createElement('li'); inline(doc, li, m[1]); list.append(li); }
      } else if (l.startsWith('>')) { add('blockquote', l.replace(/^>\s?/, '')); i++; }
      else {
        const para = []; for (; i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|>|\s*([-*]|\d+\.)\s)/.test(lines[i]); i++) para.push(lines[i]);
        add('p', para.join(' '));
      }
    }
    return out;
  }
  root.renderMarkdown = render;
  if (typeof module !== 'undefined') module.exports = render;
})(typeof window !== 'undefined' ? window : globalThis);
