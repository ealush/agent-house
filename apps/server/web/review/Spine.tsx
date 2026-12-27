// The stack drawn as a line, each layer with one dot in the shared status vocabulary: a rail beside
// the overview and a layer, with the trunk at the bottom; a phone's list of them over a layer's title.
import { useEffect, useRef } from 'react';
import { atWork, layerTone, type Layer, type LayerStatus, type Stack, type Tone } from '../reviewApi.ts';
import { reviewHash } from '../reviewCalls.ts';
import { Icon } from '../icons.tsx';
import { look } from '../agents.ts';
import { Popover } from '../ModelPicker.tsx';

/** What a layer is waiting on, in a few words. */
export function layerLine(l: Layer): string {
  const d = l.dispatch;
  if (l.status === 'merged') return 'Merged';
  if (l.status === 'closed') return 'Closed on GitHub';
  if (l.status === 'skipped') return "Skipped · won't merge";
  if (l.status === 'fixing' && d?.kind === 'github') return 'Changes requested · waiting on its author';
  if (l.status === 'fixing' && d && !atWork(d)) {
    // The rail is narrow, and the words that matter come first: whose question it is stands in the layer's band.
    if (d.asks) return 'Needs your answer';
    return `${d.phase === 'queued' ? 'Queued for' : 'Sent to'} ${d.targetAgent ? look(d.targetAgent).name : 'the agent'}`;
  }
  if (l.status === 'fixing') return `${d?.targetAgent ? look(d.targetAgent).name : 'The agent'} is ${d?.kind === 'merge' ? 'merging up to here' : `fixing${d?.findings.length ? ` ${d.findings.length}` : ''}`}`;
  if (l.status === 'rereview') return l.open ? `Came back · ${l.open} open` : 'Came back';
  if (d?.state === 'no-push') return 'Finished without a push';
  if (l.needs === 'merging') return 'Merging on GitHub';
  if (l.needs === 'queued') return 'In the merge queue';
  if (l.needs === 'retarget') return 'Needs retargeting';
  if (l.needs === 'restack') return 'Needs a restack';
  if (l.needs === 'conflict') return 'Conflicts';
  if (l.status === 'changes') return `${l.open} finding${l.open === 1 ? '' : 's'} to send`;
  if (l.status === 'approved') return l.gates.every((g) => g.ok) ? 'Reviewed · ready to merge' : 'Reviewed';
  return l.draft ? 'To review · draft' : 'To review';
}

export function Dot({ tone, size = 'md' }: { tone: Tone; size?: 'sm' | 'md' }) {
  return (
    <span className={`sdot ${tone} ${size}`} aria-hidden>
      {(tone === 'ready' || tone === 'merged') && <Icon name="check" size={size === 'sm' ? 9 : 11} />}
    </span>
  );
}

function useIntoView<T extends HTMLElement>(on: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (on) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [on]);
  return ref;
}

/** A layer's second line in the rail: its number, and only what's out of the ordinary (a hollow mark says it's unread). */
function railFacts(l: Layer, under: Layer | null): { text: string; tone?: string }[] {
  const name = (x: Layer) => x.role || `#${x.pr}`;
  return [
    ...(l.role ? [{ text: `#${l.pr}` }] : []),
    ...(under ? [{ text: `on ${name(under)}` }] : []),
    ...(l.state === 'open' && l.checks.fail > 0 ? [{ text: `${l.checks.fail} check${l.checks.fail === 1 ? '' : 's'} failing`, tone: 'bad' }] : l.state === 'open' && l.checks.pending > 0 ? [{ text: `${l.checks.pending} check${l.checks.pending === 1 ? '' : 's'} running` }] : []),
    ...(l.state === 'open' && l.draft ? [{ text: 'Draft' }] : []),
    ...(l.status === 'unreviewed' ? [] : [{ text: layerLine(l), tone: layerTone(l) }]),
  ];
}

