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
