// One HTTP/2 request over a socket. Apple's push service takes nothing older, and a Worker has no
// HTTP/2 client it promises: `node:http2` isn't there, and what `fetch` speaks to a server is up to
// Cloudflare. A socket is documented, so this writes the frames itself (RFC 9113, RFC 7541).
//
// Only what one small request needs: no second stream, no push, no header compression of ours. Of
// the answer it reads the status and the body.

export type Socket = { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array>; close(): Promise<void> };
export type Answer = { status: number; body: string };

const DATA = 0x0, HEADERS = 0x1, RST_STREAM = 0x3, SETTINGS = 0x4, PUSH_PROMISE = 0x5, PING = 0x6, GOAWAY = 0x7, CONTINUATION = 0x9;
const ACK = 0x1, END_STREAM = 0x1, END_HEADERS = 0x4, PADDED = 0x8, PRIORITY = 0x20;
/** The largest frame either side may send before the other says otherwise, and nobody does here. */
const MAX_FRAME = 16_384;
/** Apple's answers are a line of JSON. */
const MAX_BODY = 8_192;
const MAX_HEADERS = 16_384;

const utf8 = new TextEncoder();

function join(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function frame(type: number, flags: number, stream: number, payload: Uint8Array = new Uint8Array()): Uint8Array<ArrayBuffer> {
  const n = payload.length;
  return join(new Uint8Array([n >> 16, (n >> 8) & 255, n & 255, type, flags, (stream >>> 24) & 127, (stream >> 16) & 255, (stream >> 8) & 255, stream & 255]), payload);
}

/** RFC 7541, 5.1 and 5.2: a length in seven bits or more, then the bytes as they are. */
function literal(s: string): Uint8Array {
  const bytes = utf8.encode(s);
  const head: number[] = [];
  if (bytes.length < 127) head.push(bytes.length);
  else {
    head.push(127);
    let rest = bytes.length - 127;
    for (; rest >= 128; rest >>= 7) head.push((rest & 127) | 128);
    head.push(rest);
  }
  return join(new Uint8Array(head), bytes);
}

/** Every header spelled out and marked never to be kept (6.2.3): one of them signs for the app. */
export function headerBlock(headers: Record<string, string>): Uint8Array {
  return join(...Object.entries(headers).flatMap(([name, value]) => [new Uint8Array([0x10]), literal(name.toLowerCase()), literal(value)]));
}

/** The statuses with an entry of their own in the static table (RFC 7541, appendix A). */
const STATUS: Record<number, number> = { 8: 200, 9: 204, 10: 206, 11: 304, 12: 400, 13: 404, 14: 500 };

/** The status alone: `:status` comes before every other header (RFC 9113, 8.3), so the first field is it. */
export function statusOf(block: Uint8Array): number {
  let at = 0;
  // A change of the table's size may come first; it's never used here.
  while (((block[at] ?? 0) & 0xe0) === 0x20) {
    const more = (block[at++]! & 31) === 31;
    if (more) while ((block[at++] ?? 0) & 128);
  }
  const first = block[at++] ?? 0;
  if (first & 0x80) {
    const known = STATUS[first & 127];
    if (known) return known;
    throw new Error('http2: an answer without a status');
  }
  // With its name in the static table (8 to 14, any of them ":status") or spelled out.
  const index = first & (first & 0x40 ? 63 : 15);
  const text = () => {
    const length = block[at++] ?? 0;
    const bytes = block.subarray(at, (at += length & 127));
    if ((length & 127) === 127) throw new Error('http2: an answer without a status');
    return length & 128 ? huffmanDigits(bytes) : new TextDecoder().decode(bytes);
  };
  if (index === 0 ? text() !== ':status' : index < 8 || index > 14) throw new Error('http2: an answer without a status');
  const status = text();
  if (!/^[1-5]\d\d$/.test(status)) throw new Error('http2: an answer without a status');
  return Number(status);
}

/** The digits of RFC 7541's Huffman code (appendix B), all a status has: five bits for 0 to 2, six for the rest. */
function huffmanDigits(bytes: Uint8Array): string {
  let bits = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  let out = '';
  while (bits.length >= 5 && !/^1+$/.test(bits)) {
    const five = parseInt(bits.slice(0, 5), 2);
    const six = parseInt(bits.slice(0, 6).padEnd(6, '1'), 2);
    if (five <= 2) [out, bits] = [out + five, bits.slice(5)];
    else if (six >= 25 && six <= 31) [out, bits] = [out + (six - 22), bits.slice(6)];
    else return '';
  }
  return out;
}

/** What a frame carries once its padding and priority are off. */
function content(flags: number, payload: Uint8Array): Uint8Array {
  const from = (flags & PADDED ? 1 : 0) + (flags & PRIORITY ? 5 : 0);
  const to = payload.length - (flags & PADDED ? (payload[0] ?? 0) : 0);
  if (from > to) throw new Error('http2: a frame longer than itself');
  return payload.subarray(from, to);
}

/** POSTs `body` and reads the answer. The socket is this request's alone, and is closed however it ends. */
export async function post(socket: Socket, authority: string, path: string, headers: Record<string, string>, body: Uint8Array, ms = 10_000): Promise<Answer> {
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  let late: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => (late = setTimeout(() => reject(new Error('http2: no answer in time')), ms)));
  const talk = async (): Promise<Answer> => {
    if (body.length > MAX_FRAME) throw new Error('http2: a body too long for one frame');
    // A table of no size, so the answer spells its headers out, and no pushes.
    const settings = new Uint8Array([0, 1, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0]);
    await writer.write(join(
      utf8.encode('PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n'),
      frame(SETTINGS, 0, 0, settings),
      frame(HEADERS, END_HEADERS, 1, headerBlock({ ':method': 'POST', ':scheme': 'https', ':authority': authority, ':path': path, ...headers })),
      frame(DATA, END_STREAM, 1, body),
    ));
    let buffered: Uint8Array = new Uint8Array();
    let status = 0;
    let block: Uint8Array | null = null;
    let ends = false;
    const said: Uint8Array[] = [];
    let length = 0;
    const answer = (): Answer => ({ status, body: new TextDecoder().decode(join(...said)) });
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error('http2: closed before an answer');
      buffered = join(buffered, value);
      while (buffered.length >= 9) {
        const size = (buffered[0]! << 16) | (buffered[1]! << 8) | buffered[2]!;
        if (size > MAX_FRAME) throw new Error('http2: a frame over the limit');
        if (buffered.length < 9 + size) break;
        const type = buffered[3]!;
        const flags = buffered[4]!;
        const stream = ((buffered[5]! & 127) << 24) | (buffered[6]! << 16) | (buffered[7]! << 8) | buffered[8]!;
        const payload = buffered.slice(9, 9 + size);
        buffered = buffered.slice(9 + size);
        // Nothing may come between a header block's frames.
        if (block && type !== CONTINUATION) throw new Error('http2: a header block broken off');
        if (type === SETTINGS && !(flags & ACK)) await writer.write(frame(SETTINGS, ACK, 0));
        else if (type === PING && !(flags & ACK)) await writer.write(frame(PING, ACK, 0, payload));
        else if (type === PUSH_PROMISE) throw new Error('http2: a push, which was refused');
        else if (type === GOAWAY) {
          // The last stream it will answer: ours still counts if it says so. Else its words say why
          // the connection ends ({"reason":"…"}), and no status comes.
          const last = ((payload[0]! & 127) << 24) | (payload[1]! << 16) | (payload[2]! << 8) | payload[3]!;
          if (!(last >= 1)) return { status: 0, body: new TextDecoder().decode(payload.subarray(8)) };
        }
        else if (stream === 1 && type === RST_STREAM) throw new Error('http2: the request was reset');
        else if (stream === 1 && (type === HEADERS || type === CONTINUATION)) {
          if (type === HEADERS) [block, ends] = [content(flags, payload), !!(flags & END_STREAM)];
          else if (!block) throw new Error('http2: a header block without a start');
          else block = join(block, payload);
          if (block.length > MAX_HEADERS) throw new Error('http2: headers over the limit');
          if (flags & END_HEADERS) {
            // Trailers, after the body, say nothing more; "100 Continue" isn't the answer yet.
            if (status < 200) status = statusOf(block);
            block = null;
            if (ends && status >= 200) return answer();
          }
        } else if (stream === 1 && type === DATA) {
          if (status < 200) throw new Error('http2: a body before its status');
          const part = content(flags & ~PRIORITY, payload);
          length += part.length;
          if (length > MAX_BODY) throw new Error('http2: an answer over the limit');
          said.push(part);
          if (flags & END_STREAM) return answer();
        }
      }
    }
  };
  try {
    return await Promise.race([talk(), timeout]);
  } finally {
    clearTimeout(late);
    // Not waited for: closing one that never opened may never be done, and the answer is known.
    void socket.close().catch(() => {});
  }
}
