// Hold to dictate, as the app's (DictationMic, #112): a tap toggles, but held a moment (220 ms) the mic
// listens while you hold it and puts the words in when you let go; slide up (52 px) to lock it
// listening hands-free, or left (76 px) to cancel. Two hints float over the mic while it's held:
// a lock and a chevron above it (slide up to lock), rising as you slide, and "‹ Slide to cancel" beside it,
// turning red as you near the line. Loaded at the press (the hold's 220 ms covers it); drawn without
// React, as a gesture's frames should be.
import { haptic } from './haptic.ts';

/** As the app's: how long a press is before it's a hold, and how far a held finger slides to lock or cancel. */
export const HOLD_MS = 220;
export const LOCK_PX = 52;
export const CANCEL_PX = 76;
/** Movement under this before the hold is still a tap. */
const TAP_PX = 24;

export type HoldMic = { start(): void; finish(): void; cancel(): void };
export type Down = { id: number; x: number; y: number; at: number; mic: HTMLElement };

/** One press on the mic: `true` from `held()` once it became a hold, so the click that follows isn't a tap. */
export function hold(down: Down, mic: HoldMic, onHeld: () => void) {
  const rect = down.mic.getBoundingClientRect();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let held = false;
  let over = false;
  let hints: HTMLElement | null = null;
  let lock: HTMLElement | null = null;
  let cancel: HTMLElement | null = null;

  function draw(dx: number, dy: number) {
    if (!lock || !cancel) return;
    const up = Math.max(0, Math.min(1, -dy / LOCK_PX));
    const left = Math.max(0, Math.min(1, -dx / CANCEL_PX));
    lock.style.transform = `translate(-50%, ${-up * 10}px)`;
    cancel.style.transform = `translateX(${-left * 14}px)`;
    cancel.classList.toggle('near', left > 0.6);
  }

  function show() {
    hints = document.createElement('div');
    hints.className = 'mic-hold';
    hints.setAttribute('aria-hidden', 'true');
    hints.style.left = `${rect.left + rect.width / 2}px`;
    hints.style.top = `${rect.top}px`;
    lock = Object.assign(document.createElement('div'), { className: 'mic-hold-lock' });
    lock.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/></svg><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 15 6-6 6 6"/></svg><span class="sr-only">Slide up to lock dictation</span>`;
    cancel = Object.assign(document.createElement('div'), { className: 'mic-hold-cancel' });
    cancel.textContent = '‹ Slide to cancel';
    hints.append(lock, cancel);
    document.body.append(hints);
    down.mic.classList.toggle('held', !reduced);
  }

  function end() {
    clearTimeout(timer);
    removeEventListener('pointermove', move, true);
    removeEventListener('pointerup', up, true);
    removeEventListener('pointercancel', up, true);
    down.mic.classList.remove('held');
    if (hints) hints.remove();
    hints = lock = cancel = null;
  }

  // Held: listening while the finger stays down.
  const timer = setTimeout(() => {
    if (over) return;
    held = true;
    onHeld();
    haptic('threshold');
    show();
    mic.start();
  }, Math.max(0, HOLD_MS - (performance.now() - down.at)));

  function move(e: PointerEvent) {
    if (e.pointerId !== down.id) return;
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    if (!held) {
      // A finger that wanders before the hold is a scroll or a slip, not a hold.
      if (Math.hypot(dx, dy) > TAP_PX) {
        over = true;
        end();
      }
      return;
    }
    draw(dx, dy);
    if (-dy >= LOCK_PX) {
      // Locked: it listens hands-free; ✓ (or the mic) finishes it.
      haptic('success');
      lock!.classList.add('locked');
      lock!.querySelector('span')!.textContent = 'Dictation locked hands-free';
      over = true;
      const shown = hints;
      end();
      if (shown) {
        document.body.append(shown);
        shown.classList.add('locked');
        setTimeout(() => shown.remove(), 900);
      }
    } else if (-dx >= CANCEL_PX) {
      haptic('failure');
      over = true;
      end();
      mic.cancel();
    }
  }

  function up(e: PointerEvent) {
    if (e.pointerId !== down.id) return;
    over = true;
    end();
    if (!held) return;
    // Let go while held: what's said goes in.
    haptic('tap');
    mic.finish();
  }

  addEventListener('pointermove', move, true);
  addEventListener('pointerup', up, true);
  addEventListener('pointercancel', up, true);
}