function RailRow({ l, under, on, onPick }: { l: Layer; under: Layer | null; on: boolean; onPick: () => void }) {
  const ref = useIntoView<HTMLButtonElement>(on);
  const label = l.role || `#${l.pr}`;
  const facts = railFacts(l, under);
  return (
    <li>
      <button ref={ref} className={`rail-row ${on ? 'on' : ''}`} aria-current={on ? 'page' : undefined} aria-label={`${l.role ? `${l.role} #${l.pr}` : label}: ${l.title} · ${layerLine(l)}${l.checks.fail && l.state === 'open' ? ` · ${l.checks.fail} failing` : ''}`} title={`${label} · ${l.title} · ${layerLine(l)}`} onClick={onPick}>
        <span className="rail-node">
          <Dot tone={layerTone(l)} size="sm" />
        </span>
        <span className="rail-short mono">{label}</span>
        <span className="rail-text">
          <span className="rail-title">{l.title}</span>
          <span className="rail-facts">
            {!l.role && <span className="mono">#{l.pr}</span>}
            {l.role && <span className="mono">{l.role}</span>}
            {facts.map((f) => (
              <span key={f.text} className={f.tone}>
                {f.text}
              </span>
            ))}
          </span>
        </span>
      </button>
    </li>
  );
}

/**
 * Beside the overview and every layer, in the same place as you move: the stack from its top layer
 * down to the branch it lands in. You review upwards. Where there's no room for titles it's the
 * marks and labels alone.
 */
export function StackRail({ stack, pr, onPick }: { stack: Stack; pr: number | null; onPick: (pr: number | null) => void }) {
  return (
    <nav className="stack-rail" aria-label="Layers" data-rove="button">
      <button className={`rail-row top ${pr === null ? 'on' : ''}`} aria-current={pr === null ? 'page' : undefined} aria-label="Stack overview" title="Stack overview" onClick={() => onPick(null)}>
        <span className="rail-node">
          <Icon name="queue" size={14} />
        </span>
        <span className="rail-text">Overview</span>
      </button>
      <ol reversed>
        {stack.layers.map((l, i) => ({ l, under: forkUnder(stack, i) })).reverse().map(({ l, under }) => (
          <RailRow key={l.pr} l={l} under={under} on={l.pr === pr} onPick={() => onPick(l.pr)} />
        ))}
      </ol>
      <p className="rail-trunk">
        <span className="rail-node" aria-hidden>
          <Icon name="branch" size={13} />
        </span>
        <span className="mono ellipsis">{stack.trunk}</span>
      </p>
    </nav>
  );
}

/** The layer this one sits on, when it isn't the one before it: the stack branches here. */
export function forkUnder(stack: Stack, i: number): Layer | null {
  const under = stack.layers.find((x) => x.headRef === stack.layers[i].baseRef);
  return i > 0 && under && under.pr !== stack.layers[i - 1].pr ? under : null;
}

/** A phone's place in the stack, over the layer's title: which one, of how many, on what. It opens them all, trunk at the bottom. */
export function LayerPicker({ stack, layer, onNavigate }: { stack: Stack; layer: Layer; onNavigate: (pr: number | null) => void }) {
  const order = stack.layers.filter((l) => l.state !== 'closed');
  const name = (l: Layer) => l.role || `#${l.pr}`;
  const at = order.findIndex((l) => l.pr === layer.pr);
  const under = stack.layers.find((l) => l.headRef === layer.baseRef);
  if (order.length < 2) return <p className="crumb">{name(layer)}</p>;
  return (
    <div className="crumb">
      <Popover
        label={
          <>
            <span className="ellipsis">
              {name(layer)}
              {at >= 0 && ` · ${at + 1} of ${order.length}`} · on {under ? name(under) : layer.baseRef}
            </span>
            <Icon name="chevron-down" size={12} />
          </>
        }
        className="layer-picker"
        up={false}
        title="Layers in this stack"
        menu="Layers in this stack"
      >
        {(close) => (
          <div className="review-menu layer-menu">
            {order.toReversed().map((l) => (
              <button key={l.pr} role="menuitemradio" aria-checked={l.pr === layer.pr} onClick={() => (close(), l.pr !== layer.pr && onNavigate(l.pr))}>
                <Dot tone={layerTone(l)} size="sm" />
                <span className="grow">
                  <span className="t">{l.title}</span>
                  <span className="hint">
                    {name(l)}
                    {railFacts(l, null)
                      .filter((f) => f.text !== `#${l.pr}`)
                      .map((f) => ` · ${f.text}`)}
                  </span>
                </span>
                {l.pr === layer.pr && <Icon name="check" size={14} />}
              </button>
            ))}
            <p className="hint mono">{stack.trunk}</p>
          </div>
        )}
      </Popover>
    </div>
  );
}
