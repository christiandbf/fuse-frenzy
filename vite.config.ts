import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { defineConfig } from 'vitest/config';

const ICON_HREF = '/src/icon.svg';
const LOGO_IMG = `<img class="logo" src="${ICON_HREF}" alt="">`;

// Vite emits an HTML-linked icon as its own file whatever the inline limit,
// so put it in the page here: as a data: URL for the tab icon, and as inline
// markup for the title logo, so CSS can animate its parts.
function inlineIcon(): Plugin {
  return {
    name: 'inline-icon',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        // Match the whole attribute or tag, and fail loudly if one is missing:
        // a miss would ship the icon as a separate file.
        const attribute = `href="${ICON_HREF}"`;
        if (!html.includes(attribute)) throw new Error(`index.html must link its icon with ${attribute}`);
        if (!html.includes(LOGO_IMG)) throw new Error(`index.html must show its title logo with ${LOGO_IMG}`);
        const svg = readFileSync(new URL(`.${ICON_HREF}`, import.meta.url), 'utf8').trim();
        // Decorative next to the title text: hide it and drop its tooltip.
        const logo = svg
          .replace('<svg ', '<svg class="logo" aria-hidden="true" ')
          .replace(/<title>.*?<\/title>/, '');
        return html
          .replace(attribute, `href="data:image/svg+xml,${encodeURIComponent(svg)}"`)
          .replace(LOGO_IMG, logo);
      },
    },
  };
}

/**
 * Optional TURN server for networks that can't connect directly, from the
 * build environment: TURN_URLS (comma-separated), TURN_USERNAME, TURN_CREDENTIAL.
 * Unset by default, so the build has no TURN server. Whatever is set ends up
 * in the published page, readable by anyone.
 */
function turnServers(): { urls: string[]; username: string; credential: string }[] {
  const urls = (process.env.TURN_URLS ?? '')
    .split(',')
    .map(url => url.trim())
    .filter(Boolean);
  if (urls.length === 0) return [];
  return [{ urls, username: process.env.TURN_USERNAME ?? '', credential: process.env.TURN_CREDENTIAL ?? '' }];
}

export default defineConfig({
  // Inline all JS and CSS into dist/index.html: the build opens from file://
  // and deploys as one static page. Vite copies public/ beside it, for installing the hosted copy.
  plugins: [inlineIcon(), viteSingleFile()],
  define: { __TURN_SERVERS__: JSON.stringify(turnServers()) },
  base: './',
  build: { target: 'es2023' },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
});
