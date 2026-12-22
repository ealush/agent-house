// What a muted session raised for you, a question or a notice, is in the Inbox at once; your
// devices hear of it only once its supervisor has had its time with it, as with a prompt it
// waits on (supervision.ts shouldMuteAlert). They come due together when a team raises them
// together, so they're told as one alert, and one at most every few minutes: thirty workers
// never buzz a phone thirty times. What's held is each source's own, on disk: a restart loses none.

export type Alert = { title: string; body: string; tag: string; url: string };
export type HeldAlert = {
  /** The session it's from, and when it raised it (epoch seconds). */
  uid: string;
  since: number;
  what: 'question' | 'notice';
  alert: Alert;
  /** Takes it off what's held. False when it's been dealt with since: then there's nothing to say. */
  told: () => Promise<boolean>;
};

/** The least time between two alerts of what was held. */
export const HELD_SPACING_S = 120;

/** One alert for several: how many of each, and the first few by name. */
export function together(held: HeldAlert[]): Alert {
  if (held.length === 1) return held[0].alert;
  const n = (what: HeldAlert['what']) => held.filter((h) => h.what === what).length;
  const words = (k: number, one: string) => (k ? [`${k} ${one}${k === 1 ? '' : 's'}`] : []);
  const title = `${[...words(n('question'), 'question'), ...words(n('notice'), 'notice')].join(' and ')} from your agents`;
  return { title, body: held.slice(0, 3).map((h) => h.alert.title).join(' · ').slice(0, 180), tag: 'held', url: '/' };
}

export class HeldAlerts {
  private last = 0;
  private passing = false;
  private deps: { sources: Array<() => Promise<HeldAlert[]>>; muted: (uid: string, since: number) => boolean; alert: (a: Alert) => void; now?: () => number };

  constructor(deps: HeldAlerts['deps']) {
    this.deps = deps;
  }

  /** Tells you of what has come due, if anything has and the last time wasn't just now. */
  async pass(): Promise<void> {
    const now = this.deps.now?.() ?? Date.now() / 1000;
    if (this.passing || now - this.last < HELD_SPACING_S) return;
    this.passing = true;
    try {
      const due = (await Promise.all(this.deps.sources.map((s) => s()))).flat().filter((h) => !this.deps.muted(h.uid, h.since));
      const telling: HeldAlert[] = [];
      for (const h of due) if (await h.told()) telling.push(h);
      if (!telling.length) return;
      this.last = now;
      this.deps.alert(together(telling));
    } finally {
      this.passing = false;
    }
  }
}
