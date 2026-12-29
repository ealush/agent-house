import { calm, EASE } from './motion.ts';

// A mouse's way through a menu: the highlight glides from the line it leaves to the one it's on. Which line is current is the
// menu's own to say, as ever; this is a picture of the way between two, under the words of both, and no press lands on it.

const GLIDE_MS = 140;
let mouse = false;

function glide(from: HTMLElement, to: HTMLElement) {
  const [a, b] = [from.getBoundingClientRect(), to.getBoundingClientRect()];
  // Still on its way there: from where it's seen now.
  const y = a.top - b.top + (new DOMMatrixReadOnly(getComputedStyle(from, '::before').transform).m42 || 0);
  for (const its of from.getAnimations({ subtree: true })) if (its.id === 'glide') its.cancel();
  const how = { duration: GLIDE_MS, easing: EASE, id: 'glide' };
  to.dataset.glides = '';
  to.animate({ backgroundColor: ['transparent', 'transparent'] }, how);
  to.animate({ opacity: [1, 1], transform: [`translateY(${y}px)`, 'none'], height: [`${a.height}px`, `${b.height}px`] }, { ...how, pseudoElement: '::before' });
}

if (typeof document !== 'undefined') {
  addEventListener('pointermove', (e) => void (mouse = e.pointerType === 'mouse'), true);
  addEventListener('keydown', () => void (mouse = false), true);
  new MutationObserver((all) => {
    if (!mouse || calm()) return;
    const lines = [...new Set(all.map((m) => m.target as HTMLElement))].filter((l) => l.isConnected && l.matches('.ah-menu:not(.sheet) .ah-item'));
    const to = lines.find((l) => l.hasAttribute('data-focused'));
    const from = lines.find((l) => l !== to && !l.hasAttribute('data-focused') && l.closest('.ah-menu') === to?.closest('.ah-menu'));
    if (from && to) glide(from, to);
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-focused'] });
}
