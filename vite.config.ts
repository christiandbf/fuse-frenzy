import { viteSingleFile } from 'vite-plugin-singlefile';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Inline all JS and CSS into dist/index.html: the build opens from file://
  // and deploys as one static page.
  plugins: [viteSingleFile()],
  base: './',
  build: { target: 'es2023' },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
});
