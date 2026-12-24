// A socket to a server that proves it's the one named. Our signature and a phone's token go over it,
// so the runtime must refuse a certificate for another name, out of date, or from nobody it trusts:
// test/tls.test.ts pins that of this very call, and check.ts asks it of a deployed Worker.
import { connect } from 'cloudflare:sockets';
import { NoAnswer } from './certificates.ts';

export const openTls = (hostname: string, port = 443) => connect({ hostname, port }, { secureTransport: 'on' });

/** Resolves once a server has said something over TLS; rejects when it was refused, with `NoAnswer` when it isn't there. */
export async function talksTo(hostname: string, port = 443, ms = 6000): Promise<string> {
  const socket = openTls(hostname, port);
  // Its end is told on this one too, whoever listens.
  socket.closed.catch(() => {});
  try {
    try {
      await within(ms, socket.opened);
    } catch (err) {
      if (err instanceof NoAnswer) throw err;
      // The runtime has one message for a certificate it refused and a server that isn't there. It is
      // there if it can be connected to without TLS.
      const plain = connect({ hostname, port }, { secureTransport: 'off' });
      plain.closed.catch(() => {});
      await within(ms, plain.opened).catch(() => Promise.reject(new NoAnswer('not reached')));
      void plain.close().catch(() => {});
      throw new Error('the server is there, and its certificate was not taken');
    }
    const said = within(ms, socket.readable.getReader().read());
    socket.writable.getWriter().write(new TextEncoder().encode(`GET / HTTP/1.1\r\nhost: ${hostname}\r\nconnection: close\r\n\r\n`)).catch(() => {});
    const { value } = await said;
    if (!value?.length) throw new NoAnswer('closed without a word');
    return new TextDecoder().decode(value.slice(0, 12));
  } finally {
    // Not waited for: closing one that never opened may never be done.
    void socket.close().catch(() => {});
  }
}

async function within<T>(ms: number, p: Promise<T>): Promise<T> {
  let late: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => (late = setTimeout(() => reject(new NoAnswer('no answer in time')), ms)))]);
  } finally {
    clearTimeout(late);
  }
}
