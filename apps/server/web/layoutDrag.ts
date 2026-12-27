// What only split panes on screen do to a layout: a pane dragged or closed there. Loaded with them (Workspace.tsx).
import { type LayoutNode, type Path, nodeAt, replaceLeaf, closeLeaf, type PaneDir, samePath, type Side, dirSide, setAt, splitBeside, type DropWhere } from './layout.ts';

/**
 * Pull the pane out and dock it on an outer edge, spanning the workspace.
 * Dropping the bottom-right pane on the bottom edge puts it full width below.
 */
export function dockLeaf(root: LayoutNode, path: Path, dir: PaneDir): { layout: LayoutNode; path: Path } {
  const leaf = nodeAt(root, path);
  if (!leaf || leaf.type !== 'session' || path.length === 0) return { layout: root, path };
  const { axis, side } = dirSide(dir);
  const parent = nodeAt(root, path.slice(0, -1));
  if (path.length === 1 && parent?.type === 'split' && parent.direction === axis && path[0] === side) return { layout: root, path };
  const removed = closeLeaf(root, path);
  if (!removed) return { layout: root, path };
  return { layout: splitBeside(removed, leaf, side, axis), path: [side] };
}

/** Where a path points after the leaf at `from` is removed and its sibling takes the parent slot. */
function pathAfterClose(from: Path, to: Path): Path | null {
  if (from.length === 0) return null;
  if (to.length >= from.length && from.every((part, i) => to[i] === part)) return null;
  const parent = from.slice(0, -1);
  const other: Side = from[from.length - 1] === 'first' ? 'second' : 'first';
  const sibling = [...parent, other];
  if (to.length >= sibling.length && sibling.every((part, i) => to[i] === part)) return [...parent, ...to.slice(sibling.length)];
  return to;
}

/** Move the pane at `from` onto the pane at `to`. Center swaps the two sessions. */
export function moveLeafTo(root: LayoutNode, from: Path, to: Path, where: DropWhere): { layout: LayoutNode; path: Path } {
  if (samePath(from, to)) return { layout: root, path: from };
  const leaf = nodeAt(root, from);
  const target = nodeAt(root, to);
  if (!leaf || leaf.type !== 'session' || !target || target.type !== 'session') return { layout: root, path: from };
  if (where === 'center') {
    const layout = replaceLeaf(replaceLeaf(root, from, target.sessionKey), to, leaf.sessionKey);
    return { layout, path: to };
  }
  const dest = pathAfterClose(from, to);
  if (!dest) return { layout: root, path: from };
  const removed = closeLeaf(root, from);
  if (!removed) return { layout: root, path: from };
  const staying = nodeAt(removed, dest);
  if (!staying) return { layout: root, path: from };
  const { axis, side } = dirSide(where === 'left' ? 'left' : where === 'right' ? 'right' : where === 'top' ? 'up' : 'down');
  return { layout: setAt(removed, dest, splitBeside(staying, leaf, side, axis)), path: [...dest, side] };
}
