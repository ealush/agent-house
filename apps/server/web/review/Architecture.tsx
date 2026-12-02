// A layer's architecture (architecture.ts): what it touches, a before/after picture of the
// dependencies it changes, and what it adds, uses, reaches and tests, each claim with the
// lines it stands on. A line opens in the diff. Read from the diff at the head the page shows;
// no model writes any of it, and nothing here marks anything reviewed. The app's
// ArchitectureSection (apps/ios/Sources/Features/Review/ArchitectureView.swift).
import { useMemo, useState } from 'react';
import type { FileDiff } from '../patch.ts';
import { Icon } from '../icons.tsx';
import { claimsOf, graph, layout, read, type Claim, type ClaimKind, type Edge, type Evidence, type Node, type Overview } from './architecture.ts';

const short = (sha: string | null | undefined) => (sha ? sha.slice(0, 7) : '—');
const baseOf = (path: string) => path.split('/').pop() ?? path;
const label = (e: Evidence) => `${baseOf(e.path)}:${e.number ?? '?'}`;

const GROUPS: [string, ClaimKind[]][] = [
  ['Entry points', ['entryPoint']],
  ['Interfaces', ['interfaceAdded', 'interfaceRemoved']],
  ['Across files', ['uses', 'staleUse']],
  ['Reaches out', ['boundary']],
  ['Tests', ['testsChanged', 'untested']],
];

const BOX = { w: 150, h: 44 };
const GAP = { w: 56, h: 16 };

/** The picture in words: who now uses what, who stopped. */
function spoken(edges: Edge[], nodes: Node[]): string {
  const names = new Map(nodes.map((n) => [n.id, n.label]));
  return `Dependencies: ${edges.map((e) => `${names.get(e.from) ?? e.from} ${e.change === 'added' ? 'now uses' : e.change === 'removed' ? 'no longer uses' : 'uses'} ${names.get(e.to) ?? e.to}`).join('; ')}`;
}

/** The dependencies the layer changes, as boxes and arrows: from what imports (left) to what it uses (right). A box shows only its own claims below. */
function Diagram({ overview, after, picked, onPick, zoom }: { overview: Overview; after: boolean; picked: string | null; onPick: (id: string | null) => void; zoom: number }) {
  const g = graph(overview, after);
  const spots = layout(
    g.nodes.map((n) => n.id),
    g.edges,
  );
  const columns = Math.max(0, ...[...spots.values()].map((s) => s.column)) + 1;
  const rows = Math.max(0, ...[...spots.values()].map((s) => s.row)) + 1;
  const width = columns * (BOX.w + GAP.w) - GAP.w + 16;
  const height = rows * (BOX.h + GAP.h) - GAP.h + 16;
  const rect = (id: string) => {
    const s = spots.get(id);
    return s ? { x: 8 + s.column * (BOX.w + GAP.w), y: 8 + s.row * (BOX.h + GAP.h) } : null;
  };
  const near = (id: string) => !picked || id === picked || g.edges.some((e) => (e.from === picked && e.to === id) || (e.to === picked && e.from === id));
  return (
    <figure className="arch-diagram" aria-labelledby="arch-spoken" style={{ maxHeight: Math.min(360, height * zoom + 24) }}>
      <figcaption id="arch-spoken" className="sr-only">
        {spoken(g.edges, g.nodes)}
      </figcaption>
      <div className="arch-canvas" style={{ width: width * zoom, height: height * zoom }}>
        <div className="arch-scaled" style={{ width, height, transform: `scale(${zoom})` }}>
          <svg width={width} height={height} aria-hidden>
            {g.edges.map((e) => {
              const a = rect(e.from);
              const b = rect(e.to);
              if (!a || !b) return null;
              const x1 = a.x + BOX.w;
              const y1 = a.y + BOX.h / 2;
              const x2 = b.x;
              const y2 = b.y + BOX.h / 2;
              const dim = picked !== null && e.from !== picked && e.to !== picked;
              return (
                <g key={`${e.from}→${e.to}`} className={`arch-edge ${e.change} ${dim ? 'dim' : ''}`}>
                  <path d={`M${x1},${y1} C${x1 + 30},${y1} ${x2 - 30},${y2} ${x2},${y2}`} />
                  <polygon points={`${x2},${y2} ${x2 - 7},${y2 - 4} ${x2 - 7},${y2 + 4}`} />
                </g>
              );
            })}
          </svg>
          {g.nodes.map((n) => {
            const r = rect(n.id);
            if (!r) return null;
            return (
              <button
                key={n.id}
                type="button"
                className={`arch-node ${n.changed ? 'changed' : ''} ${picked === n.id ? 'on' : ''} ${near(n.id) ? '' : 'dim'}`}
                style={{ left: r.x, top: r.y, width: BOX.w, height: BOX.h }}
                aria-pressed={picked === n.id}
                title={n.id.replace(/^module:/, '')}
                onClick={() => onPick(picked === n.id ? null : n.id)}
              >
                <span className="arch-node-name">{n.label}</span>
                <span className="arch-node-sub">{n.changed ? n.component : 'used, not changed'}</span>
              </button>
            );
          })}
        </div>
      </div>
    </figure>
  );
}

