// Where the panes stand (Workspace.tsx), apart from them: a page that opens with a split shows this while their code is on its way.
import { useLayoutEffect, useRef, useState } from 'react';
import { fits, tileBoxes, type Box, type LayoutNode } from './layout.ts';
import { foldLayout, type Fold } from './fold.ts';
import { ShortcutHint } from './shortcuts.tsx';

export const pct = (n: number) => `${+(n * 100).toFixed(4)}%`;
export const place = (b: Box): React.CSSProperties => ({ left: pct(b.x), top: pct(b.y), right: pct(1 - b.x - b.w), bottom: pct(1 - b.y - b.h) });

export function WorkspaceBar({ panes, zoomed, onUnzoom, onExit, ref }: { panes: number; zoomed?: boolean; onUnzoom?: () => void; onExit: () => void; ref?: React.Ref<HTMLDivElement> }) {
  return (
    <div className="ws-bar" ref={ref}>
      <span className="hint">
        {zoomed ? `Maximized · 1 of ${panes} panes` : `Split view · ${panes} pane${panes === 1 ? '' : 's'}`}
      </span>
      {zoomed && (
        <button className="btn ghost small" onClick={onUnzoom}>
          Show all panes
          <ShortcutHint id="maximize-pane" />
        </button>
      )}
      <span className="spacer" />
      <button className="btn ghost small" onClick={onExit}>
        Exit split
        <ShortcutHint id="exit-split" />
      </button>
    </div>
  );
}

/** The panes' frames at their places, empty. Where they'd show one at a time (Workspace.tsx) there are none to show. */
export function PaneFrames({ layout, fold, narrow, onExit }: { layout: LayoutNode; fold: Fold | null; narrow: boolean; onExit: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<LayoutNode | null>(null);
  useLayoutEffect(() => {
    const at = root.current!.getBoundingClientRect();
    const node = foldLayout(layout, fold, at) || layout;
    setDrawn(!narrow && fits(node, at.width, at.height) ? node : null);
  }, [layout, fold, narrow]);
  const { tiles } = tileBoxes(layout);
  return (
    <div className="workspace" aria-busy="true">
      <WorkspaceBar panes={tiles.length} onExit={onExit} />
      <div className="ws-root tiled" ref={root}>
        {drawn && tileBoxes(drawn).tiles.map((t) => <div key={t.path.join('/')} className="pane" style={place(t.box)} />)}
      </div>
    </div>
  );
}
