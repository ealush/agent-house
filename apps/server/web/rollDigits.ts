import { calm } from './motion.ts';

// A count that changes rolls: only the digits that differ, up as it grows and down as it shrinks. Its own text changes at once,
// and once for a screen reader; what rolls is a picture over it. `data-rolls` marks such a count and says of what: when that
// changes with it (another Space was chosen), it's another count, and is just there.

const ROLL_MS = 220;
const count = /^\d+$/;

function roll(el: HTMLElement, text: Text, was: string) {
  const now = text.data;
  if (was === now || !count.test(was) || !count.test(now) || calm() || !el.checkVisibility()) return;
  el.querySelector(':scope > .rolling')?.remove();
  const box = el.getBoundingClientRect();
  // Not the page's own curve: that has most of the way behind it in three frames, and the old digit is gone unseen.
  const how = { duration: ROLL_MS, easing: 'ease' };
  const far = Number(now) > Number(was) ? 100 : -100;
  const picture = document.createElement('span');
  picture.className = 'rolling';
  picture.ariaHidden = 'true';
  picture.style.color = getComputedStyle(el).color;
  el.append(picture);
  const at = document.createRange();
  for (let i = 0; i < now.length; i++) {
    at.setStart(text, i);
    at.setEnd(text, i + 1);
    const r = at.getBoundingClientRect();
    const digit = picture.appendChild(document.createElement('span'));
    Object.assign(digit.dataset, { now: now[i], was: '' });
    Object.assign(digit.style, { left: `${r.left - box.left - el.clientLeft}px`, top: `${r.top - box.top - el.clientTop}px`, width: `${r.width}px`, height: `${r.height}px`, lineHeight: `${r.height}px` });
    const old = was[i - now.length + was.length] ?? '';
    if (old === now[i]) continue;
    digit.dataset.was = old;
    digit.animate({ transform: [`translateY(${far}%)`, 'none'] }, { ...how, pseudoElement: '::before' });
    if (old) digit.animate({ transform: ['none', `translateY(${-far}%)`] }, { ...how, fill: 'forwards', pseudoElement: '::after' });
  }
  const hides = el.animate({ color: ['transparent', 'transparent'] }, ROLL_MS);
  // Changed again on the way: React writes the text anew, and the picture goes with the old one.
  const again = new MutationObserver(() => {
    if (picture.isConnected) return;
    // First: the next picture is a change here too, and WebKit would come back for it without end.
    again.disconnect();
    hides.cancel();
    if (el.firstChild instanceof Text) roll(el, el.firstChild, now);
  });
  again.observe(el, { childList: true });
  const over = () => (again.disconnect(), picture.remove());
  hides.finished.then(over, over);
}

if (typeof document !== 'undefined')
  new MutationObserver((all) => {
    const seen = new Set<Node | null>(all.filter((m) => m.type === 'attributes').map((m) => m.target));
    for (const { type, target, oldValue } of all) {
      const el = target.parentElement;
      if (type !== 'characterData' || !el?.hasAttribute('data-rolls') || seen.has(el)) continue;
      seen.add(el);
      roll(el, target as Text, oldValue ?? '');
    }
  }).observe(document, { subtree: true, characterData: true, characterDataOldValue: true, attributes: true, attributeFilter: ['data-rolls'] });
