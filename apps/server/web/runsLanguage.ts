const LANGUAGES = new Set(['sh', 'bash', 'zsh', 'fish', 'ksh', 'nu', 'shell', 'console', 'terminal', 'shellsession', 'shell-session']);

/** A block in no language, or in a shell's, is something to run; TypeScript or JSON isn't. */
export function runsLanguage(language: string | null | undefined): boolean {
  const l = (language ?? '').trim().toLowerCase();
  return !l || LANGUAGES.has(l);
}
