export const INTROSPECTION = 'query IntrospectionQuery { __schema { queryType { name } mutationType { name } types { kind name fields { name args { name type { ...T } } type { ...T } } inputFields { name type { ...T } } enumValues { name } } } } fragment T on __Type { kind name ofType { kind name ofType { kind name ofType { kind name } } } }';
interface TypeRef { kind: string; name?: string; ofType?: TypeRef }
interface GType { kind: string; name: string; fields?: { name: string; args?: { name: string; type: TypeRef }[]; type: TypeRef }[]; inputFields?: { name: string; type: TypeRef }[]; enumValues?: { name: string }[] }
export interface Schema { query: string; mutation?: string; types: Map<string, GType> }
export const baseName = (t: TypeRef): string | undefined => (t.name ?? (t.ofType ? baseName(t.ofType) : undefined));
export function parseIntrospection(json: string): Schema {
  const j = JSON.parse(json); const s = j.data?.__schema ?? j.__schema; if (!s) throw new Error(j.errors?.[0]?.message ?? 'no __schema in the response (is introspection enabled?)');
  return { query: s.queryType.name, mutation: s.mutationType?.name, types: new Map((s.types as GType[]).map((t) => [t.name, t])) };
}
// Completion: field names valid at the cursor, found by walking the braces of the query text.
export function completeFields(schema: Schema, text: string, offset: number): string[] {
  const before = text.slice(0, offset); const stack: string[] = []; const re = /(?:([A-Za-z_]\w*)\s*)?(?:\([^)]*\)\s*)?\{|\}/g; let m: RegExpExecArray | null;
  while ((m = re.exec(before))) { if (m[0] === '}') stack.pop(); else { stack.push(m[1] ?? ''); } }
  if (!stack.length) return [];
  let type = /^\s*mutation/.test(text) && schema.mutation ? schema.mutation : schema.query; const path = stack.slice(1);
  for (const f of path) { const field = schema.types.get(type)?.fields?.find((x) => x.name === f); const b = field && baseName(field.type); if (!b) return []; type = b; }
  return (schema.types.get(type)?.fields ?? []).map((f) => f.name);
}
export function describeSchema(schema: Schema): { type: string; fields: string[] }[] { return [...schema.types.values()].filter((t) => !t.name.startsWith('__') && t.fields?.length).map((t) => ({ type: t.name, fields: t.fields!.map((f) => f.name) })); }
// What the editor offers at the cursor: fields of the current type that match the word being typed.
export function suggestFields(schema: Schema, query: string, offset: number): { from: number; items: string[] } {
  const prefix = /[A-Za-z_]\w*$/.exec(query.slice(0, offset))?.[0] ?? '';
  return { from: offset - prefix.length, items: completeFields(schema, query, offset - prefix.length).filter((f) => f.toLowerCase().startsWith(prefix.toLowerCase()) && f !== prefix) };
}
