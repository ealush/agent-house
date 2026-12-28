import { useEffect, useRef, useState, type RefObject } from 'react';
import { bring } from './askGuard.ts';
import { ApiError, CLIENT_ID, deviceName, hostApi, type Draft, type HostApi } from './api.ts';
import { SENDER_UNKNOWN } from './senderUnknown.ts';
import type { DraftPart } from './snippets.ts';
import { endWas, giveWas, sentSince, takeBack, takeWas } from './outbox.ts';
import { dropWords, goesOn, holds, keepOther, keepWords, onCleared, onClosed, stopsIn, takeOver, wordsOf, type Words } from './words.ts';

/** One press sends them as yours. */
export const NAMELESS = `${SENDER_UNKNOWN} · read it before you send`;
/**
 * Whose words the box was given, when they aren't this device's own: said by the host, never by who
 * wrote them. A host from before that says only a device's name.
 */
export function draftLine(d: Draft): string | null {
  if (!d.by) return d.device !== deviceName() ? `Continued from ${d.device}` : null;
  if (d.by.kind === 'you') return d.by.here ? null : `Continued from ${d.device}`;
  return NAMELESS;
}

/** Per session: the text the host has, as far as we know (saved there, or loaded from it). */
const synced = new Map<string, string>();

const SAVE_AFTER_MS = 700;

type Save = { client: HostApi; target: string; text: string; parts?: DraftPart[]; /** When it was written. */ at: number; /** Kept from another page load, or not taken the first time: it may have gone somewhere since. */ again?: boolean };

/**
 * Sessions whose draft on the host this page has read, or written, since it last couldn't reach it. For
 * any other, the host's is read before it's written over: another device may have left words there.
 */
const looked = new Set<string>();
/** When the host's draft was written, by its own clock: the last one this page read or saved, and the one the state has (`WindowView.draft`). */
const seenAt = new Map<string, number>();
const stateAt = new Map<string, number>();
/** Which draft the host had then (its `at`; null: none). A save says it's written over that one: with another there by then, the host refuses it. */
const had = new Map<string, number | null>();
/** Another device wrote one since. */
const newer = (target: string) => (stateAt.get(target) ?? 0) > (seenAt.get(target) ?? 0);
/** Asks the host for it. Seen then is what the state had when it was asked: one written while the answer was on its way is still to be read. */
async function read(client: HostApi, target: string): Promise<{ d: Draft | null; saw: () => void }> {
  const asked = stateAt.get(target) ?? 0;
  const d = await client.draft(target);
  return { d, saw: () => void (seenAt.set(target, Math.max(d?.at ?? 0, asked)), had.set(target, d?.at ?? null)) };
}
/** What this page last saved there: the words, and how many of their box's parts went with them. */
const wrote = new Map<string, { text: string; parts: number }>();
/** By session: the windows whose drafts are earlier copies of the words this page has there: itself, once it saved some, or the closed one they came from. */
const ours = new Map<string, Set<string>>();
const earlier = (target: string, d: Draft) => !!ours.get(target)?.has(d.client);
/** Words a closed window left, not in their box yet. */
const left = new Set<Words>();
const isLeft = (base: string, target: string) => {
  const w = wordsOf('draft', base, target);
  return !!w && left.has(w);
};
/** The boxes on the page, by session. */
type OpenBox = { text: () => string; parts: () => DraftPart[] | undefined; writing: () => boolean; show: (text: string, parts?: DraftPart[], line?: string | null) => void; meets: (w: Words) => string | null; bring: () => void };
const open = new Map<string, OpenBox>();
/** What the host has for a box that was closed when this page saved it there, or found it: in it when it opens. */
const theirs = new Map<string, Draft>();
const wait = (target: string, d: Draft, at: number) => (theirs.set(target, d), writtenAt.set(target, at));
/** Sessions written to on this page since the host's copy last filled their box. */
const typed = new Set<string>();
/** When the words in a box were written, where that isn't when its host's draft was. */
const writtenAt = new Map<string, number>();
/** This device lets go of a draft, unless it was typed on since. */
const letGo = (base: string, target: string, text: string) => wordsOf('draft', base, target)?.text === text && dropWords('draft', base, target);

