// Points: a list in a reply whose every item starts in bold, or with a pull request's name. Its
// items get a mark to press and, for a pull request, how it stands now (gui/Points.tsx). The app
// reads them by the same cases, packages/protocol/points-cases.json. Loaded with conversations.
import { pullOf, type MdNode as Node, type PullRef } from './pullLinks.ts';

export type MdNode = Omit<Node, 'children'> & { ordered?: boolean; checked?: boolean | null; data?: { hName?: string; hProperties?: Record<string, unknown> }; children?: MdNode[] };

/** `pull`: the one pull request its lead names. `apart`: the lead ends there, so the rest may stand under it. */
export type Point = { lead: MdNode[]; rest: MdNode[]; apart: boolean; pull: PullRef | null };

/** A parenthesis longer than this is more than a name: it's the rest. */
const PAREN_MAX = 60;
const ENDS = /[.:!?…]\s*$/;
/** What ends a lead after its bold: a colon, or a dash with a space on either side. */
const MARK = /^\s*:(?=\s|$)|^\s+[—–-](?=\s|$)/;

export const words = (n: MdNode): string => (n.type === 'break' ? '\n' : (n.value ?? (n.children ?? []).map(words).join('')));
const said = (list: MdNode[]) => list.map(words).join('');
const text = (value: string): MdNode => ({ type: 'text', value });
const pullIn = (n: MdNode) => (n.type === 'link' ? pullOf(n.url ?? '') : null);
/** Bold, or a link that is. */
const bold = (n: MdNode | undefined): boolean => n?.type === 'strong' || (n?.type === 'link' && n.children?.length === 1 && n.children[0].type === 'strong');

function pullsIn(list: MdNode[], out: PullRef[] = []): PullRef[] {
  for (const n of list) {
    const p = pullIn(n);
    if (p && !out.some((o) => o.number === p.number && o.repo.toLowerCase() === p.repo.toLowerCase())) out.push(p);
    pullsIn(n.children ?? [], out);
  }
  return out;
}

/** The first `n` letters of a run of inlines, and the others; null when that cuts through code, a link or bold. */
function cut(list: MdNode[], n: number): [MdNode[], MdNode[]] | null {
  const head: MdNode[] = [];
  for (let i = 0; i < list.length; i++) {
    if (n <= 0) return [head, list.slice(i)];
    const size = words(list[i]).length;
    if (size <= n) {
      head.push(list[i]);
      n -= size;
      continue;
    }
    if (list[i].type !== 'text') return null;
    const v = list[i].value ?? '';
    return [[...head, text(v.slice(0, n))], [text(v.slice(n)), ...list.slice(i + 1)]];
  }
  return [head, []];
}

/** An item's opening as a point; null when it starts another way. */
export function pointOf(item: MdNode): Point | null {
  const p = item.children?.[0];
  if (typeof item.checked === 'boolean' || p?.type !== 'paragraph' || !p.children?.length) return null;
  const all = p.children;
  let at = 0;
  if (!bold(all[0])) {
    if (!pullIn(all[0])) return null;
    // "#109 **The guide**", "#109: **The guide**": the name belongs to the bold after it.
    if (all[1]?.type === 'text' && /^\s*[:—–-]?\s*$/.test(words(all[1])) && bold(all[2])) at = 2;
  }
  let lead = all.slice(0, at + 1);
  let rest = all.slice(at + 1);
  const named = pullsIn(lead);
  let after = said(rest);
  const broke = /^[^\S\n]*\n/.test(after);
  let apart = ENDS.test(said(lead)) || broke;
  const take = (n: number): boolean => {
    const parts = cut(rest, n);
    if (!parts) return false;
    lead = [...lead, ...parts[0]];
    rest = parts[1];
    after = said(rest);
    return (apart = true);
  };
  if (!apart) {
    const paren = after.match(/^\s*\(([^()\n]*)\)(?:[.:]|\s+[—–-](?=\s)|(?=\s*$))?/);
    if (paren && paren[1].length <= PAREN_MAX) {
      const parts = cut(rest, paren[0].length);
      if (parts) for (const x of pullsIn(parts[0])) if (!named.some((o) => o.number === x.number && o.repo === x.repo)) named.push(x);
      // "(…)" and then the sentence goes on: it's part of that sentence.
      if (/(?:[.:]|[—–-]|\)$)$/.test(paren[0]) && (!paren[0].endsWith(')') || !after.slice(paren[0].length).trim())) take(paren[0].length);
    }
    const mark = after.match(MARK);
    if (!apart && mark) take(mark[0].length);
  }
  return { lead, rest, apart: apart && !!after.trim(), pull: named.length === 1 ? named[0] : null };
}

/** A list's points; null when it's a list as written. */
export function pointsOf(list: MdNode): Point[] | null {
  if (list.type !== 'list' || (list.children?.length ?? 0) < 2) return null;
  const out: Point[] = [];
  for (const item of list.children!) {
    const p = pointOf(item);
    if (!p) return null;
    out.push(p);
  }
  return out;
}

/** The space between a lead and what stands beside or under it is the page's, not the words'. */
function trimmed(list: MdNode[]): MdNode[] {
  let from = 0;
  while (list[from] && (list[from].type === 'break' || (list[from].type === 'text' && !words(list[from]).trim()))) from++;
  const [first, ...others] = list.slice(from);
  return !first ? [] : first.type === 'text' ? [text(words(first).trimStart()), ...others] : [first, ...others];
}

/**
 * A remark plugin, after what makes "#286" a link (barePulls.ts): a list of points gets the class
 * `points`, each item `point` with its pull request as `data-pull`, and a lead that ends there and
 * its rest a span each. The words are all there, in their order.
 */
export function remarkPoints() {
  return (tree: MdNode) => {
    for (const list of tree.children ?? []) {
      const points = pointsOf(list);
      if (!points) continue;
      list.data = { ...list.data, hProperties: { ...list.data?.hProperties, className: ['points'], ...(list.ordered ? {} : { role: 'list' }) } };
      list.children!.forEach((item, i) => {
        const p = points[i];
        item.data = { ...item.data, hProperties: { ...item.data?.hProperties, className: ['point'], ...(p.pull ? { 'data-pull': `${p.pull.repo}#${p.pull.number}` } : {}) } };
        if (!p.apart) return;
        const span = (name: string, children: MdNode[]): MdNode => ({ type: 'pointPart', data: { hName: 'span', hProperties: { className: [name] } }, children });
        // A space of its own between them: copied words stay apart.
        item.children![0].children = [span('point-lead', p.lead), text(' '), span('point-rest', trimmed(p.rest))];
      });
    }
  };
}
