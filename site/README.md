# The landing page

<https://ealush.com/agent-house/>, one static page.

```bash
node site/build.mjs            # builds site/dist
node site/build.mjs --serve    # and serves it at http://127.0.0.1:4173/agent-house/
```

| Path | What it is |
|---|---|
| `src/page.mjs` | All the words and drawings |
| `src/style.css`, `src/main.js` | Inlined into the page. It works without JavaScript |
| `assets/` | Pictures, clips, fonts, agent logos |
| `build.mjs` | Node only, no packages. Fails on a missing or unused file, a link to a page or heading that isn't in this repository, and install steps that differ from the main README |

It goes live from `main` through [`site.yml`](../.github/workflows/site.yml).

## Changing it

- **Say only what is true today.** The facts come from [`docs/features.md`](../docs/features.md).
- **Pictures** are the real app on a demo host (`apps/ios/scripts/demo`), with demo names only. A picture is
  `img/<name>-<width>.avif` in a few widths, plus one `img/<name>.webp`. Add `<name>-s` for a phone version.
- **Clips** are `video/<name>.mp4` (H.264, no sound), with the picture of the same name under them.
- **Keep Lighthouse at 100** in every category, on mobile and desktop. The page makes no request to any other
  site, and has no trackers.
- `assets/og.png` is the picture other sites show for a link to the page, 1200 × 630.
- **Fonts** are Rubik and JetBrains Mono, cut down to the characters on the page (SIL Open Font License; the full
  fonts and license are in [`apps/ios/App/Fonts`](../apps/ios/App/Fonts)). A new character may need a new cut:
  `pyftsubset`.
- **Agent logos** are the app's own, from `apps/server/web/logos.tsx`. The App Store badge is Apple's, unchanged.