/**
 * Both this device and the host may have words for a box: whose are in it, and whose are kept beside it.
 * Never swapped under your hands: with the caret in it, what you're writing stays; else the newer. An emptied one takes
 * theirs in: emptying it was about the words it showed. Words the host has no name for never take the place of yours.
 * Nothing is kept twice: words the other has all of just go. Pure.
 */
export function meet(mine: { text: string; at: number }, d: Pick<Draft, 'text' | 'at' | 'by'> | null, o: { known: string; typing: boolean }): { box: 'mine' | 'host' | 'same'; other?: 'mine' | 'host' } {
  if (!d || d.text === o.known) return { box: 'mine' };
  if (d.text === mine.text) return { box: 'same' };
  const box = mine.text.trim() && (o.typing || mine.at >= d.at || d.by?.kind === 'unknown') ? 'mine' : 'host';
  const [won, lost] = box === 'mine' ? [mine.text, d.text] : [d.text, mine.text];
  return holds(won, lost) ? { box } : { box, other: box === 'mine' ? 'host' : 'mine' };
}

/** `meet`, done: what lost is beside the box, what won is in it. 'mine' is still to be saved. */
function settle(client: HostApi, target: string, mine: Omit<Save, 'client' | 'target'>, d: Draft | null): 'mine' | 'host' | 'same' {
  theirs.delete(target);
  const box = open.get(target);
  // What's in the box by now meets it, not only what the last save had: a quote or a dictated word came since.
  if (box && box.text() !== mine.text) mine = { ...mine, text: box.text(), parts: box.parts(), at: wordsOf('draft', client.base, target)?.at ?? Date.now() };
  // An earlier copy of these same words, saved by the window that wrote them.
  const known = d && earlier(target, d) ? d.text : (synced.get(target) ?? '');
  // Words this page saved for a closed box are as old as they were, not as their save.
  if (d?.client === CLIENT_ID) d = { ...d, at: writtenAt.get(target) ?? d.at };
  const v = meet(mine, d, { known, typing: typed.has(target) && !!box?.writing() });
  const at = { kind: 'draft' as const, base: client.base, uid: target };
  if (v.other === 'host') keepOther({ ...at, text: d!.text, parts: d!.parts, at: d!.at, ...(d!.by?.kind === 'unknown' ? { unknown: true } : { from: draftLine(d!) ? d!.device : undefined }) });
  if (v.other === 'mine') keepOther({ ...at, text: mine.text, parts: mine.parts, at: mine.at, was: takeWas(client.base, target) });
  synced.set(target, d?.text ?? '');
  if (v.box !== 'mine') letGo(client.base, target, mine.text);
  if (v.box === 'host' && box) box.show(d!.text, d!.parts, draftLine(d!));
  if (v.box !== 'mine' && !box) wait(target, d!, d!.at);
  return v.box;
}

/**
 * Per session: the newest text to save that the host hasn't confirmed yet. Until it has, the
 * box counts as typed in (`synced` is still the old text), so the host's copy never replaces
 * it; a failed save stays here and is tried again.
 */
const unsaved = new Map<string, Save>();
const saving = new Set<string>();
const retries = new Map<string, { timer: ReturnType<typeof setTimeout>; delay: number }>();

