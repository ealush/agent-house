/** A concrete path a route's pattern matches: each capture filled with a plausible value. */
export function sample(r: { path: RegExp }): string {
  let s = r.path.source.replace(/^\^|\$$/g, '').replace(/\\\//g, '/');
  s = s.replace(/\[[^\]]*\](\{\d+,\d+\}|\+|\*)?/g, (_, q) => (q ? 'x1' : 'x'));
  s = s.replace(/\\d(\{\d+,\d+\}|\+)/g, '7').replace(/\\w(\{\d+,\d+\}|\+)/g, 'x1');
  // Innermost groups first: an optional part is left out, a group is its first alternative.
  for (let prev = ''; prev !== s; ) {
    prev = s;
    s = s.replace(/\(\?:[^()]*\)\?/g, '').replace(/\((?:\?:)?([^()|]*)(\|[^()]*)?\)/g, '$1');
  }
  return s;
}
