// References may be ordinary prose, a draft's chips, or durable JSON from a pending operation.
// Match conservatively: a false positive keeps an extra file; a false negative loses someone's input.
export type UploadProtection = { content: unknown[]; all?: boolean; revision?: number };

export function uploadTexts(content: unknown[]): string[] {
  const out: string[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      out.push(value);
      if (/^\s*[\[{]/.test(value)) {
        try { visit(JSON.parse(value)); } catch {} // Prose that starts with a bracket is still inspected as prose.
      }
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  };
  content.forEach(visit);
  return out;
}

/** Paths and file URLs, including a URL query's escaped path. A directory candidate is also kept when it contains a referenced file. */
export function uploadMentioned(paths: string[], texts: string[]): boolean {
  return paths.some((path) => {
    const forms = [path, encodeURI(path), encodeURIComponent(path)];
    return texts.some((text) => forms.some((form) => text.includes(form)));
  });
}
