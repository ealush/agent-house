import { mayAnswer } from './askGuard.ts';
import { calm, DUR, EASE, late } from './motion.ts';

// A press on an answer to a request lights it up from where it came down; from its middle by a key. Only
// color, and none on its edge: an answer never moves. The light is under its words and spreads by itself, so it holds up
// nothing. A press that gives no answer (the second of two, a key held down, a finger that scrolls) lights none.

const ANSWER = ':is(:is(.ask-banner, .approval, .card-needs, .widget-choices) :is(.btn:not(.ghost), .ask-option, .ask-row), .closing-answer):not(:disabled, [aria-disabled="true"])';
const LIGHT_MS = 400;
/** A finger may be about to scroll: it lights once it has stayed this long or is lifted, and not if it went further than a tap does. */
const STAYS_MS = 80;
const TAP_PX = 10;

function light(target: EventTarget | null, at?: { clientX: number; clientY: number }): Array<Animation | undefined> {
  const on = target instanceof Element ? target.closest<HTMLElement>(ANSWER) : null;
  if (!on) return [];
  const r = on.getBoundingClientRect();
  const x = (at ? at.clientX - r.left : r.width / 2) - on.clientLeft;
  const y = (at ? at.clientY - r.top : r.height / 2) - on.clientTop;
  // As far as its furthest corner, and on until its soft edge is out.
  const wide = 3 * Math.hypot(Math.max(x, r.width - x), Math.max(y, r.height - y));
  const all = { backgroundSize: `${wide}px ${wide}px`, backgroundPosition: `${x - wide / 2}px ${y - wide / 2}px` };
  const still = calm();
  const duration = still ? DUR.quick : LIGHT_MS;
  return [
    on.animate(
      [
        { opacity: 1, ...(still ? all : { backgroundSize: '0px 0px', backgroundPosition: `${x}px ${y}px` }) },
        { opacity: 1, offset: 0.5 },
        { opacity: 0, ...all },
      ],
      { duration, easing: EASE, pseudoElement: '::after' },
    ),
    // The line under its words is as clear as while it's held down, for as long as the light is as strong.
    on.querySelector('.ask-option:not(.lead) .ask-desc, .ask-row .ask-desc')?.animate({ color: ['var(--answer-quiet-over)', 'var(--answer-quiet-over)'] }, duration),
  ];
}

/** The finger that's down: where, and its light once it has one. */
let finger: { e: PointerEvent; soon: ReturnType<typeof setTimeout>; lit?: ReturnType<typeof light> } | null = null;
/** It has stayed, or is lifted. */
const stays = () => {
  if (finger) finger.lit ??= light(finger.e.target, finger.e);
};
const lifted = () => {
  clearTimeout(finger?.soon);
  finger = null;
};
/** It's no press: whatever it lit goes out. */
const scrolls = () => {
  for (const a of finger?.lit ?? []) a?.cancel();
  lifted();
};

if (typeof window !== 'undefined') {
  // Past still.ts, which stops a press that isn't an answer's.
  addEventListener('pointerdown', (e) => {
    scrolls();
    if (e.button !== 0 || !e.isPrimary || late.spent?.(e)) return;
    if (e.pointerType === 'mouse') light(e.target, e);
    else finger = { e, soon: setTimeout(stays, STAYS_MS) };
  });
  addEventListener('pointermove', (e) => void (finger && Math.hypot(e.clientX - finger.e.clientX, e.clientY - finger.e.clientY) > TAP_PX && scrolls()));
  addEventListener('pointercancel', scrolls);
  addEventListener('pointerup', () => (stays(), lifted()));
  // Before the answer is given, which takes its buttons away.
  addEventListener('click', (e) => void (e.detail === 0 && mayAnswer(-Infinity) && !late.spent?.(e, true) && light(e.target)), true);
}
