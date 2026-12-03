import { memo } from 'react';

// The conversation's own glyphs, drawn as icons.tsx's are (24px strokes, sized in rem with the
// reader's text), but kept here, in the conversation's chunk: the page's first load doesn't carry them.
const PATHS = {
  // Two links of a chain: a link to a message.
  link: 'M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1',
  // A hand pointing up: the question you're scrolled away from (the app's hand.point.up).
  hand: 'M9.5 12V4.5a1.5 1.5 0 0 1 3 0V11M12.5 10.5v-1a1.5 1.5 0 0 1 3 0v1.5M15.5 11a1.5 1.5 0 0 1 3 0v4a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.7l-2.1-3.3a1.5 1.5 0 0 1 2.5-1.7L9.5 15',
};

export type GlyphName = keyof typeof PATHS;

export const Glyph = memo(function Glyph({ name, size = 18 }: { name: GlyphName; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} style={{ '--icon': `${size / 14}rem` } as React.CSSProperties} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  );
});
