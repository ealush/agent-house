// Does a way out of a Worker refuse a server that can't prove its name? For check.ts.

/** Nothing was heard, which says nothing of why: not a refusal. */
export class NoAnswer extends Error {}

/** badssl.com's servers, each with a certificate that must not be taken. */
const BAD = ['expired.badssl.com', 'wrong.host.badssl.com', 'self-signed.badssl.com'];

/**
 * Yes only when every one is refused. `talks` resolves for a server it spoke to, and rejects for one it
 * refused, or with `NoAnswer` when it can't tell that from one that isn't there. One after another: a
 * Worker may hold only six connections, and a seventh waits its turn.
 */
export async function refusesBadCertificates(talks: (host: string) => Promise<unknown>): Promise<{ refuses: boolean; said: Record<string, string> }> {
  const said: Record<string, string> = {};
  let refuses = true;
  for (const host of BAD) {
    try {
      await talks(host);
      said[host] = 'spoken to';
      refuses = false;
    } catch (err) {
      const unknown = err instanceof NoAnswer;
      said[host] = `${unknown ? 'unknown' : 'refused'}: ${(err as Error).message}`;
      if (unknown) refuses = false;
    }
  }
  return { refuses, said };
}
