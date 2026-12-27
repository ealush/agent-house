// Which of a terminal's rows are in sight while a request's card covers its lower part, in whole rows: the app's
// TerminalLook. The card lies over the terminal and takes no row from it: the host reads the request off that window, and
// a card with a yes, two rows taller than one without, took the rows the request needed, lost its yes and gave them back,
// without end.
export class TerminalLook {
  /** How many rows stand clear of the card; null without one. */
  #clear: number | null = null;
  /** Where the last words, or the cursor, end. */
  #end = 0;
  #dragged: number | null = null;

  stand(clear: number | null, end: number) {
    this.#clear = clear;
    this.#end = end;
    if (clear === null) this.#dragged = null;
  }

  /** Raised so far that the last words stand just over the card. */
  get #furthest() {
    return this.#clear === null ? 0 : Math.max(0, this.#end - Math.max(0, this.#clear));
  }

  /** How many rows are out of sight at the top. */
  get up() {
    return Math.min(this.#dragged ?? this.#furthest, this.#furthest);
  }

  /** Back to the last words: you typed. */
  settle() {
    this.#dragged = null;
  }

  /** Whether there's more here that way. */
  goes(rows: number): boolean {
    return rows > 0 ? this.up > 0 : this.up < this.#furthest;
  }

  /** Scrolled by so many rows (up, to what's above, is more than 0): the rows here come into sight first, and what's left over is the host's, to scroll its history by. */
  drag(rows: number): number {
    const from = this.up;
    const to = Math.min(Math.max(0, from - rows), this.#furthest);
    this.#dragged = to < this.#furthest ? to : null;
    return rows - (from - to);
  }
}

/** Where a terminal's own rows end: tmux fills what a smaller window leaves of a larger screen with dots, under an edge. */
export function rowsEnd(rows: number, row: (at: number) => string): number {
  let end = rows;
  if (/^·+$/.test(row(end - 1))) {
    while (end > 0 && /^·+$/.test(row(end - 1))) end--;
    if (end > 0 && /^─+┘?·*$/.test(row(end - 1))) end--;
  }
  // A narrower window has its edge, and the dots, on the right of every row, blank ones too.
  while (end > 0 && !row(end - 1).replace(/\s*│·+$/, '')) end--;
  return end;
}

/** Heights, in px. `kept`: what a request's card says from its first word on to its last, without its command; `one` and `all`: its first answer and all of them, each from under what it says. */
export type CardParts = { room: number; rows: number; heading: number; kept: number; one: number; all: number; line: number; words: number; open: boolean };

/**
 * A card over a terminal in the room there is: how high its command may be, and how much of the terminal stays free over
 * it; null where a yes can't stand under the command's beginning, so none is offered. What gives way, in this order: the
 * command, to two lines; its heading; the terminal's last rows. Then the answers scroll, under the command. Opened, the
 * command takes all but the first answer's room.
 */
export function cardRoom({ room, rows, heading, kept, one, all, line, words, open }: CardParts): { command: number; free: number } | null {
  const least = Math.min(words, 2 * line);
  if (room < kept + least + one) return null;
  const command = open ? room - kept - one : Math.max(least, room - rows - heading - kept - all);
  return { command, free: Math.min(rows, Math.max(0, room - kept - Math.min(command, words) - all)) };
}
