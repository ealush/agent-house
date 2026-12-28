/** Answers of a word or two, all of them: they share a line in the Inbox where there's room. A longer one has a line of its own, and so has the Yes over it. */
export const brief = (labels: string[]): string => (labels.every((l) => l.trim().split(/\s+/).length < 3) ? 'brief' : '');
