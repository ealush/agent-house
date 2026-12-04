// The message box rides the iPhone's and iPad's keyboard in Safari, as the app's does: it rises with
// the keyboard, just above it, and goes down with it; the header stays where it is.
//
// Safari alone can't do it. A box focused low on the page makes Safari scroll the whole page to
// show it, on its own curve, behind the keyboard's, and tell the page only once the keyboard is
// moving (visualViewport resize, 100-600 ms after the focus): the box sat under the keyboard's bars,
// the header slid off and came back, and the shell jumped to its new height at the end.
//
// So, for a tap on a session's box (iOS WebKit only; loaded once the page is up, main.tsx):
// 1. The box is focused inside the tap with the shell already as short as it will be over the
//    keyboard (the height learned last time, `ah.keyboardRide`, or more), so Safari finds it in sight
//    and scrolls nothing. An iPhone's Safari looks only then: the shell is back to its height before
//    anything is drawn, and the tap goes on to put the caret where the finger was. An iPad's looks
//    again as its keyboard comes: the shell stays short until then, each part drawn where it was, and
//    the tap is ours (its click would land on what's under the finger in the short shell).
// 2. With the keyboard's news, the box slides up by the keyboard's height on the compositor, on the
//    keyboard's curve, a little into it (the news comes a frame or two after the keyboard starts), and
//    the conversation (the rest of .session-main) with it, as far as it will move once the shell is
//    shorter. Never sooner: a box that moves before Safari has shown the keyboard is looked at again,
//    found below where the keyboard will be, and the page is scrolled after all.
// 3. Done, the shell takes its height over the keyboard (viewport.ts, held meanwhile by
//    data-keyboard-ride) in the same frame the slide goes, the conversation where it was.
// Leaving the box runs it backwards, from the moment it's left: the keyboard goes at once, and Safari
// says so only once it's gone (an iPhone's ~470 ms later). The shell is back to its height at once, the
// box and the conversation drawn where they were and sliding down with it.

/** By screen size: the keyboard's height over the page (0: none comes, a hardware keyboard). */
type Learned = { k: number };

const KEY = 'ah.keyboardRide';
/** The keyboard's motion each way (motion.ts KEYBOARD, handed over by main.tsx). */
export type KeyboardMotion = { up: KeyframeAnimationOptions; down: KeyframeAnimationOptions };
/** How far into the keyboard's curve its news comes: it comes a frame or two after the keyboard starts. */
const HEAD = 40;
/** A keyboard that hasn't come by then (a hardware keyboard): nothing to ride. */
const NO_KEYBOARD = 700;

