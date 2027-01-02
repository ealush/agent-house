import { memo, useMemo } from 'react';
import type { Components } from 'react-markdown';
import { resolveMention, useFileMentions } from '../mentions.ts';
import { MENTION_HREF, SESSION_HREF, remarkMentions, remarkSessionChips } from '../mentionLinks.ts';
// The renderer itself, not the lazy wrapper: this view is a lazy chunk already, and a transcript
// never shows its markdown unrendered.
import { MarkdownView as SharedMarkdown } from '../MarkdownView.tsx';
import { runsLanguage } from '../runsLanguage.ts';
import { CodeBlock } from './CodeBlock.tsx';
import { Point, PullChip } from './Points.tsx';
import { ClosingAsk, remarkClosingAsk } from './ClosingAsk.tsx';
import { useGui } from './context.ts';
import { QuoteBlock } from './QuoteBlock.tsx';
import { HostPicture } from './HostPicture.tsx';
import { decodedHref, linkedPath, mediaKind, remarkCodedPictures } from '../media.ts';
import { MermaidDiagram, fenceOf } from '../Mermaid.tsx';
import { pullOf, reviewable } from '../pullLinks.ts';
import { remarkPoints } from '../points.ts';
import { remarkRows } from '../tableRows.ts';
import { ReplyCell, ReplyTable, Writing } from './ReplyTable.tsx';
import { findBarePulls, remarkBarePulls, useKnownPulls } from '../barePulls.ts';
import { Icon } from '../icons.tsx';
import { LinkMarkIcon } from '../linkMarkIcon.tsx';
import { linkMark } from '../linkMarks.ts';
import { AgentLogo } from '../logos.tsx';
import { reviewOf } from '../reviewLinks.ts';

/**
 * Agent prose is already markdown: tables, links, lists and code come free.
 * Shares the hardened renderer; only link routing is GUI-specific.
 */
/** A picture's chip: its place among the message's pictures (`pictures`), not a path. */
const PICTURE = 'ah-picture:';

/** A fenced block: copyable (runnable in a live session), or a mermaid diagram. */
const pre: Components['pre'] = ({ children, node, dir }) => {
  const fence = fenceOf(node);
  const block = <CodeBlock runnable={runsLanguage(fence.language)} dir={dir}>{children}</CodeBlock>;
  return fence.language === 'mermaid' ? <MermaidDiagram code={fence.text} fallback={block} /> : block;
};

/** One for good: made anew while its source is looked for, the quote pressed would be gone. */
const blockquote: Components['blockquote'] = ({ node: _, ...quote }) => <QuoteBlock {...quote} />;

/** An item of a list of points has its mark; any other is as written. */
const li: Components['li'] = ({ node: _, ...item }) => (item.className === 'point' ? <Point {...item} /> : <li {...item} />);

const closingAsk = ({ uid, question, answers }: { uid: string; question: string; answers: string }) => <ClosingAsk uid={uid} question={question} answers={JSON.parse(answers)} />;

