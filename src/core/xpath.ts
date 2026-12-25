// Own XPath subset for the response filter: /a/b, //b, *, [n], @attr, text(). No functions, nothing evaluated (FR-075).
interface El { name: string; attrs: Record<string, string>; kids: El[]; text: string; src: string }

function parse(xml: string): El {
  const root: El = { name: '', attrs: {}, kids: [], text: '', src: xml }; const stack: { el: El; from: number }[] = [{ el: root, from: 0 }];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>|([^<]+)/g;
  const dec = (s: string) => s.replace(/&(lt|gt|amp|quot|apos);/g, (_m, e) => ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" })[e as 'lt']);
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.el.text += m[1];
    else if (m[2]) { if (stack.length < 2 || top.el.name !== m[2]) throw new Error('the response is not well-formed XML'); top.el.src = xml.slice(top.from, re.lastIndex); stack.pop(); }
    else if (m[3]) {
      const attrs: Record<string, string> = {}; for (const a of m[4].matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) attrs[a[1]] = dec(a[2] ?? a[3] ?? '');
      const el: El = { name: m[3], attrs, kids: [], text: '', src: m[0] }; top.el.kids.push(el); if (!m[5]) stack.push({ el, from: m.index });
    } else if (m[6] !== undefined) top.el.text += dec(m[6]);
  }
  if (stack.length !== 1 || !root.kids.length) throw new Error('the response is not well-formed XML');
  return root;
}

export function xpath(xml: string, path: string): string[] {
  if (/[()]/.test(path.replace(/\/text\(\)$/, ''))) throw new Error('functions are not supported');
  const steps = [...path.matchAll(/(\/\/?)(text\(\)|@?[\w.:-]+|\*)(?:\[(\d+)\])?/g)];
  if (!steps.length || steps.map((s) => s[0]).join('') !== path) throw new Error(`bad XPath "${path}"`);
  let nodes: El[] = [parse(xml)];
  const below = (e: El): El[] => [e, ...e.kids.flatMap(below)];
  for (let i = 0; i < steps.length; i++) {
    const [, axis, name, at] = steps[i];
    const from = axis === '//' ? nodes.flatMap(below) : nodes;
    if (name.startsWith('@') || name === 'text()') {
      if (i !== steps.length - 1) throw new Error(`${name} must be the last step`);
      return from.flatMap((e) => (name === 'text()' ? (e.text ? [e.text] : []) : name.slice(1) in e.attrs ? [e.attrs[name.slice(1)]] : []));
    }
    nodes = [...new Set(from.flatMap((e) => { const hit = e.kids.filter((k) => name === '*' || k.name === name); return at ? hit.slice(+at - 1, +at) : hit; }))];
  }
  return nodes.map((e) => e.src);
}
