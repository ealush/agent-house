import type { CSSProperties } from 'react';

/** So many colors there are, by a project's name (projectTones.ts). */
const COLORS = 7;

/** Where a session is that's in no project (server/sessions.ts projectOf). */
const NONE = 'Home';

/** Which of them a project has, if it is one. FNV-1a: names that differ in their last letters only (orbit-web, orbit-api) are far apart. */
export function projectHue(project: string | null | undefined): number | null {
  if (!project || project === NONE) return null;
  let n = 0x811c9dc5;
  for (const c of project) n = Math.imul(n ^ c.codePointAt(0)!, 0x01000193) >>> 0;
  return (n >>> 15) % COLORS;
}

/** The color its name is written in: none for a session that's in no project. */
export function projectColor(project: string | null | undefined): CSSProperties | undefined {
  const hue = projectHue(project);
  return hue === null ? undefined : { color: `var(--project-${hue})` };
}
