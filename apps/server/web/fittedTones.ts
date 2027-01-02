import { projectTones } from './projectTones.ts';
import { groupTones, readingTones } from './readingTones.ts';
import { accentTones } from './accentTones.ts';

/** All that's worked out from a palette alone, loaded once one is worn (theme.ts): what reads on its grounds, the Inbox's rows and the projects' names among it. */
export const fittedTones = (vars: Record<string, string>): Record<string, string> => ({ ...readingTones(vars), ...groupTones(vars), ...projectTones(vars), ...accentTones(vars) });
