import type { RequestFile } from './types';

export interface CatalogParam { name: string; in: string; type: string; required: boolean; description?: string; example?: unknown; enum?: unknown[] }
export interface CatalogRoute { method: string; path: string; name: string; params: CatalogParam[] }

// Typed check for one parameter value; returns an error message or undefined (FR-026).
export function checkParam(p: CatalogParam, value: string): string | undefined {
  if (value === '') return p.required ? `${p.name} is required` : undefined;
  if (p.enum?.length && !p.enum.map(String).includes(value)) return `${p.name} must be one of ${p.enum.join(', ')}`;
  if (p.type === 'integer' && !/^-?\d+$/.test(value)) return `${p.name} must be an integer`;
  if (p.type === 'number' && !(value.trim() !== '' && Number.isFinite(Number(value)))) return `${p.name} must be a number`;
  if (p.type === 'boolean' && !/^(true|false)$/.test(value)) return `${p.name} must be true or false`;
  return undefined;
}

export function requestFromRoute(route: CatalogRoute, values: Record<string, string>, baseVar = '{{base_url}}'): Partial<RequestFile> {
  let path = route.path; for (const p of route.params.filter((x) => x.in === 'path')) path = path.replace(`{${p.name}}`, encodeURIComponent(values[p.name] ?? `{{${p.name}}}`));
  const q = route.params.filter((x) => x.in === 'query' && values[x.name] !== undefined && values[x.name] !== '');
  const h = route.params.filter((x) => x.in === 'header' && values[x.name]);
  return { name: route.name, method: route.method, url: `${baseVar}${path}`, params: q.map((x) => ({ name: x.name, value: values[x.name], enabled: true })), headers: h.map((x) => ({ name: x.name, value: values[x.name], enabled: true })) } as Partial<RequestFile>;
}