/** Saves one at a time per session, in order, the newest text last; a failed one waits for a retry. */
function save(next: Save) {
  unsaved.set(next.target, next);
  if (saving.has(next.target)) return; // the save under way sends the newest after it
  const retry = retries.get(next.target);
  if (retry) clearTimeout(retry.timer);
  saving.add(next.target);
  void (async () => {
    try {
      for (let s = unsaved.get(next.target); s; s = unsaved.get(next.target)) {
        try {
          if (!looked.has(s.target) || newer(s.target)) {
            const { d, saw } = await read(s.client, s.target);
            looked.add(s.target);
            saw();
            // Typed on meanwhile: the newest is what meets it.
            const now = unsaved.get(s.target) ?? s;
            const sent = !d && now.again && now.text.trim() ? await sentSince(s.client, s.target, { ...now, on: wordsOf('draft', s.client.base, s.target)?.on }) : null;
            if (sent) {
              // Its save arrived after all, and another device or tab sent it from there. Where that can't be told from
              // the same written twice, it's not in the box, and not gone.
              if (sent === 'unsure') keepOther({ kind: 'draft', base: s.client.base, uid: s.target, text: now.text, parts: now.parts, at: now.at, was: takeWas(s.client.base, s.target) });
              synced.set(s.target, '');
              letGo(s.client.base, s.target, now.text);
              const box = open.get(s.target);
              if (box?.text() === now.text) box.show('');
            }
            if (sent || settle(s.client, s.target, now, d) !== 'mine') {
              if (unsaved.get(s.target) === now) unsaved.delete(s.target);
              continue;
            }
            if (now !== s || newer(s.target)) continue;
          }
          ours.set(s.target, (ours.get(s.target) ?? new Set()).add(CLIENT_ID));
          const kept = (await s.client.saveDraft(s.target, s.text, s.parts, had.get(s.target))).draft;
          had.set(s.target, kept?.at ?? null);
          wrote.set(s.target, { text: s.text, parts: s.parts?.length ?? 0 });
          if (kept) {
            seenAt.set(s.target, kept.at);
            // Never in its box yet, and let go of here in a moment: in it when it opens. Newer ones that came meanwhile go in themselves.
            if (!open.has(s.target) && isLeft(s.client.base, s.target) && wordsOf('draft', s.client.base, s.target)?.text === s.text) wait(s.target, kept, s.at);
          }
        } catch (e) {
          looked.delete(s.target);
          // Another device's is there, that this page hasn't seen: nothing was written. Read, it meets what's here.
          if (e instanceof ApiError && e.code === 'draft_newer') continue;
          s.again = true;
          // The host refused it (gone, too long): trying again won't change that. The box keeps it, and this device.
          if (e instanceof ApiError && e.status < 500 && e.status !== 408 && e.status !== 429) {
            if (unsaved.get(s.target) === s) unsaved.delete(s.target);
            continue;
          }
          // Unreachable: again in a while (sooner when the device is back online or in front).
          const delay = Math.min(30_000, (retries.get(s.target)?.delay ?? 1000) * 2);
          retries.set(s.target, { delay, timer: setTimeout(() => retrySaves(s!.target), delay) });
          return;
        }
        retries.delete(s.target);
        synced.set(s.target, s.text);
        if (unsaved.get(s.target) === s) unsaved.delete(s.target);
        letGo(s.client.base, s.target, s.text);
      }
    } finally {
      saving.delete(next.target);
    }
  })();
}

/**
 * Words for a session's box, from somewhere else (a message that couldn't go): kept here and on the host,
 * and in the box as it opens. Where you've begun others there, on a line over it. False where the box is open: it takes them itself.
 */
export function leaveDraft(client: HostApi, target: string, text: string, parts?: DraftPart[], was?: Words[]): boolean {
  if (open.has(target)) return false;
  if ((wordsOf('draft', client.base, target)?.text ?? theirs.get(target)?.text ?? synced.get(target) ?? '').trim()) {
    keepOther({ kind: 'draft', base: client.base, uid: target, text, parts, was });
    return true;
  }
  const w = keepWords({ kind: 'draft', base: client.base, uid: target, text, parts, over: synced.get(target) ?? '' });
  left.add(w);
  giveWas(client.base, target, was);
  save({ client, target, text, parts, at: w.at });
  return true;
}

/** A queued message taken out to edit (`editQueued`): in its box, or for it as it opens, and let go of once it's kept there. */
export function toBox(w: Words, again = false) {
  const [before, box] = [(w.data as { before?: string } | undefined)?.before, open.get(w.uid)];
  // `again`: the page before this one may have put it there.
  const there = again && !!box && holds(box.text(), w.text);
  const kept = () => dropWords('edit', w.base, w.uid, w.id);
  if (there || leaveDraft(hostApi(w.base), w.uid, w.text)) return kept();
  if (window.dispatchEvent(new CustomEvent('ah:compose', { cancelable: true, detail: { uid: w.uid, text: w.text, before } }))) keepOther({ kind: 'draft', base: w.base, uid: w.uid, text: w.text });
  // Drawn, it's kept as the box's own (`useDraftSync`).
  else return void setTimeout(kept, 1000);
  kept();
}

