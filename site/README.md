# The landing page

<https://ealush.com/agent-house/>, one static page.

```bash
node site/build.mjs            # builds site/dist
node site/build.mjs --serve    # and serves it at http://127.0.0.1:4173/agent-house/
```

| Path | What it is |
|---|---|
| `src/page.mjs` | All the words |
| `src/style.css`, `src/main.js` | Inlined into the page. It works without JavaScript |
| `assets/` | Pictures, fonts, agent logos |
| `build.mjs` | Node only, no packages. Fails on a missing or unused file, a link to a page or heading that isn't in this repository, and install steps that differ from the main README |

It goes live from `main` through [`site.yml`](../.github/workflows/site.yml).

## Changing it

- **Say only what is true today.** The facts come from [`docs/features.md`](../docs/features.md).
- **Pictures** are the real app on a demo host (`apps/ios/scripts/demo`), with demo names only. A picture is
  `img/<name>-<width>.avif` in a few widths, plus one `img/<name>.webp`. Below 700 px the page shows `<name>-s`,
  captured on a phone, never a shrunken desktop; `only` marks a picture that needs no phone version.
- **The first screen** is the app itself, drawn in HTML, with a session asking for permission. It is pink because
  something needs you, and answering takes the pink away. `main.js` sets `data-calm` (the color) and then
  `data-said` (the words); without JavaScript the answers are links and `:target` does both, so a change to one
  needs the other. From a keyboard, or with reduced motion, it changes at once.
- **Every screenshot stands on a field of color** (`mist`, `solid`, or the pale pink), so it reads as a picture of
  the app. Pressing one opens it larger, in a dialog `main.js` makes; without JavaScript it's a link to the picture.
- **The chapters** are the Inbox's own groups, in its order: Needs you, Working, Finished, Quiet. A new feature goes
  in the one where you'd meet it.
- **Keep Lighthouse at 100** in every category, on mobile and desktop. The page makes no request to any other
  site, and has no trackers.
- `assets/og.png` is the picture other sites show for a link to the page, 1200 × 630.
- **Fonts** are Rubik and JetBrains Mono, cut down to the characters on the page (SIL Open Font License; the full
  fonts and license are in [`apps/ios/App/Fonts`](../apps/ios/App/Fonts)). A new character may need a new cut:
  `pyftsubset`.
- **Agent logos** are the app's own, from `apps/server/web/logos.tsx`. The App Store badge is Apple's, unchanged.
