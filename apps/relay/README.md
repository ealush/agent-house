# The relay

Passes alerts from people's own hosts to Apple, for the App Store app, which Apple lets only its
developer's key alert. A Cloudflare Worker. You don't need it to run `ah`, and a host with an Apple
key of its own (`apns` in `config.json`) never uses it.

**Online, and not in use yet**: the app has its public keys, no host sends anything here, and no alert has gone
through it. Its address isn't a default anywhere: a host uses it once its owner sets `pushRelay`.

| File | What it does |
|---|---|
| `src/index.ts` | The one endpoint, its limits and its answers |
| `src/h2.ts` | One HTTP/2 request over a socket |
| `src/apple.ts` | Apple's signing token, and the two things the relay ever sends: one fixed alert, and a silent push |
| `src/tls.ts` | The socket to Apple, which refuses a certificate that isn't Apple's |
| `src/ticket.ts` | Opens a ticket: a phone's device token, sealed for this relay and one host ([the format](../../packages/protocol/README.md#alerts-through-the-relay)) |
| `src/check.ts` | A Worker of its own: can a Worker reach Apple, and which way? |
| `scripts/secrets.mjs` | Puts Apple's key and the sealing keys in |

What Apple is given says nothing about you: always "Agent House: Something needs a look", and a
sealed box only the phone can open.

## What it sees, and keeps

While it passes an alert on: the phone's device token, the address of the host that sent it, the
time, and whether it's an alert or a silent push. Not the words, the title, the host's or the session's
name, the size (always the same) or the phone's address.

It has no database and keeps nothing. It logs only Apple's word for a failure ("apple: 403
InvalidProviderToken"), never whose, and Cloudflare's own request log is off (`wrangler.jsonc`).
Cloudflare, whose machines it runs on, handles what it handles, and its rate limiter counts for about a
minute, by keyed hashes of the token and the address.

## The endpoint

`POST /v1/send`, `Authorization: Bearer <sender key>`, `{ "v": 1, "kind": "alert" | "quiet", "ticket", "box" }`
([the formats](../../packages/protocol/README.md#alerts-through-the-relay)).

| Answer | It means | The host |
|---|---|---|
| 200 | Apple took it | |
| 400 `bad_request`, 413 `too_large` | Not a request it knows | is newer or older than the relay |
| 401 `ticket` | Not opened: another host's, over 90 days old, or for a retired key | drops the ticket; the app makes another |
| 410 `gone` | Apple says the phone's token is dead | forgets the phone |
| 429 `slow_down` | Over 30 a minute for the phone or 240 for the address, or Apple says so | waits `Retry-After` seconds |
| 502 `apple` | Apple refused the relay, or wasn't reached | tries with the next alert |
| 503 `not_configured` | No secrets yet | |

The limits are Cloudflare's, so they're approximate and counted in each of its places. They protect
the phones and Apple's goodwill, not the free plan's 100,000 requests a day: a refused request is
one of them too.

## Two ways to Apple

Apple's push service takes HTTP/2 only.

- **`socket`**: this code speaks it over `connect()`, which Cloudflare documents. A connection lasts
  one alert.
- **`fetch`**: Cloudflare's network speaks it for the Worker once deployed, by
  [a member's word](https://github.com/cloudflare/workerd/issues/4841) and not their documentation;
  someone there saw it refused. In the runtime on your own machine it never works.

## Deploying it

For the owner of the Cloudflare and Apple accounts, from `apps/relay` after `pnpm install`.

1. **Does a deployed Worker reach Apple?** The check has no key and sends nobody anything.

   ```sh
   pnpm exec wrangler deploy -c wrangler.check.jsonc   # signs you in, and prints its address
   curl https://agent-house-relay-check.<your subdomain>.workers.dev/check
   pnpm exec wrangler delete -c wrangler.check.jsonc
   ```

   **Go on only with a way that says `true` twice**: `"reaches"`, Apple answers, and
   `"refuses bad certificates"`, a server that can't prove its name is refused. The app's signature and
   phones' tokens go this way, so one that takes any certificate is no way at all, however well it
   reaches Apple. If only `fetch` says both, set `WAY` to it in `wrangler.jsonc`.
2. **The relay:** `pnpm exec wrangler deploy`. It answers 503 until it has its secrets.
3. **The secrets**, one command. Apple's key goes from its file straight to Cloudflare: not onto the
   screen, not into the shell's history, not copied to disk.

   ```sh
   pnpm secrets ~/Downloads/AuthKey_XXXXXXXXXX.p8 --team <team id> --keep ~/relay-sealing-keys.json
   ```

   Best is a key Apple limits to this app and to production. The command makes two sealing keys and
   prints their public halves, which the app has built in. Move the file it names somewhere offline: the
   next sealing key is only there.

### Changing a sealing key

- **It may have leaked** (with it, someone holding a ticket can read the phone's token out of it): the
  same command with `--rotate --drop-last`. Every ticket ends at once; each phone gets alerts again
  after its app has been opened and made a new one, with the key it already has built in.
- **No hurry:** `--rotate` alone. The last key goes on opening its tickets. Put the two public halves
  it prints in the app's next release, and once most have it, run the command with `--drop-last`.

Either way the app's next release needs the new next key, or it has none to turn to the time after.
If Apple's key may have leaked, revoke it with Apple and run the command with a new one.

## Working on it

```sh
pnpm install     # in apps/relay: its packages are its own, and no `ah` install downloads them
pnpm typecheck
pnpm test        # in Cloudflare's runtime on this machine, against a stand-in for Apple; no account
```
