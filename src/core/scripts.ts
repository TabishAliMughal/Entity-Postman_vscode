import type { Scripts } from './types';

// Project, folder and request scripts of one phase run in that order, each seeing what the previous one set (FR-097).
export function scriptChain(phase: 'preRequest' | 'postResponse', levels: (object | undefined)[]): string[] {
  return levels.flatMap((l) => { const s = (l as { scripts?: Scripts } | undefined)?.scripts; return s?.enabled && s[phase] ? [s[phase]!] : []; });
}