function ClaimRow({ claim, onShow }: { claim: Claim; onShow: (e: Evidence) => void }) {
  return (
    <li className="arch-claim">
      <p className="arch-claim-head">
        <span className="grow">{claim.text}</span>
        <span className={`arch-certainty ${claim.certainty}`}>{claim.certainty === 'inDiff' ? 'In the diff' : 'Likely'}</span>
      </p>
      {claim.evidence.length > 0 && (
        <span className="arch-evidence">
          {claim.evidence.map((e) => (
            <button key={`${e.path}:${e.index}`} type="button" className="arch-line mono" onClick={() => onShow(e)} aria-label={`Go to ${label(e)}, ${e.side}: ${e.text}`} title={e.text}>
              <span className={`sign ${e.side}`} aria-hidden>
                {e.side === 'added' ? '+' : e.side === 'removed' ? '−' : '·'}
              </span>
              {label(e)}
            </button>
          ))}
        </span>
      )}
    </li>
  );
}

/**
 * How the layer changes the system, read from its whole diff (This PR). `files` is that diff
 * read into files when it's the one on show (else null, with a way to read it), `head` the
 * revision it was read at, `current` the layer's head now.
 */
export function ArchitectureSection({ files, head, current, readingWhole, onReadWhole, onShow }: { files: FileDiff[] | null; head: string | null; current: string | null; readingWhole: boolean; onReadWhole: () => void; onShow: (e: Evidence) => void }) {
  const overview = useMemo(() => (files ? read(files, head) : null), [files, head]);
  const [after, setAfter] = useState(true);
  const [picked, setPicked] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const stale = !!overview?.head && !!current && !(overview.head.startsWith(current) || current.startsWith(overview.head));
  let body: React.ReactNode;
  if (!readingWhole)
    body = (
      <button type="button" className="btn ghost small" onClick={onReadWhole}>
        <Icon name="diff" size={14} /> Read it from this layer's whole change
      </button>
    );
  else if (!overview) body = <p className="hint">Reading the diff…</p>;
  else if (!overview.components.length) body = <p className="hint">This layer's diff is empty.</p>;
  else {
    const shown = GROUPS.map(([title, kinds]) => [title, claimsOf(overview, ...kinds).filter((c) => !picked || c.evidence.some((e) => e.path === picked))] as const).filter(([, items]) => items.length);
    body = (
      <>
        <p className="hint">
          Read from this layer's diff at <span className="mono">{short(overview.head)}</span>: names, imports and lines, not a model's summary. “Likely” marks a reading worth checking.
        </p>
        {stale && (
          <div className="layer-band needs">
            <span className="grow">
              The layer moved on to <span className="mono">{short(current)}</span> since this was read at <span className="mono">{short(overview.head)}</span>.
            </span>
            <button type="button" className="btn small" onClick={onReadWhole}>
              Read again
            </button>
          </div>
        )}
        <ul className="arch-parts" aria-label="What it touches">
          {overview.components.map((c) => (
            <li key={c.id} aria-label={`${c.id}, ${c.role}, ${c.files.length} file${c.files.length === 1 ? '' : 's'}, ${c.additions} added, ${c.deletions} removed`}>
              <span className="mono">{c.id}</span> <span className="faint">{c.role}</span>{' '}
              <span className="mono faint">
                +{c.additions} −{c.deletions}
              </span>
            </li>
          ))}
        </ul>
        {overview.edges.length > 0 && (
          <div className="arch-deps">
            <div className="arch-deps-head">
              <h4 className="grow">Dependencies</h4>
              <button type="button" className="icon-btn" aria-label="Zoom out" disabled={zoom <= 0.5} onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}>
                −
              </button>
              <button type="button" className="icon-btn" aria-label="Zoom in" disabled={zoom >= 2} onClick={() => setZoom((z) => Math.min(2, z + 0.25))}>
                +
              </button>
              <div className="seg" role="radiogroup" aria-label="Show the dependencies">
                {(['Before', 'After'] as const).map((w) => (
                  <button key={w} type="button" role="radio" aria-checked={after === (w === 'After')} className={after === (w === 'After') ? 'on' : ''} onClick={() => setAfter(w === 'After')}>
                    {w}
                  </button>
                ))}
              </div>
            </div>
            <Diagram overview={overview} after={after} picked={picked} onPick={setPicked} zoom={zoom} />
            <p className="arch-legend" aria-hidden>
              <span className="added">Added</span>
              <span className="removed">Removed</span>
              <span className="kept">Unchanged</span>
            </p>
          </div>
        )}
        {!shown.length && <p className="hint">Nothing in this diff changes how its parts depend on each other.</p>}
        {shown.map(([title, items]) => (
          <div key={title} className="arch-group">
            <h4>{title}</h4>
            <ul>
              {items.map((c) => (
                <ClaimRow key={`${c.kind}:${c.text}`} claim={c} onShow={onShow} />
              ))}
            </ul>
          </div>
        ))}
        {picked && (
          <button type="button" className="btn ghost small" onClick={() => setPicked(null)}>
            Show every file
          </button>
        )}
        {overview.unread > 0 && (
          <p className="hint">
            {overview.unread} file{overview.unread === 1 ? '' : 's'} the diff doesn't show line by line (binary or too large) {overview.unread === 1 ? "isn't" : "aren't"} read here.
          </p>
        )}
      </>
    );
  }
  return (
    <section className="architecture" aria-label="Architecture">
      <h3 className="card-label">Architecture</h3>
      {body}
    </section>
  );
}
