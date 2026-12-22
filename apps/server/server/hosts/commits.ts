// Which of two commits of ah comes first, by this checkout's own history (hosts/drift.ts says it).
import { git } from '../git.ts';
import type { Order } from './drift.ts';

const SHA = /^[0-9a-f]{7,40}$/;

export class Commits {
  private repo: string;
  // What was once found of two commits stays so; one this checkout doesn't have can still be fetched.
  private known = new Map<string, Order>();
  constructor(repo: string) {
    this.repo = repo;
  }

  /** Where `theirs` is from `ours`; null when either isn't known. */
  async order(theirs: string | null | undefined, ours: string | null | undefined): Promise<Order | null> {
    if (!theirs || !ours || !SHA.test(theirs) || !SHA.test(ours)) return null;
    if (ours.startsWith(theirs) || theirs.startsWith(ours)) return { is: 'same' };
    const key = `${theirs} ${ours}`;
    const had = this.known.get(key);
    if (had) return had;
    // "ahead behind", of theirs: what only it has, and what only this one has.
    const counts = await git(this.repo, 'rev-list', '--left-right', '--count', `${theirs}...${ours}`).catch(() => '');
    const m = /^(\d+)\s+(\d+)$/.exec(counts.trim());
    if (!m) return { is: 'apart' };
    const [ahead, behind] = [Number(m[1]), Number(m[2])];
    const order: Order = ahead && behind ? { is: 'apart' } : ahead ? { is: 'ahead', by: ahead } : { is: 'behind', by: behind };
    if (this.known.size > 200) this.known.clear();
    this.known.set(key, order);
    return order;
  }
}
