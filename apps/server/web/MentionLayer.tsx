import { Fragment, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons.tsx';
import type { Mention } from './mentions.ts';
import { moveMention } from './moveMention.ts';
import type { Attachment } from './attachments.tsx';
import { pullLabel, type PullRef } from './pullLinks.ts';
import type { Spot } from './quotesInBox.ts';

/** A chip in the box: a file the text names, an attachment where it was put, or a link to a
 *  pull request this host reviews or to a review here (its whole address, with no × of its own). */
export type Chip = Mention & { file?: Attachment; pull?: PullRef; review?: { stack: string; pr: number | null; label: string } };

// The composer's @mentions as chips, in the text where you wrote them. The text box stays a
// native textarea (dictation, autocorrect, selection); this layer lies exactly over it and
// draws its text, with each mention bordered, opened by a tap and removed by the × in its @. The box's
// own text turns transparent under it (styles.css `.has-mentions`), its caret and selection
// still showing. Only the chips take a tap; everything else falls through to the box.
//
// A quote (quotesInBox.ts) is a card over the lines it takes in the text, as wide as the box.
//
// A chip drags to another place in the text: past a few pixels its copy follows the finger,
// a caret shows where it goes (found in this layer's text, which is the box's letter for
// letter), and letting go moves its text there (`onMove`).

/** How far a press moves before it's a drag, not a tap. */
const DRAG_START = 5;

type Drag = { chip: Chip; pointer: number; from: { x: number; y: number }; x: number; y: number; moving: boolean; to: number | null; caret: DOMRect | null; label: string };

/** The offset in the layer's text under a point, and where a caret there would be. */
function textAt(layer: HTMLElement, x: number, y: number): { offset: number; caret: DOMRect } | null {
  const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  let node: Node | null = null;
  let offset = 0;
  if (doc.caretPositionFromPoint) {
    const p = doc.caretPositionFromPoint(x, y);
    if (p) [node, offset] = [p.offsetNode, p.offset];
  } else if (document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(x, y);
    if (r) [node, offset] = [r.startContainer, r.startOffset];
  }
  if (!node || !layer.contains(node)) return null;
  const range = document.createRange();
  range.setStart(layer, 0);
  range.setEnd(node, offset);
  // The layer's last character is the zero-width one that keeps an empty last line.
  // A quote's card stands over its lines and says more than they do: only the lines count.
  const own = range.cloneContents();
  for (const card of own.querySelectorAll('.snippet')) card.remove();
  const length = own.textContent!.replace(/\u200b/g, '').length;
  range.setStart(node, offset);
  const rect = range.getBoundingClientRect();
  return { offset: length, caret: rect };
}

// What lays out text, copied from the box so every line wraps where its own does.
export const TEXT_LAYOUT = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'fontVariantLigatures', 'fontFeatureSettings', 'letterSpacing', 'wordSpacing', 'lineHeight', 'tabSize', 'textIndent', 'textTransform', 'wordBreak', 'overflowWrap', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'direction', 'unicodeBidi', 'textAlign'] as const;

