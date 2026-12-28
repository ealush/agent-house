// Dispatch from typed content to components: part type → renderer here, tool name
// → web/gui/tools.tsx, widget type → web/gui/widgets.tsx. No string matching on prose.
import { memo, useState, type ReactNode } from 'react';
import type { Part, ToolResult } from '../../server/feed/schema.ts';
import type { Item } from './reducer.ts';
import { Markdown } from './Markdown.tsx';
import { WidgetView } from './widgets.tsx';
import { Reasoning, ToolGroup, type Step } from './tools.tsx';
import { useGui } from './context.ts';
import { placeUploads, type Upload } from '../uploads.ts';
import { namePictures } from '../uploadNames.ts';
import { Icon } from '../icons.tsx';
import { Pictures, type Picture } from './Gallery.tsx';

type PartOf<T extends Part['type']> = Extract<Part, { type: T }>;
type PartRenderers = { [T in Part['type']]: (p: PartOf<T>, writing?: boolean, asks?: string) => ReactNode };

const PARTS: PartRenderers = {
  text: (p, writing, asks) => <Markdown text={p.text} points writing={writing} asks={asks} />,
  reasoning: (p) => <Reasoning text={p.text} />,
  media: (p) => <Pictures pictures={[{ src: p.src, name: p.alt || 'Picture' }]} natural />,
  widget: (p) => <WidgetView widget={p.widget} />,
  notice: (p) => <div className={`notice ${p.kind}`}>{p.text}</div>,
  // Folded into their call by the reducer; never shown on their own.
  tool_result: () => null,
  tool_call: () => null,
};


/**
 * Your message: what you attached drawn above your words (with the pictures it carries as
 * parts of their own, so they all open together), and each attachment as a chip where you put it.
 */
export function UserParts({ parts, mine }: { parts: Part[]; mine?: boolean }) {
  // Pasted into the agent's terminal, a picture has no name: it goes by its place.
  const media = parts.flatMap((p) => (p.type === 'media' ? [p] : [])).map((p, i, all) => ({ src: p.src, name: p.alt || (all.length > 1 ? `Picture ${i + 1}` : 'Picture') }));
  const texts = parts.flatMap((p) => (p.type === 'text' ? [p.text] : []));
  const rest = parts.filter((p) => p.type !== 'text' && p.type !== 'media');
  return (
    <>
      {texts.length ? texts.map((t, i) => <UserText key={i} text={t} pictures={i === 0 ? media : []} mine={mine} />) : <UserText text="" pictures={media} />}
      {rest.map((p, i) => <PartView key={i} part={p} />)}
    </>
  );
}

/**
 * Your message's text, with what you attached drawn above it, and as a chip where you put it:
 * a picture the agent took out of your words ("[Image #1]") too, which opens it.
 */
export function UserText({ text, pictures = [], mine }: { text: string; pictures?: Picture[]; mine?: boolean }) {
  const gui = useGui();
  const [open, setOpen] = useState<number | null>(null);
  const named = namePictures(text, pictures.length);
  const { uploads, text: placed } = placeUploads(named.text, new Set(named.tokens));
  if (!uploads.length && !pictures.length) return <Markdown text={text} mine={mine} />;
  // A picture that can't be shown from here is a file by its name.
  const pictured = (u: Upload) => u.image && !!gui.fileUrl(u.path);
  const uploaded = uploads.filter(pictured).map((u) => ({ src: gui.fileUrl(u.path), name: u.name }));
  const images = [...uploaded, ...pictures];
  const files = uploads.filter((u) => !pictured(u));
  // Each picture's chip: its place among the pictures, after the uploaded ones.
  const shots = new Map(named.tokens.map((t, k) => [t, uploaded.length + k]));
  const tokens = new Set([...uploads.map((u) => `@${u.token}`), ...named.tokens.map((t) => `@${t}`)]);
  // Only the files (a picture sent alone): the tiles say it all.
  const rest = placed.replace(/(?<=^|\s)@\S+/g, (t) => (tokens.has(t) ? '' : t)).trim() ? placed : '';
  return (
    <>
      <div className="user-images">
        <Pictures pictures={images} open={open} onOpen={setOpen} />
        {files.map((u, i) => (
          <a key={i} className="user-file" href={gui.fileUrl(u.path) || undefined} target="_blank" rel="noreferrer noopener" title={u.path}>
            <Icon name="files" size={14} /> {u.name}
          </a>
        ))}
      </div>
      {rest && <Markdown text={rest} uploads={new Map(uploads.map((u) => [u.token, u.path]))} pictures={shots} onPicture={setOpen} mine={mine} />}
    </>
  );
}

/** `writing`: its turn is still going, and nothing came after it yet. */
export function PartView({ part, writing, asks }: { part: Part; writing?: boolean; asks?: string }) {
  return <>{(PARTS[part.type] as (p: Part, writing?: boolean, asks?: string) => ReactNode)(part, writing, asks)}</>;
}

/** A turn's items as they're drawn: what it thought and did between two things it said is one group of steps. */
export type Group = { key: string; item: Item } | { key: string; steps: Item[] };
const isStep = (item: Item) => item.kind === 'tools' || item.part.type === 'reasoning';
export function grouped(items: Item[]): Group[] {
  const out: Group[] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (!isStep(item)) out.push({ key: item.key, item });
    else if (last && 'steps' in last) last.steps.push(item);
    else out.push({ key: item.key, steps: [item] });
  }
  return out;
}

/** Whether `item`'s tool calls have the same results in both: the only ones it draws. */
export const sameResults = (item: Item, a: Record<string, ToolResult>, b: Record<string, ToolResult>) =>
  a === b || item.kind !== 'tools' || item.calls.every((c) => a[c.id] === b[c.id]);

const stepsOf = (items: Item[]): Step[] =>
  items.flatMap((i): Step[] => (i.kind === 'tools' ? i.calls : i.part.type === 'reasoning' ? [{ id: i.key, thought: i.part.text }] : []));

/** `newest`: the last thing in a turn that's still going, so its latest step stays in view; `since`: when that turn began, where the step says that it's going (tools.tsx). `asks`: the session a question it ends in is answered to (ClosingAsk.tsx). */
type GroupProps = { group: Group; results: Record<string, ToolResult>; newest?: boolean; since?: number; asks?: string };
const itemsOf = (g: Group) => ('steps' in g ? g.steps : [g.item]);
/** Memoized: a turn that grew draws its new item, and a result draws the call it answers. */
export const GroupView = memo(
  function GroupView({ group, results, newest, since, asks }: GroupProps) {
    if (!('steps' in group)) return group.item.kind === 'part' ? <PartView part={group.item.part} writing={newest} asks={asks} /> : null;
    return <ToolGroup steps={stepsOf(group.steps)} results={results} newest={newest} since={since} />;
  },
  (a: GroupProps, b: GroupProps) => {
    const [x, y] = [itemsOf(a.group), itemsOf(b.group)];
    return a.newest === b.newest && a.since === b.since && a.asks === b.asks && x.length === y.length && x.every((item, i) => item === y[i] && sameResults(item, a.results, b.results));
  },
);
