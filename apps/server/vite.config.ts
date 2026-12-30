import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { FEATURES } from './server/features.ts';
import { featureSum } from './web/hostBehind.ts';
import { cleanCommit } from './cleanCommit.ts';

/**
 * The page's one blocking script (the theme, set before the first paint) as a hashed asset:
 * /assets is cached for a year, so a launch reads it from the cache instead of asking the
 * host for it (a round trip over Tailscale, ahead of everything else). In dev it's served
 * from web/ as is.
 */
function themeBoot(): Plugin {
  const source = readFileSync(new URL('./web/theme-boot.js', import.meta.url), 'utf8');
  const fileName = `assets/theme-boot-${createHash('sha256').update(source).digest('hex').slice(0, 10)}.js`;
  return {
    name: 'ah-theme-boot',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName, source });
    },
    // Before Vite reads the page, so it doesn't try (and warn) to bundle a classic script.
    transformIndexHtml: { order: 'pre', handler: (html) => html.replace('src="/theme-boot.js"', `src="/${fileName}" vite-ignore`) },
  };
}

/**
 * The page's own font (Rubik, Latin) asked for with the page, not once the stylesheet is parsed
 * and the first text laid out: it was found ~100 ms in, and the first screen's text swapped late.
 */
function fontPreload(): Plugin {
  return {
    name: 'ah-font-preload',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (_html, ctx) => {
        const font = Object.keys(ctx.bundle ?? {}).find((f) => /^assets\/rubik-latin-wght-normal-[\w-]+\.woff2$/.test(f));
        return font ? [{ tag: 'link', attrs: { rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: '', href: `/${font}` }, injectTo: 'head' }] : [];
      },
    },
  };
}

/**
 * The conversation's styles, which load with it (web/gui/styles.ts), named in the page: a browser
 * fetches them once it has nothing better to do, and the service worker keeps them with the page.
 */
function guiStylesAhead(): Plugin {
  return {
    name: 'ah-gui-styles',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (_html, ctx) => {
        const css = Object.keys(ctx.bundle ?? {}).find((f) => /^assets\/gui-[\w-]+\.css$/.test(f));
        if (!css) throw new Error('gui.css is not a file of its own any more (web/gui/styles.ts)');
        return [{ tag: 'link', attrs: { rel: 'prefetch', as: 'style', href: `/${css}` }, injectTo: 'head' }];
      },
    },
  };
}

/**
 * The build's name, in index.html: a hash of every file it emitted (their names carry their
 * contents' hashes). An open page compares its own with the one the host serves now, and offers
 * the new build after a deploy (web/update.tsx). None in dev: Vite serves what is on disk.
 */
function buildId(): Plugin {
  return {
    name: 'ah-build-id',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (_html, ctx) => {
        const names = Object.keys(ctx.bundle ?? {}).sort();
        const id = createHash('sha256').update(names.join('\n')).digest('hex').slice(0, 12);
        const tags = [{ tag: 'meta', attrs: { name: 'ah-build', content: id }, injectTo: 'head-prepend' as const }];
        // The commit this page was built from, beside it: what "Copy details" names as the
        // page's version (web/copyDetails.ts). Only from a clean checkout: a page built
        // over uncommitted work isn't that commit, and says nothing rather than lie.
        const at = new URL('../..', import.meta.url);
        const commit = cleanCommit((...args) => execFileSync('git', args, { cwd: at, encoding: 'utf8' }).trim());
        if (commit) tags.push({ tag: 'meta', attrs: { name: 'ah-commit', content: commit }, injectTo: 'head-prepend' as const });
        return tags;
      },
    },
  };
}


/**
 * The keymap (packages/protocol/keymap.json) is the app's too, and it's in the page's first script:
 * here without the commands only the app has, and what only it reads of the others.
 */
function pageKeymap(): Plugin {
  return {
    name: 'ah-keymap',
    enforce: 'pre',
    transform(code, id) {
      if (!id.endsWith('/protocol/keymap.json')) return;
      const all = Object.entries<{ chords: string[]; browserTakes?: string[]; only?: string }>(JSON.parse(code).commands);
      const commands = Object.fromEntries(all.filter(([, c]) => c.only !== 'app').map(([name, { chords, browserTakes }]) => [name, { chords, browserTakes }]));
      return { code: JSON.stringify({ commands }), map: null };
    },
  };
}

const api = `http://127.0.0.1:${process.env.AH_PORT ?? 7681}`;

export default defineConfig({
  root: 'web',
  // What the server built beside this page announces (server/features.ts): a running server that
  // announces less is older than the page it serves (rebuilt, not restarted). web/hostBehind.ts.
  define: { __AH_FEATURE_SUM__: String(featureSum(FEATURES)) },
  plugins: [react(), pageKeymap(), themeBoot(), fontPreload(), guiStylesAhead(), buildId()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
    // The CSP allows fonts from 'self' only: a small font inlined as data: is blocked.
    assetsInlineLimit: (file) => (/\.(woff2?|ttf|otf)$/.test(file) ? false : undefined),
  },
  server: {
    host: '127.0.0.1',
    // Anchored: a bare '/api' prefix also matches the page's own /api.ts module.
    proxy: {
      '^/api/': { target: api, changeOrigin: false },
      '^/ws/': { target: api, ws: true, changeOrigin: false },
    },
  },
});