export const Markdown = memo(function Markdown({ text, points, writing = false, asks, mine, uploads, pictures, onPicture }: { text: string; /** An agent's answer: its lists of points, and its tables' rows, are drawn as such. */ points?: boolean; /** That answer isn't finished. */ writing?: boolean; /** The session a question it ends in is answered to: its answers stand under it. */ asks?: string; /** Your own words: a quote in them goes to where it's from. */ mine?: boolean; uploads?: Map<string, string>; pictures?: Map<string, number>; onPicture?: (at: number) => void }) {
  const gui = useGui();
  const m = gui.mentions;
  // "@path" naming a file that's there: a chip that opens it, here as in the composer. And
  // your attachments where you put them (`uploads`: token → its path on the host).
  const found = useFileMentions(m?.fs ?? null, m?.cwd, text);
  const files = new Map(m ? found.map((f) => [f.path, resolveMention(m.cwd, f.path)] as const) : []);
  for (const [token, path] of uploads ?? []) files.set(token, path);
  for (const [token, at] of onPicture ? (pictures ?? []) : []) files.set(token, `${PICTURE}${at}`);
  const sessionLookup = gui.sessions?.lookup;
  const home = gui.pulls?.home ?? null;
  // "#286" is a chip once the host says #286 is a pull request there (an older host can't: all are).
  const bare = useMemo(() => (home ? [...new Set(findBarePulls(text, home).map((p) => p.number))] : []), [home, text]);
  const knownPulls = useKnownPulls(home, bare, !!gui.pulls?.known);
  const knownKey = knownPulls ? [...knownPulls].join(',') : null;
  const key = [...files].map(([k, v]) => `${k}\t${v}`).sort().join('\n');
  const sessionKey = sessionLookup ? [...sessionLookup.values()].map((s) => `${s.uid}\t${s.title}`).sort().join('\n') : '';
  const plugins = useMemo(() => {
    // A picture's path written as code (as agents name their screenshots) draws it too.
    const out: NonNullable<Parameters<typeof SharedMarkdown>[0]['plugins']> = [remarkCodedPictures()];
    if (key) out.push(remarkMentions(new Map(key.split('\n').map((l) => l.split('\t') as [string, string]))));
    if (sessionLookup && sessionLookup.size > 0) out.push(remarkSessionChips(sessionLookup));
    // "#286": the session's repository's pull request, as GitHub links it (after the sessions' own "#<uid>").
    if (home && (knownKey === null || knownKey !== '')) out.push(remarkBarePulls(home, knownKey === null ? null : new Set(knownKey.split(',').map(Number))));
    // Last: a point is about the pull request its opening names, once that's a link.
    if (points) out.push(remarkPoints, remarkRows);
    if (asks) out.push(remarkClosingAsk(asks));
    return out;
  }, [key, sessionKey, home, knownKey, points, asks]);
  // Made once per message: a renderer made in render is a new element type each time, and React remounts
  // every link and code block under it (a code block's "copied" with them, and a pull request's open card).
  // So a link or a picture reads the context itself: that changes whenever any session's state does.
  const components = useMemo<Components>(
    () => ({
      // An agent's headings sit under the conversation's (its title is the page's h1, the
      // turns' its h2s): # is an h3, ## an h4, and so on, each still drawn at its own size.
      h1: ({ node: _, ...p }) => <h3 className="md-h1" {...p} />,
      h2: ({ node: _, ...p }) => <h4 className="md-h2" {...p} />,
      h3: ({ node: _, ...p }) => <h5 className="md-h3" {...p} />,
      h4: ({ node: _, ...p }) => <h6 className="md-h4" {...p} />,
      h5: ({ node: _, ...p }) => <h6 className="md-h4" {...p} />,
      h6: ({ node: _, ...p }) => <h6 className="md-h4" {...p} />,
      // A picture on the host draws (a relative one from the session's folder), and opens in
      // the viewer; one on the web stays its name, as the shared renderer has it.
      img: function Picture({ src = '', alt }) {
        const gui = useGui();
        const local = typeof src === 'string' ? (linkedPath(src) ?? (/^([a-z][\w+.-]*:|\/\/|#)/i.test(src) || !src ? null : decodedHref(src.replace(/[?#].*$/, '')))) : null;
        const path = local && gui.resolvePath(local);
        if (!path || mediaKind(path) !== 'image') return <span className="md-img">{alt ? `[image: ${alt}]` : '[image]'}</span>;
        const url = gui.media ? gui.media.url(path) : gui.fileUrl(path);
        if (!url) return <span className="md-img">[image: {alt || path}]</span>;
        const open = gui.media?.open ?? gui.mentions?.open;
        return (
          <HostPicture key={url} src={url} name={alt || path.slice(path.lastIndexOf('/') + 1)}>
            {(asking, onError) => (
              <a className="md-picture-link" href={url} title={path} onClick={(e) => {
                if (!open || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                e.preventDefault();
                open(path);
              }}>
                <img key={asking} className="md-picture" src={url} alt={alt ?? ''} loading="lazy" decoding="async" onError={onError} />
              </a>
            )}
          </HostPicture>
        );
      },
      pre,
      ...(mine ? { blockquote } : {}),
      ...(points ? { table: ReplyTable, td: ReplyCell } : {}),
      li,
      // Always here: added as the turn ends, it would make every link above it anew.
      ...{ 'closing-ask': closingAsk },
      a: function Link({ href = '', children }) {
        const gui = useGui();
        const m = gui.mentions;
        if (gui.sessions && href.startsWith(SESSION_HREF)) {
          const uid = decodeURIComponent(href.slice(SESSION_HREF.length));
          const info = gui.sessions.lookup.get(uid);
          return (
            <a
              dir="auto"
              className="mention-chip session-chip"
              href={`#${encodeURIComponent(uid)}`}
              title={`Open session ${info?.title ?? uid} (${uid})`}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                e.preventDefault();
                gui.sessions!.open(uid);
              }}
            >
              {info?.status && <span className={`dot ${info.status}`} />}
              {/* Where it goes: that session, so its agent's logo (a Chief's crown). */}
              {info?.role === 'chief' ? <span className="chip-mark">♛</span> : <AgentLogo id={info?.agent ?? null} size={13} />}
              <span>{children}</span>
            </a>
          );
        }
        // A review on this page's host: a chip with its title that opens it here.
        const rev = gui.reviews ? reviewOf(href, gui.reviews.origin) : null;
        if (gui.reviews && rev) {
          const label = gui.reviews.label(rev);
          const go = gui.reviews.open;
          const bare = [children].flat().join('') === href;
          return (
            <a dir="auto" className="mention-chip review-chip" href={href} title={`Open ${label} in Review`} onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              go(rev);
            }}>
              <Icon name="stack" size={13} />
              <span>{bare ? label : children}</span>
            </a>
          );
        }
        // A pull request in a repository this host reviews: how it stands, and its review, here.
        const pull = pullOf(href);
        if (gui.pulls && reviewable(gui.pulls.repos, pull)) return <PullChip pull={pull} href={href}>{children}</PullChip>;
        const named = href.startsWith(MENTION_HREF) ? decodeURIComponent(href.slice(MENTION_HREF.length)) : null;
        if (named?.startsWith(PICTURE) && onPicture) {
          const at = Number(named.slice(PICTURE.length));
          return (
            // The picture, in the gallery with the message's others.
            <a dir="auto" className="mention-chip file-chip" href={href} role="button" onClick={(e) => {
              e.preventDefault();
              onPicture(at);
            }}>
              <Icon name="picture" size={13} />
              <span>{children}</span>
            </a>
          );
        }
        if (href.startsWith(MENTION_HREF)) {
          const path = decodeURIComponent(href.slice(MENTION_HREF.length));
          // On a machine whose files aren't reached from here, it's its name.
          if (!m) return <a dir="auto" className="mention-chip file-chip" title={path}><Icon name="file" size={13} /><span>{children}</span></a>;
          return (
            // A link still: a new tab with a modifier, the preview with a plain click or tap.
            <a dir="auto" className="mention-chip file-chip" href={gui.fileUrl(path)} title={path} onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              m.open(path);
            }}>
              <Icon name={mediaKind(path) === 'image' ? 'picture' : 'file'} size={13} />
              <span>{children}</span>
            </a>
          );
        }
        // Files on the host (`/home/…`, `~/…`, `file://…`) open through the files API instead
        // of the web; pictures, video and sound in the media viewer, like a chip.
        const local = linkedPath(href);
        const path = local && gui.resolvePath(local);
        if (path && gui.media && mediaKind(path)) {
          const media = gui.media;
          return (
            <a dir="auto" href={media.url(path)} title={path} onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              media.open(path, e.currentTarget);
            }}>
              <LinkMarkIcon mark={mediaKind(path) === 'image' ? 'picture' : 'file'} />
              {children}
            </a>
          );
        }
        // Any other file opens in the viewer too (a Markdown document read as it's meant to be).
        if (path && m) {
          return (
            <a dir="auto" href={gui.fileUrl(path)} title={path} onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              m.open(path);
            }}>
              <LinkMarkIcon mark="file" />
              {children}
            </a>
          );
        }
        const to = path ? gui.fileUrl(path) : href;
        if (!to) return <>{children}</>;
        // Where it goes, before its words: GitHub, the web, a file.
        const mark = path ? 'file' : linkMark(href);
        // A pull request before the host has said which repositories it reviews: a click asks it for this one.
        const ask = pull && gui.pulls && !gui.pulls.repos ? gui.pulls.open : null;
        return (
          <a dir="auto" href={to} target="_blank" rel="noreferrer noopener" onClick={(e) => {
            if (!ask || !pull || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            ask(pull);
          }}>
            {mark && <LinkMarkIcon mark={mark} />}
            {children}
          </a>
        );
      },
    }),
    [onPicture, mine, points],
  );
  const drawn = <SharedMarkdown text={text} plugins={plugins} components={components} />;
  return points ? <Writing value={writing}>{drawn}</Writing> : drawn;
});

