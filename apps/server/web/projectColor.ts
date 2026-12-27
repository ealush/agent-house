import type { CSSProperties } from 'react';

/** So many colors a project's name can have (tokens.css; fitted to a palette by projectTones.ts). */
const COLORS = 7;

/** Which of them a project has. FNV-1a: names that differ in their last letters only (orbit-web, orbit-api) are far apart. */
export function projectHue(project: string): number {
  let n = 0x811c9dc5;
  for (const c of project) n = Math.imul(n ^ c.codePointAt(0)!, 0x01000193) >>> 0;
  return (n >>> 15) % COLORS;
}

/** The color a project's name is written in: none for a session that's in no project. */
export const projectColor = (project: string | null | undefined): CSSProperties | undefined => (project ? { color: `var(--project-${projectHue(project)})` } : undefined);
