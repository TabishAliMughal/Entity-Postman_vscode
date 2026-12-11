export type Position = 'left' | 'right' | 'top' | 'bottom';
export interface Layout { response: Position; size: number } // size = response share in percent
export const DEFAULT_LAYOUT: Layout = { response: 'right', size: 50 };
export const NARROW_PX = 700;
export const clampSize = (n: number) => Math.min(80, Math.max(20, Math.round(n)));
export function effective(l: Layout, widthPx: number): Position {
  if (widthPx >= NARROW_PX) return l.response;
  return l.response === 'left' ? 'top' : l.response === 'right' ? 'bottom' : l.response;
}
export const stepSize = (l: Layout, dir: 1 | -1, stepPx: number, totalPx: number): Layout => ({ ...l, size: clampSize(l.size + (dir * stepPx * 100) / totalPx) });
export function sanitize(v: unknown): Layout {
  const o = (v ?? {}) as Partial<Layout>;
  return { response: (['left', 'right', 'top', 'bottom'] as const).includes(o.response as Position) ? (o.response as Position) : 'right', size: clampSize(typeof o.size === 'number' ? o.size : 50) };
}
