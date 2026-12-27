/** Where a row dragged `dy` px from its place lands, the rows being these tall: past another once it's over that one's middle. */
export function dropAt(rows: number[], from: number, dy: number): number {
  const step = Math.sign(dy);
  let to = from;
  for (let past = 0; step && rows[to + step] !== undefined; to += step) {
    if (Math.abs(dy) <= past + rows[to + step] / 2) break;
    past += rows[to + step];
  }
  return to;
}
