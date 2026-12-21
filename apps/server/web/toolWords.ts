/** Only describe commands we can recognize in full. Never infer a test count or a result. */
export function testTarget(command: string): string | null {
  const match = /^(?:pnpm|npm|yarn|bun) (?:run )?test(?: ((?!-)[\w./-]+))?(?: --(?:filter|testNamePattern) ([\w./-]+))?(?: --runInBand)?$/.exec(command.trim());
  if (!match) return null;
  return [match[1], match[2]].filter(Boolean).join(' · ') || 'project';
}

export function toolDetail(value: unknown): string {
  if (typeof value !== 'string') return '';
  const line = value.trim().split('\n', 1)[0];
  if (/^(?:[\[{]|(?:await\s+)?[\w$.]+\s*\()/.test(line)) return '';
  return line;
}

export function toolDuration(ms: number) {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 10_000) return `${Number((ms / 1000).toFixed(1))}s`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ''}` : `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60) ? ` ${Math.floor((s % 3600) / 60)}m` : ''}`;
}