/** Tries the failed saves again: one session's, or every one. */
function retrySaves(target?: string) {
  for (const s of [...unsaved.values()]) if (!target || s.target === target) save(s);
}

if (typeof window !== 'undefined') window.addEventListener('online', () => retrySaves());
// Signed out: nothing of it is saved later, by whoever signs in next.
onCleared(() => {
  unsaved.clear();
  synced.clear();
  looked.clear();
  seenAt.clear();
  stateAt.clear();
  had.clear();
  wrote.clear();
  left.clear();
  typed.clear();
  theirs.clear();
  ours.clear();
  writtenAt.clear();
});

/** Words this page didn't write, for a box: in it if it's open. False where what's there stays, and they're over it. */
function arrive(w: Words): boolean {
  const box = open.get(w.uid);
  const known = box ? box.meets(w) : (w.over ?? '');
  // They meet what waited for the box on the host.
  if (!box) theirs.delete(w.uid);
  if (known === null) return false;
  // From here on they're this page's there. What it saved before isn't a copy of them.
  ours.set(w.uid, new Set([w.by]));
  left.add(w);
  synced.set(w.uid, known);
  looked.delete(w.uid);
  box?.bring();
  return true;
}

/**
 * What closed windows left on this device (words.ts), back where it was: a draft in its box and on the host,
 * its session open or not; a message that was on its way, looked for (outbox.ts). From the page's start, and
 * each time it's in front again: a tab may have closed meanwhile.
 */
export async function bringBack() {
  // A closed window's words are yours from your first key in their box, or your caret there; until then a newer one's go before them.
  const got = await takeOver((w) => w.kind === 'draft' && !typed.has(w.uid) && !open.get(w.uid)?.writing());
  for (const w of got) if (w.kind === 'send') takeBack(w, (draft) => got.push(draft), !open.has(w.uid));
  for (const w of got) {
    // Where that can't be loaded it isn't known: in its box, as where the host can't tell.
    if (w.kind === 'edit') void import('./editQueued.ts').then((m) => void m.settleEdit(w, (w) => toBox(w, true)), () => toBox(w, true));
  }
  for (const w of got) {
    if (w.kind !== 'draft') continue;
    if (arrive(w) && !open.has(w.uid)) save({ client: hostApi(w.base), target: w.uid, text: w.text, parts: w.parts, at: w.at, again: true });
  }
}

// One in the background looks when it's in front again: the window you're in comes first.
onClosed(() => void (document.visibilityState === 'visible' && bringBack()));

/**
 * Boxes the page put in focus itself (a session opening on a desktop), not the person: a draft
 * from the host may still fill one. Its first key, tap or word, or focus leaving it, makes it theirs.
 */
const offered = new WeakSet<HTMLElement>();

/** Focuses a box for the person, who hasn't touched it yet (see `offered`). */
export function offerFocus(el: HTMLElement | null | undefined, options?: FocusOptions) {
  if (!el) return;
  const theirs = document.activeElement === el && !offered.has(el);
  if (document.activeElement !== el) bring(el);
  el.focus(options);
  if (!theirs && document.activeElement === el) offered.add(el);
}

/** Every open box's save that's still waiting for typing to stop. */
const flushes = new Set<() => void>();

/**
 * Before the page goes away (a reload for a new build): every box's text sent to the host now,
 * and each save under way waited for. True once the host has all of it; false if a save failed
 * or `ms` passed, and the page should stay.
 */
