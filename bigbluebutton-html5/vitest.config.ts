import path from 'path';
import { defineConfig } from 'vitest/config';

// Unit tests for the html5 client. The client resolves `/imports/...` and `/client/...` from the
// project root (vite resolve.alias), so the same absolute paths are mapped here.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^\/imports\//, replacement: `${path.resolve(__dirname, 'imports')}/` },
      { find: /^\/client\//, replacement: `${path.resolve(__dirname, 'client')}/` },
    ],
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
    include: ['imports/**/*.test.{ts,tsx,js,jsx}', 'client/**/*.test.{ts,tsx,js,jsx}'],
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'json-summary', 'html'],
      include: [
        'imports/ui/components/layout/**',
        'imports/ui/components/webcam/component.tsx',
        'imports/ui/components/sidebar-content/useSidebarResize.ts',
        'imports/ui/components/plugins-engine/ui-commands/{nav-bar,actions-bar,sidekick-area}/**',
        'imports/ui/components/plugins-engine/ui-data-hooks/layout/**',
        'imports/ui/core/hooks/useElementSize.ts',
        'imports/ui/components/user-list/crowd-action-buttons/isAtMinWidth.ts',
      ],
      reportsDirectory: './coverage',
    },
  },
});
