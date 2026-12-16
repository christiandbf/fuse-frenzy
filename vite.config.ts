import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { defineConfig } from 'vitest/config';

const ICON_HREF = '/src/icon.svg';

// Vite emits an HTML-linked icon as its own file whatever the inline limit,
// so put it in the page as a data: URL here.
function inlineIcon(): Plugin {
  return {
    name: 'inline-icon',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        // Match the whole attribute, and fail loudly if it's missing: a missed
        // link would ship the icon as a separate file.
        const attribute = `href="${ICON_HREF}"`;
        if (!html.includes(attribute)) throw new Error(`index.html must link its icon with ${attribute}`);
        const svg = readFileSync(new URL(`.${ICON_HREF}`, import.meta.url), 'utf8').trim();
        return html.replace(attribute, `href="data:image/svg+xml,${encodeURIComponent(svg)}"`);
      },
    },
  };
}

export default defineConfig({
  // Inline all JS and CSS into dist/index.html: the build opens from file://
  // and deploys as one static page.
  plugins: [inlineIcon(), viteSingleFile()],
  base: './',
  build: { target: 'es2023' },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
});
