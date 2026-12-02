import { useEffect, useState } from 'react';
import type { LayoutNode } from './layout.ts';

/**
 * A foldable's hinge, as the browser reports the screen's two segments (Viewport Segments API):
 * `x` when the fold runs top to bottom (open like a book), `y` when it runs across (held like a
 * laptop); `at` where the first segment ends, `gap` the hinge between them (0 on a seamless fold).
 * Null on any other screen, or laid flat. The app follows the same fold (iPhone Duo: Fold.swift).
 */
export type Fold = { axis: 'x' | 'y'; at: number; gap: number };

type Segments = { segments?: ReadonlyArray<DOMRectReadOnly> | null };

export function readFold(win: Window = window): Fold | null {
  const segs = (win as Window & { viewport?: Segments }).viewport?.segments;
  if (!segs || segs.length !== 2) return null;
  const [a, b] = segs;
  if (Math.abs(a.top - b.top) < 1) return { axis: 'x', at: Math.round(a.right), gap: Math.max(0, Math.round(b.left - a.right)) };
  return { axis: 'y', at: Math.round(a.bottom), gap: Math.max(0, Math.round(b.top - a.bottom)) };
}

const same = (a: Fold | null, b: Fold | null) => a === b || (!!a && !!b && a.axis === b.axis && a.at === b.at && a.gap === b.gap);

/** The fold now; a new value only when it moves (a posture change resizes the page). */
export function useFold(): Fold | null {
  const [fold, setFold] = useState(readFold);
  useEffect(() => {
    const check = () => setFold((was) => (same(was, readFold()) ? was : readFold()));
    // A posture change can move the fold without resizing the page: its segments' media queries say so.
    const queries = ['(horizontal-viewport-segments: 2)', '(vertical-viewport-segments: 2)'].map((q) => matchMedia(q));
    addEventListener('resize', check);
    for (const q of queries) q.addEventListener('change', check);
    return () => {
      removeEventListener('resize', check);
      for (const q of queries) q.removeEventListener('change', check);
    };
  }, []);
  return fold;
}

/** Where a box sits on the screen (the workspace's). */
export type ScreenBox = { left: number; top: number; width: number; height: number };

/**
 * The layout as drawn across a fold: the outermost split that runs the fold's way divides on it
 * (the app's `LayoutNode.tiles(fold:)`), each side at least 15 % of the workspace; the saved
 * ratio is untouched, for when the screen is flat again. Null when the fold changes nothing.
 */
export function foldLayout(layout: LayoutNode, fold: Fold | null, box: ScreenBox | null): LayoutNode | null {
  if (!fold || !box || layout.type !== 'split') return null;
  const row = layout.direction === 'horizontal';
  if ((fold.axis === 'x') !== row) return null;
  const start = row ? box.left : box.top;
  const size = row ? box.width : box.height;
  if (size <= 0) return null;
  const ratio = (fold.at + fold.gap / 2 - start) / size;
  if (ratio < 0.15 || ratio > 0.85) return null;
  return { ...layout, ratio };
}
