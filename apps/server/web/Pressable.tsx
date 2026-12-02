import { forwardRef, type ButtonHTMLAttributes, type FocusEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { haptic as feel, type HapticKind } from './haptic.ts';

// A control that answers a press the way the app's do (AhPressStyle): it shrinks while it's
// held, and springs back when let go (styles.css .ah-press, the press spring). Held is
// `data-pressed`, set the same for a finger, a mouse and the keyboard's Space and Enter, so
// one rule draws it everywhere (CSS :active misses the keyboard and is late on iOS Safari);
// a finger that moves off, or a scroll that takes it, lets go without pressing.

type Handlers<E extends HTMLElement> = {
  onPointerDown: (e: PointerEvent<E>) => void;
  onPointerUp: (e: PointerEvent<E>) => void;
  onPointerLeave: (e: PointerEvent<E>) => void;
  onPointerCancel: (e: PointerEvent<E>) => void;
  onKeyDown: (e: KeyboardEvent<E>) => void;
  onKeyUp: (e: KeyboardEvent<E>) => void;
  onBlur: (e: FocusEvent<E>) => void;
};

const held = (el: Element, on: boolean) => {
  if (on) el.setAttribute('data-pressed', '');
  else el.removeAttribute('data-pressed');
};

/**
 * The press state's handlers for any element (spread them, add className `ah-press`), merged
 * with the element's own. `haptic` is felt as the press lands (a finger's lift, a key's).
 */
export function pressProps<E extends HTMLElement = HTMLElement>(own: Partial<Handlers<E>> = {}, haptic?: HapticKind): Handlers<E> {
  return {
    onPointerDown: (e) => {
      if (e.button === 0) held(e.currentTarget, true);
      own.onPointerDown?.(e);
    },
    onPointerUp: (e) => {
      const was = e.currentTarget.hasAttribute('data-pressed');
      held(e.currentTarget, false);
      if (was && haptic && !e.currentTarget.matches(":disabled")) feel(haptic);
      own.onPointerUp?.(e);
    },
    onPointerLeave: (e) => {
      held(e.currentTarget, false);
      own.onPointerLeave?.(e);
    },
    onPointerCancel: (e) => {
      held(e.currentTarget, false);
      own.onPointerCancel?.(e);
    },
    onKeyDown: (e) => {
      if ((e.key === ' ' || e.key === 'Enter') && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) held(e.currentTarget, true);
      own.onKeyDown?.(e);
    },
    onKeyUp: (e) => {
      if (e.key === ' ' || e.key === 'Enter') held(e.currentTarget, false);
      own.onKeyUp?.(e);
    },
    onBlur: (e) => {
      held(e.currentTarget, false);
      own.onBlur?.(e);
    },
  };
}

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { haptic?: HapticKind };

/** A button with the app's press: `<Pressable className="btn primary" haptic="tap">Send</Pressable>`. */
export const Pressable = forwardRef<HTMLButtonElement, Props>(function Pressable({ haptic, className = '', type = 'button', onPointerDown, onPointerUp, onPointerLeave, onPointerCancel, onKeyDown, onKeyUp, onBlur, ...rest }, ref) {
  const press = pressProps<HTMLButtonElement>({ onPointerDown, onPointerUp, onPointerLeave, onPointerCancel, onKeyDown, onKeyUp, onBlur }, haptic);
  return <button ref={ref} type={type} className={`ah-press ${className}`.trim()} {...rest} {...press} />;
});
