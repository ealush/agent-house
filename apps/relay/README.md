# The relay

Passes alerts from people's own hosts to Apple, for the App Store app, which Apple lets only its
developer's key alert. A Cloudflare Worker. You don't need it to run `ah`, and a host with an Apple
key of its own (`apns` in `config.json`) never uses it.

**So far: the way to Apple.** Nothing is deployed, and no host sends anything here yet.

| File | What it does |
|---|---|
| `src/h2.ts` | One HTTP/2 request over a socket |
| `src/apple.ts` | Apple's signing token, and the one alert the relay ever sends |
| `src/tls.ts` | The socket to Apple, which refuses a certificate that isn't Apple's |
| `src/ticket.ts` | Opens a ticket: a phone's device token, sealed for this relay and one host ([the format](../../packages/protocol/README.md#alerts-through-the-relay)) |
| `src/check.ts` | A Worker of its own: can a Worker reach Apple, and which way? |

What Apple is given says nothing about you: always "Agent House: Something needs a look", and a
sealed box only the phone can open. The device's token, the signature and the key are never logged.

## Two ways to Apple

Apple's push service takes HTTP/2 only.

- **`socket`**: this code speaks it over `connect()`, which Cloudflare documents. A connection lasts
  one alert.
- **`fetch`**: Cloudflare's network speaks it for the Worker once deployed, by
  [a member's word](https://github.com/cloudflare/workerd/issues/4841) and not their documentation;
  someone there saw it refused. In the runtime on your own machine it never works.

## Is it reachable once deployed?

For the owner of the Cloudflare account, once, before the relay is deployed. It has no key, no secret,
and sends nobody anything. From `apps/relay`:

```sh
pnpm dlx wrangler@4.173.1 deploy -c wrangler.check.jsonc   # signs you in, and prints its address
curl https://agent-house-relay-check.<your subdomain>.workers.dev/check
pnpm dlx wrangler@4.173.1 delete -c wrangler.check.jsonc
```

Go on only with a way that says `true` twice: `"reaches"`, Apple answers, and `"refuses bad certificates"`,
a server that can't prove its name is refused. The app's signature and phones' tokens go this way, so
one that takes any certificate is no way at all, however well it reaches Apple.

## Working on it

```sh
pnpm install     # in apps/relay: its packages are its own, and no `ah` install downloads them
pnpm typecheck
pnpm test        # in Cloudflare's runtime on this machine, against a stand-in for Apple; no account
```