const BOX = '.session-main .composer textarea';
const IPAD = typeof navigator !== 'undefined' && (/iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

export function installKeyboardRide(win: Window, doc: Document, motion: KeyboardMotion): () => void {
  const vv = win.visualViewport;
  const root = doc.documentElement;
  if (!vv) return () => {};
  const size = () => `${win.innerWidth}x${root.clientHeight}`;
  const read = (): Learned | null => {
    try {
      return (JSON.parse(win.localStorage.getItem(KEY) ?? '{}') as Record<string, Learned>)[size()] ?? null;
    } catch {
      return null;
    }
  };
  const learn = (learned: Learned) => {
    try {
      const all = JSON.parse(win.localStorage.getItem(KEY) ?? '{}') as Record<string, Learned>;
      all[size()] = learned;
      win.localStorage.setItem(KEY, JSON.stringify(all));
    } catch {
      // Private browsing: it learns again next time.
    }
  };
  const keyboardHeight = () => root.clientHeight - vv.height;
  const up = () => keyboardHeight() >= 120 && Math.abs(vv.scale - 1) <= 0.05;

  /**
   * A ride under way: which way, the box's part of .session-main and the rest (the conversation), where
   * each starts (the keyboard's own styles, data-keyboard, move them a little: the tab row steps aside,
   * the home indicator's inset goes; each starts where it was) and where it goes (the box the keyboard's
   * height, the conversation as far as it will really move: all of it, or less when it's too short to
   * scroll that far), when it began, and whether the keyboard's news came.
   */
  type Part = { el: HTMLElement; box: boolean; from: number; to: number; hold: number };
  type Ride = { dir: 'up' | 'down'; main: HTMLElement; boxEl: Element; parts: Part[]; k: number; c: number; anims: Animation[]; timer: number; heard: boolean; held: boolean };
  let ride: Ride | null = null;

  const scrollerOf = (main: HTMLElement) => main.querySelector<HTMLElement>('.gui-scroll');
  /** Where the box's foot and the conversation are, to see how far a change of styles moved them. */
  const where = (main: HTMLElement, box: Element) => ({
    box: box.getBoundingClientRect().bottom,
    conversation: (scrollerOf(main)?.firstElementChild ?? main).getBoundingClientRect().top,
  });
  /** How far the conversation moves up once the shell is `k` shorter: all of it, unless it's too short to scroll. */
  const conversationRise = (main: HTMLElement, k: number) => {
    const sc = scrollerOf(main);
    if (!sc || sc.scrollHeight > sc.clientHeight + 1) return k;
    const was = sc.style.maxHeight;
    sc.style.maxHeight = '0px';
    const natural = sc.scrollHeight;
    sc.style.maxHeight = was;
    return Math.max(0, Math.min(k, natural - (sc.clientHeight - k)));
  };
  /** Each part from where it is (`from`, 0 = its place) to `to`, on the keyboard's curve. */
  const slide = (r: Ride, delay: number) => {
    for (const a of r.anims) a.cancel();
    const timing: KeyframeAnimationOptions = { ...(r.dir === 'up' ? motion.up : motion.down), delay, fill: 'both' };
    r.anims = r.parts.map((p) => {
      // Where it starts, also for the frame before the animation does (a new one waits for its start).
      p.el.style.transform = `translateY(${p.from}px)`;
      return p.el.animate([{ transform: `translateY(${p.from}px)` }, { transform: `translateY(${p.to}px)` }], timing);
    });
    const anims = r.anims;
    void Promise.all(anims.map((a) => a.finished)).then(() => r.anims === anims && r.heard && finish(r), () => {});
  };
  /** Up, with the keyboard `k` high: its styles on now (what they moved held in place), and where each part goes. */
  const rise = (r: Ride, k: number) => {
    const was = where(r.main, r.boxEl);
    root.dataset.keyboard = '1';
    const is = where(r.main, r.boxEl);
    const now = (p: Part) => (r.anims.length ? new DOMMatrixReadOnly(win.getComputedStyle(p.el).transform).m42 : 0);
    r.k = k;
    r.c = conversationRise(r.main, k);
    for (const p of r.parts) {
      p.from = now(p) + p.hold + (p.box ? was.box - is.box : was.conversation - is.conversation);
      p.to = -(p.box ? k : r.c);
    }
  };
  /**
   * Up: the real layout, in one frame: the shell's height over the keyboard (viewport.ts), no slide, the
   * conversation where it was. Down: the layout is the real one already; the slide just goes.
   */
  const finish = (r: Ride) => {
    win.clearTimeout(r.timer);
    if (ride === r) ride = null;
    if (r.dir === 'up') {
      const sc = scrollerOf(r.main);
      const top = sc?.scrollTop ?? 0;
      const was = where(r.main, r.boxEl);
      delete root.dataset.keyboardRide;
      win.dispatchEvent(new Event('ah:viewport-sync'));
      if (sc) sc.scrollTop = top + r.c;
      settle(r);
      // A short conversation can land a little off what was foreseen (its room under the header changes
      // as the tab row steps aside): from where it was drawn to its place, never a jump.
      const is = where(r.main, r.boxEl);
      const off = was.conversation - is.conversation;
      if (Math.abs(off) >= 1) {
        for (const p of r.parts) {
          if (p.box) continue;
          p.el.style.transform = `translateY(${off}px)`;
          p.el.animate([{ transform: `translateY(${off}px)` }, { transform: 'translateY(0)' }], { ...motion.up, duration: 150 }).finished.then(() => (p.el.style.transform = ''), () => {});
        }
      }
      return;
    }
    settle(r);
  };
  /** The slide gone: each part in its place. */
  const settle = (r: Ride) => {
    for (const a of r.anims) a.cancel();
    for (const p of r.parts) p.el.style.transform = '';
  };
  /**
   * An iPad's shell kept short until its keyboard is up: back to its height and the parts to their places,
   * each still drawn where it was (that's where its slide starts).
   */
  const unhold = (r: Ride) => {
    if (!r.held) return;
    r.held = false;
    const at = r.parts.map((p) => p.el.getBoundingClientRect().top);
    const app = doc.querySelector<HTMLElement>('.app');
    if (app) app.style.height = '';
    for (const p of r.parts) p.el.style.transform = '';
    r.parts.forEach((p, i) => (p.hold = at[i] - p.el.getBoundingClientRect().top));
  };
  /** No keyboard came, or it went before the slide was done: back to the real layout. */
  const drop = (r: Ride) => {
    unhold(r);
    win.clearTimeout(r.timer);
    if (ride === r) ride = null;
    settle(r);
    delete root.dataset.keyboardRide;
    win.dispatchEvent(new Event('ah:viewport-sync'));
  };
  const begin = (dir: Ride['dir'], main: HTMLElement, boxEl: Element): Ride => {
    const parts = [...main.children].filter((el): el is HTMLElement => el instanceof HTMLElement).map((el) => ({ el, box: el.contains(boxEl), from: 0, to: 0, hold: 0 }));
    const r: Ride = { dir, main, boxEl, parts, k: 0, c: 0, anims: [], timer: 0, heard: false, held: false };
    ride = r;
    return r;
  };

  let down: { t: Element; x: number; y: number; at: number } | null = null;
  const touchstart = (e: TouchEvent) => {
    const t = e.target;
    down = t instanceof Element && e.touches.length === 1 && t.matches(BOX) && doc.activeElement !== t && !up() && !ride ? { t, x: e.touches[0].clientX, y: e.touches[0].clientY, at: e.timeStamp } : null;
  };
  const touchend = (e: TouchEvent) => {
    const tap = down;
    down = null;
    if (!tap || e.target !== tap.t || e.timeStamp - tap.at > 600) return;
    const c = e.changedTouches[0];
    if (!c || Math.hypot(c.clientX - tap.x, c.clientY - tap.y) > 10) return;
    const box = tap.t as HTMLTextAreaElement;
    const main = box.closest<HTMLElement>('.session-main');
    const app = doc.querySelector<HTMLElement>('.app');
    if (!main || !app) return;
    // Only where the box sits at the shell's foot (a phone's, an iPad's panel a margin above it): a pane
    // above another moves by less.
    if (app.getBoundingClientRect().bottom - main.getBoundingClientRect().bottom > 40) return;
    const learned = read();
    const H = root.clientHeight;
    // As short as the shell will be over the keyboard, or shorter: Safari has nothing to scroll.
    const lift = learned?.k ? learned.k + 16 : Math.round(H * 0.55);
    const r = begin('up', main, box);
    const tops = r.parts.map((p) => p.el.getBoundingClientRect().top);
    const before = app.style.height;
    app.style.height = `${Math.max(160, H - lift)}px`;
    void box.offsetHeight;
    // Held at its height until the slide is done (viewport.ts).
    root.dataset.keyboardRide = 'up';
    box.focus({ preventScroll: true });
    if (doc.activeElement !== box) {
      app.style.height = before;
      ride = null;
      return void delete root.dataset.keyboardRide;
    }
    if (IPAD) {
      // An iPad's Safari looks again as its keyboard comes: short until then, each part drawn where it was.
      // The tap is ours: Safari's click after it would land on what's under the finger in the short shell.
      e.preventDefault();
      box.setSelectionRange(box.value.length, box.value.length);
      r.held = true;
      r.parts.forEach((p, i) => (p.el.style.transform = `translateY(${tops[i] - p.el.getBoundingClientRect().top}px)`));
    } else {
      // An iPhone's only as it's focused: back to its height before anything is drawn.
      app.style.height = before;
      void box.offsetHeight;
    }
    r.timer = win.setTimeout(() => {
      if (r.heard) return;
      learn({ k: 0 });
      drop(r);
    }, NO_KEYBOARD);
  };
  const focusout = (e: FocusEvent) => {
    const t = e.target;
    if (!(t instanceof Element) || !t.matches(BOX)) return;
    // Left before its keyboard was up: the real layout, whatever it is now.
    if (ride) return drop(ride);
    if (!root.dataset.keyboard) return;
    // Into another field: the keyboard stays.
    const next = e.relatedTarget;
    if (next instanceof Element && next.matches('input, textarea, select, [contenteditable="true"]')) return;
    const main = t.closest<HTMLElement>('.session-main');
    if (!main) return;
    const k = keyboardHeight();
    const sc = scrollerOf(main);
    const top = sc?.scrollTop ?? 0;
    const was = where(main, t);
    // The shell back to its height now (viewport.ts would on the next frame), the conversation and the box
    // held where they were, above the keyboard, and down with it from now: the keyboard goes at once.
    win.dispatchEvent(new Event('ah:viewport-sync'));
    if (sc) sc.scrollTop = top - k;
    const is = where(main, t);
    const r = begin('down', main, t);
    r.heard = true;
    for (const p of r.parts) p.from = p.box ? was.box - is.box : was.conversation - is.conversation;
    slide(r, 0);
  };
  const resize = () => {
    const r = ride;
    if (!r || r.heard || r.dir !== 'up' || !up()) return;
    r.heard = true;
    const k = keyboardHeight();
    learn({ k });
    unhold(r);
    rise(r, k);
    slide(r, -HEAD);
  };

  doc.addEventListener('touchstart', touchstart, { capture: true, passive: true });
  doc.addEventListener('touchend', touchend, { capture: true, passive: !IPAD });
  doc.addEventListener('focusout', focusout, true);
  vv.addEventListener('resize', resize);
  root.dataset.keyboardRideOn = '';
  return () => {
    doc.removeEventListener('touchstart', touchstart, true);
    doc.removeEventListener('touchend', touchend, true);
    doc.removeEventListener('focusout', focusout, true);
    vv.removeEventListener('resize', resize);
    if (ride) drop(ride);
    delete root.dataset.keyboardRideOn;
  };
}
