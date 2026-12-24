// What this package uses of Cloudflare's runtime (https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/).
declare module 'cloudflare:sockets' {
  type Connected = import('./h2.ts').Socket & { opened: Promise<unknown>; closed: Promise<void> };
  export function connect(address: { hostname: string; port: number }, options: { secureTransport: 'on' | 'off' }): Connected;
}