export async function settleDrafts(ms = 5000): Promise<boolean> {
  for (const flush of flushes) flush();
  const until = Date.now() + ms;
  while (saving.size && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  return !saving.size && !unsaved.size;
}

/**
 * Keeps a composer's unsent text on the host (server/drafts.ts), so a message
 * started on one device is there on the next, and survives a reload. The
 * host's copy only fills a box nobody has typed in since the last sync: what
 * you are typing here always wins. Returns the device a draft came from (for
 * a quiet "from iPhone" note) and `saveNow` for moments that can't wait.
 *
 * `field`, the box: the host's copy never lands while you're in it (focused by you, a selection
 * in it) or once you've typed, tapped or pressed a key in it since it was asked for. Landing
 * between a selection and the typing that replaces it, it took the selection away, and the words
 * went on after it ("Held:Cancelled:").
 *
 * Every change is on this device first, in the step that made it (words.ts), and until the host has it.
 * `lost`: the files named in the text that aren't uploaded: gone with the page, so said when it comes back.
 * `on`: the machine the session runs on. `there`: when the draft the state shows for it was written.
 * `conv`: its conversation, by which a relaunched session's words are found again. Only a running session's box says
 * it: an ended one, the old id's page after a relaunch, takes nothing.
 */
export function useDraftSync(client: HostApi, target: string, text: string, setText: (t: string, parts?: DraftPart[], lost?: string[]) => void, parts?: DraftPart[], field?: RefObject<HTMLTextAreaElement | null>, lost?: string[], on?: string, there?: number, conv?: string) {
  const [from, setFrom] = useState<string | null>(null);
  const whose = useRef(from);
  whose.current = from;
  // Each key, tap, word or selection in the box: a pull asked for before one of them doesn't land.
  const acts = useRef(0);
  useEffect(() => {
    const el = field?.current;
    if (!el) return;
    const act = () => {
      acts.current++;
      offered.delete(el);
    };
    // Focus moved to something else (not the window put away): it comes back as the person's.
    const left = () => setTimeout(() => document.activeElement !== el && offered.delete(el));
    const kinds = ['pointerdown', 'keydown', 'input', 'select', 'compositionstart'] as const;
    for (const k of kinds) el.addEventListener(k, act);
    el.addEventListener('blur', left);
    return () => {
      for (const k of kinds) el.removeEventListener(k, act);
      el.removeEventListener('blur', left);
    };
  }, [field]);
  /** You're in the box: focused there yourself, or with words selected. */
  const inBox = () => {
    const el = field?.current;
    return !!el && document.activeElement === el && (!offered.has(el) || el.selectionStart !== el.selectionEnd);
  };
  const pending = useRef<Save | null>(null);
  const textRef = useRef(text);
  textRef.current = text;
  // The session whose words this box has had. Empty before that, it isn't because you emptied it: it never saves so.
  const filled = useRef<string | null>(null);
  if (text) filled.current = target;
  // A box's chips go with its text (they're in it too, first), for a host that keeps them.
  const partsRef = useRef(parts);
  partsRef.current = parts;
  useEffect(() => void (there && stateAt.set(target, there)), [target, there]);
  const put = useRef(setText);
  put.current = setText;
  /** Words from a closed window put in the box: until they're drawn, and whose time they keep. */
  const brought = useRef<{ before: string; text: string; at: number; acts: number } | null>(null);

  const flush = () => {
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    save(p);
  };
  useEffect(() => {
    flushes.add(flush);
    return () => void flushes.delete(flush);
  }, []);

  // Relaunched, it goes on under a new id: what was kept for the old one is this box's.
  useEffect(() => {
    if (!conv) return;
    for (const { w, was } of goesOn(client.base, target, conv)) {
      if (w.kind !== 'draft' || w.other) continue;
      unsaved.delete(was);
      arrive(w);
    }
    return () => stopsIn(client.base, target, conv);
  }, [client, target, conv]);

  // The box, for words that come for it: from a closed window, or the host's where they win.
  useEffect(() => {
    const box: OpenBox = {
      text: () => brought.current?.text ?? textRef.current,
      parts: () => partsRef.current,
      writing: inBox,
      show: (t, p, line) => {
        pending.current = null;
        brought.current = null;
        typed.delete(target);
        writtenAt.delete(target);
        put.current(t, p);
        setFrom(line ?? null);
      },
      // Never swapped for others while they're yours and not sent: a closed window's words can come late, when yours
      // are on the host and no longer kept here. Else the newer is in it. The other is over it. Says what the host's
      // copy is known to be where the late ones go in; null where what's there stays.
      meets: (w) => {
        const here = brought.current?.text ?? textRef.current;
        const mine = typed.has(target);
        if (!here.trim() || (here === w.over && !mine)) return w.over ?? '';
        const known = synced.get(target) ?? '';
        if (here === w.text) return known;
        const at = writtenAt.get(target) ?? seenAt.get(target) ?? 0;
        const box = { kind: 'draft' as const, base: client.base, uid: target };
        // Nor do words nobody can name keep yours out of it.
        const unknown = !mine && whose.current === NAMELESS;
        if (!mine && !inBox() && (unknown || at < w.at)) {
          if (!holds(w.text, here)) keepOther({ ...box, text: here, parts: partsRef.current, at, was: takeWas(client.base, target), ...(unknown ? { unknown } : {}) });
          return known;
        }
        dropWords('draft', client.base, target);
        if (!holds(here, w.text)) keepOther({ ...box, text: w.text, parts: w.parts, at: w.at, lost: w.lost });
        return null;
      },
      bring: () => {
        const d = theirs.get(target);
        if (d) {
          theirs.delete(target);
          const at = writtenAt.get(target);
          if (d.text !== textRef.current) box.show(d.text, d.parts, draftLine(d));
          return void (at && writtenAt.set(target, at));
        }
        const w = wordsOf('draft', client.base, target);
        if (!w || !left.delete(w)) return;
        const here = textRef.current;
        if (here !== w.text) {
          const b = { before: here, text: w.text, at: w.at, acts: acts.current };
          brought.current = b;
          writtenAt.set(target, w.at);
          put.current(w.text, w.parts, w.lost);
          // Nothing to draw after all (only a file that's gone was in it).
          setTimeout(() => brought.current === b && (brought.current = null), 1000);
        }
        save({ client, target, text: w.text, parts: w.parts, at: w.at, again: true });
      },
    };
    open.set(target, box);
    if (!textRef.current && !theirs.has(target)) {
      // It opens empty. Words kept here go in it; else it has none of the host's, whoever wrote those.
      const w = wordsOf('draft', client.base, target);
      if (w?.text) left.add(w);
      else if (!w) for (const m of [synced, ours]) m.delete(target);
    }
    // Once the box has taken what this page remembers of the session (Composer), which would write over it.
    queueMicrotask(() => open.get(target) === box && box.bring());
    return () => {
      if (open.get(target) === box) open.delete(target);
    };
  }, [client, target]);

  // Pull: on open, and whenever this device comes back to the foreground.
  useEffect(() => {
    let live = true;
    setFrom(null);
    const pull = () => {
      const since = acts.current;
      // Until it's answered, a save reads for itself: what this page knew may be from an earlier visit.
      looked.delete(target);
      return read(client, target)
        .then(({ d, saw }) => {
          // A save under way looks for itself.
          if (!live || brought.current || isLeft(client.base, target) || theirs.has(target) || saving.has(target)) return;
          saw();
          const here = textRef.current;
          if (pending.current || unsaved.has(target) || here !== (synced.get(target) ?? '')) {
            looked.add(target);
            const mine = { text: here, parts: partsRef.current, at: wordsOf('draft', client.base, target)?.at ?? Date.now() };
            if (settle(client, target, mine, d) !== 'mine') {
              pending.current = null;
              unsaved.delete(target);
            }
            return;
          }
          // You're in the box: the host's words don't land in it. They're read again before yours go over them.
          if (acts.current !== since || inBox()) return void (d && !earlier(target, d) && d.text !== here ? looked.delete(target) : looked.add(target));
          looked.add(target);
          // No draft there means it was sent or cleared elsewhere: an untouched box follows.
          const there = !d ? '' : d.client === CLIENT_ID && earlier(target, d) ? null : d.text;
          // And what the words in it were, with them.
          if (there === '') endWas(client.base, target);
          // The box still has them from before, as on coming back to the session: whose they are is said all the same.
          if (there === here && d) setFrom(draftLine(d));
          if (there === null || there === here) return;
          // Written over by nobody the host can name: yours stay, and are the draft again, those beside them.
          if (d?.by?.kind === 'unknown' && here.trim() && whose.current !== NAMELESS) {
            const w = keepWords({ kind: 'draft', base: client.base, uid: target, text: here, parts: partsRef.current, over: there });
            if (settle(client, target, w, d) === 'mine') save({ client, target, text: here, parts: partsRef.current, at: w.at });
            return;
          }
          // Written over from another device by something else altogether: yours is kept beside it.
          if (there && typed.has(target) && !holds(there, here)) keepOther({ kind: 'draft', base: client.base, uid: target, text: here, parts: partsRef.current, was: takeWas(client.base, target) });
          synced.set(target, there);
          typed.delete(target);
          writtenAt.delete(target);
          setText(there, d?.parts);
          setFrom(d ? draftLine(d) : null);
        })
        .catch(() => {});
    };
    void pull();
    const onShow = () => {
      if (document.visibilityState !== 'visible') return flush(); // Put down here, picked up elsewhere: save what was typed.
      // Back in front: what the host couldn't take yet goes first, and wins over its copy.
      retrySaves(target);
      void pull();
    };
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('focus', onShow);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('focus', onShow);
      flush();
    };
  }, [client, target]);

  // Push: on this device at once, to the host shortly after typing stops.
  useEffect(() => {
    // A closed window's words are about to be in it (`bring`): it isn't empty because you emptied it.
    if (isLeft(client.base, target) || theirs.has(target) || (!text && filled.current !== target)) return;
    const b = brought.current;
    if (b) {
      // Not drawn yet: what's in the box is still what was there before.
      if (text === b.before) return;
      brought.current = null;
      if (text === b.text) return; // its save is on its way (`bring`)
    }
    const known = synced.get(target) ?? '';
    // Typed back to what the host has, over a save it never took: that one must not land later.
    if (text === known && !pending.current && !unsaved.has(target)) return dropWords('draft', client.base, target);
    if (text !== known) setFrom(null);
    // As the box writes what was brought (its chips, its files), it's as old as it was, and not typed.
    const asLeft = !!b && acts.current === b.acts;
    if (!asLeft) typed.add(target);
    const at = asLeft ? b.at : Date.now();
    writtenAt.set(target, at);
    pending.current = { client, target, text, parts: partsRef.current, at };
    keep(text, at, known);
    const t = setTimeout(flush, SAVE_AFTER_MS);
    return () => clearTimeout(t);
  }, [client, target, text]);

  // What reads a box's quotes loads after the first screen (quotesLater.ts): the words may have gone without their
  // parts by then, and don't change as those come. So they go again, with them, as old as they were.
  const count = parts?.length ?? 0;
  useEffect(() => {
    if (!count) return;
    const again = (was?: Save) => save({ client, target, text, parts: partsRef.current, at: was?.at ?? writtenAt.get(target) ?? Date.now(), again: was?.again });
    const [p, s, w] = [pending.current, unsaved.get(target), wrote.get(target)];
    if (p) return void (p.text === text && (p.parts = partsRef.current));
    if (s) return void (s.text === text && (s.parts?.length ?? 0) < count && again(s));
    if (w?.text !== text || w.parts >= count) return;
    // Only over the same words, still there: sent or cleared elsewhere meanwhile, they don't come back.
    let live = true;
    read(client, target).then(({ d }) => live && !pending.current && !unsaved.has(target) && d?.client === CLIENT_ID && d.text === text && again(), () => {});
    return () => void (live = false);
  }, [client, target, text, count]);

  /** On this device, until the host has it. Nothing in the box over nothing on the host is nothing to keep. */
  function keep(text: string, at: number, over: string) {
    if (text || over) keepWords({ kind: 'draft', base: client.base, uid: target, text, at, over, parts: partsRef.current, ...(lost?.length ? { lost } : {}), ...(on ? { on } : {}) });
    else dropWords('draft', client.base, target);
  }

  /** Sent or cleared: tell the host now, not after the debounce (after any save still under way). */
  const saveNow = (next: string) => {
    const at = Date.now();
    brought.current = null;
    typed.delete(target);
    writtenAt.delete(target);
    keep(next, at, synced.get(target) ?? '');
    pending.current = { client, target, text: next, at };
    flush();
  };

  return { from, saveNow };
}