export function MentionLayer({ area, text, mentions, quotes = [], card, onOpen, onRemove, onMove }: { area: RefObject<HTMLTextAreaElement | null>; text: string; mentions: Chip[]; quotes?: Spot[]; /** The nth quote's card, over so many lines. */ card?: (n: number, lines: number) => ReactNode; onOpen: (m: Chip) => void; onRemove: (m: Chip) => void; onMove: (next: { text: string; caret: number }) => void }) {
  const layer = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  // A drag ends in a click on the chip: that one doesn't open it.
  const dragged = useRef(false);

  function press(e: ReactPointerEvent<HTMLSpanElement>, chip: Chip) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragged.current = false;
    setDrag({ chip, pointer: e.pointerId, from: { x: e.clientX, y: e.clientY }, x: e.clientX, y: e.clientY, moving: false, to: null, caret: null, label: text.slice(chip.start, chip.end) });
  }
  function move(e: ReactPointerEvent<HTMLSpanElement>) {
    if (!drag || e.pointerId !== drag.pointer) return;
    const moving = drag.moving || Math.hypot(e.clientX - drag.from.x, e.clientY - drag.from.y) > DRAG_START;
    if (!moving) return;
    e.preventDefault();
    const el = layer.current;
    // The layer takes the point for a moment, so it's its text (not the box) that's under it.
    el?.classList.add('dragging');
    const hit = el ? textAt(el, e.clientX, e.clientY) : null;
    setDrag({ ...drag, moving, x: e.clientX, y: e.clientY, to: hit?.offset ?? drag.to, caret: hit?.caret ?? drag.caret });
  }
  function release(e: ReactPointerEvent<HTMLSpanElement>) {
    if (!drag || e.pointerId !== drag.pointer) return;
    layer.current?.classList.remove('dragging');
    if (drag.moving) {
      dragged.current = true;
      const { chip, to } = drag;
      const next = to === null ? null : moveMention(text, chip, to, mentions.filter((c) => c.start !== chip.start));
      if (next && next.text !== text) {
        // Where a file's chip is now (attachmentText.ts `follow`): the same name written by hand may stand before it.
        if (chip.file) Object.assign(chip.file, { at: next.caret - 1 - (chip.end - chip.start), of: next.text });
        onMove(next);
      }
    }
    setDrag(null);
  }
  useLayoutEffect(() => {
    const box = area.current;
    const el = layer.current;
    if (!box || !el) return;
    const fit = () => {
      const style = getComputedStyle(box);
      for (const k of TEXT_LAYOUT) el.style[k] = style[k];
      // The box's text area: inside its border, without a scrollbar (clientWidth leaves it out).
      // From the rects, not offsetTop: those round, and half a pixel shows on every letter.
      const at = box.getBoundingClientRect();
      const parent = el.offsetParent?.getBoundingClientRect() ?? { top: 0, left: 0 };
      el.style.top = `${at.top - parent.top + box.clientTop}px`;
      el.style.left = `${at.left - parent.left + box.clientLeft}px`;
      el.style.width = `${box.clientWidth}px`;
      el.style.height = `${box.clientHeight}px`;
      el.scrollTop = box.scrollTop;
    };
    fit();
    const follow = () => (el.scrollTop = box.scrollTop);
    // Fitted again whenever what it copies may have changed, not only on a resize of the box's
    // text area: its border box too, a class or style changing in its composer (a rule that
    // indents or spaces the text resizes nothing), a sibling coming or going, focus moving in or
    // out (:focus-within). The layer's own changes are its own, not the box's.
    const resized = new ResizeObserver(fit);
    resized.observe(box);
    const framed = new ResizeObserver(fit);
    framed.observe(box, { box: 'border-box' });
    const scope = box.closest('form') ?? box.parentElement ?? box;
    const restyled = new MutationObserver((records) => {
      if (records.some((r) => !el.contains(r.target))) fit();
    });
    restyled.observe(scope, { attributes: true, attributeFilter: ['class', 'style', 'dir'], childList: true, subtree: true });
    box.addEventListener('scroll', follow, { passive: true });
    scope.addEventListener('focusin', fit);
    scope.addEventListener('focusout', fit);
    return () => {
      resized.disconnect();
      framed.disconnect();
      restyled.disconnect();
      box.removeEventListener('scroll', follow);
      scope.removeEventListener('focusin', fit);
      scope.removeEventListener('focusout', fit);
    };
  }, [area, text]);

  let at = 0;
  const parts = [...mentions, ...quotes].sort((a, b) => a.start - b.start).map((m) => {
    const before = text.slice(at, m.start);
    if ('body' in m) {
      // Its lines with the break after them: a block of its own, as high as they are in the box.
      const lines = text.slice(m.start, m.end);
      at = m.end + (text[m.end] === '\n' ? 1 : 0);
      return (
        <Fragment key={m.start}>
          {before}
          <span className="quote-lines">
            {text.slice(m.start, at)}
            {card?.(quotes.indexOf(m), lines.split('\n').length)}
          </span>
        </Fragment>
      );
    }
    at = m.end;
    return (
      <Fragment key={m.start}>
        {before}
        <span
          className={`mention-chip ${m.file ? 'attached' : ''}`}
          role="button"
          aria-label={m.review ? `Open ${m.review.label} in Review` : m.pull ? `Open ${pullLabel(m.pull)} in Review` : `Open ${m.file?.name ?? m.path}`}
          title={m.review ? `Open ${m.review.label} in Review` : m.pull ? `Open ${pullLabel(m.pull)} in Review` : (m.file?.name ?? m.path)}
          // The box keeps focus (and a phone its keyboard) until the preview takes it.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (dragged.current) dragged.current = false;
            else onOpen(m);
          }}
          onPointerDown={(e) => press(e, m)}
          onPointerMove={move}
          onPointerUp={release}
          onPointerCancel={release}
          data-dragging={drag?.moving && drag.chip.start === m.start ? '' : undefined}
        >
          {/* The × takes the @'s place: its width is all a chip can have without moving a letter. */}
          {m.pull || m.review ? text.slice(m.start, m.end) : (<>
          <span
            className="mention-x"
            role="button"
            aria-label={`Remove ${m.file?.name ?? m.path}`}
            onMouseDown={(e) => e.preventDefault()}
            // Its own press: the × takes the chip out, it doesn't drag it.
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onRemove(m);
            }}
          >
            @
            <Icon name="close" size={12} />
          </span>
          {text.slice(m.start + 1, m.end)}
          </>)}
        </span>
      </Fragment>
    );
  });
  return (
    <div ref={layer} className="mention-layer">
      {parts}
      {text.slice(at)}
      {/* A last empty line is a line too, as it is in the box. */}
      {'​'}
      {/* On the page itself: a frosted bar above makes `fixed` its own, not the screen's. */}
      {drag?.moving && createPortal(
        <>
          {drag.caret && <span className="mention-drop" style={{ left: drag.caret.left, top: drag.caret.top, height: drag.caret.height || 20 }} />}
          <span className={`mention-chip mention-ghost ${drag.chip.file ? 'attached' : ''}`} style={{ left: drag.x, top: drag.y }} aria-hidden>
            {drag.label}
          </span>
        </>,
        document.body,
      )}
    </div>
  );
}
