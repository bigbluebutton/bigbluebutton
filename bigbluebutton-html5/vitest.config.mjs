import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));

// Unit tests for modules that need neither a DOM nor a server. Everything else is
// covered end to end by bigbluebutton-tests/playwright.
export default defineConfig({
  resolve: {
    alias: [{ find: /^\/imports\//, replacement: `${path.join(root, 'imports')}/` }],
  },
  test: {
    environment: 'node',
    include: ['imports/**/*.test.{js,ts}'],
  },
});
