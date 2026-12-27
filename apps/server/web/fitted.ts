import { projectTones } from './projectTones.ts';
import { readingTones } from './readingTones.ts';

/** What a palette's own colors don't give, worked out so that words read on it. A part of its own: only who wears a palette needs it (theme.ts). */
export const fittedTones = (vars: Record<string, string>): Record<string, string> => ({ ...readingTones(vars), ...projectTones(vars) });
