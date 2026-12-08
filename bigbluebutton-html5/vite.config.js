import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import autoprefixer from 'autoprefixer';
// eslint-disable-next-line import/no-extraneous-dependencies
import { viteStaticCopy } from 'vite-plugin-static-copy';
import { noiseSuppressionAudioWorkletVitePlugin } from '@workadventure/noise-suppression/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const isSafariTarget = process.env.TARGET === 'safari';
const detailedLogs = process.env.DETAILED_LOGS || false;
// Fills %VITE_CLIENT_BUILD% in index.html: the browser gate runs before the client settings
// (html5ClientBuild) exist. Unstamped builds fall back to the build time.
process.env.VITE_CLIENT_BUILD = process.env.CLIENT_BUILD || String(Date.now());
const gzip = promisify(zlib.gzip);

process.stdout.write(`Building: ${process.env.TARGET || 'development'}\n`);

// The dual build's default pass loads the Safari twin, which build-safari wrote first
function safariEntry() {
  if (isSafariTarget || process.env.BBB_DUAL_BUILD !== '1') return null;
  const twin = fs.readdirSync(path.resolve(__dirname, 'dist/assets'))
    .find((file) => /^main\.safari-[\w-]+\.js$/.test(file));
  if (!twin) throw new Error('Safari twin not found in dist/assets, run build-safari first');
  return `./${twin}`;
}

/** Precompress assets for nginx gzip_static (recursive; prior CompressionPlugin). */
function gzipAssetsPlugin() {
  return {
    name: 'bbb-gzip-assets',
    apply: 'build',
    writeBundle: {
      // After viteStaticCopy has written its files
      sequential: true,
      order: 'post',
      async handler(outputOptions) {
        const outDir = outputOptions.dir || path.resolve(__dirname, 'dist');
        const entries = await fs.promises.readdir(outDir, { recursive: true });
        await Promise.all(entries.map(async (rel) => {
          if (rel.endsWith('.gz')) return;
          const filePath = path.join(outDir, rel);
          if (!(await fs.promises.stat(filePath)).isFile()) return;
          const source = await fs.promises.readFile(filePath);
          const compressed = await gzip(source, { level: 9 });
          // CompressionPlugin's default minRatio
          if (compressed.length < source.length * 0.8) {
            await fs.promises.writeFile(`${filePath}.gz`, compressed);
          }
        }));
      },
    },
  };
}

// What index.html loads itself stays out of main, so it loads main only behind the gate
const INDEX_OWN = /index\.html|^\0vite\/|client[\\/](entry\.ts|stylesheets[\\/])/;

export default defineConfig(({ command, mode }) => {
  const isBuild = command === 'build';
  const isProd = mode === 'production' || isBuild;
  // Dev: nginx proxies /html5client/ without stripping. Prod: relative URLs.
  const base = isBuild ? './' : '/html5client/';

  return {
    base,
    publicDir: 'public',
    // Vite 8 / Rolldown "consistent CJS interop": because package.json has
    // "type":"module", default imports from babel-style CJS (__esModule +
    // exports.default) resolve to the whole module.exports object. That breaks
    // react-toggle / react-autosize-textarea (extends / styled(X)). Official
    // escape hatch until those deps ship ESM or we harden call sites:
    // https://vite.dev/guide/migration#consistent-commonjs-interop
    // https://rolldown.rs/in-depth/bundling-cjs#ambiguous-default-import-from-cjs-modules
    legacy: {
      inconsistentCjsInterop: true,
    },
    plugins: [
      // Its middleware runs before Vite strips the base, so the URL must carry it.
      // Any free path works: the plugin locates the processor file itself.
      noiseSuppressionAudioWorkletVitePlugin({
        moduleUrl: `${base}noise-suppression-audio-worklet-processor.js`,
      }),
      react({
        jsxRuntime: 'classic',
        exclude: [/worker\.ts$/],
      }),
      isBuild && viteStaticCopy({
        targets: [
          {
            src: 'private/config/*',
            dest: 'private/config',
            // Stamps settings.yml
            transform: (content) => content.replaceAll('HTML5_CLIENT_VERSION', process.env.VITE_CLIENT_BUILD),
          },
        ],
      }),
      // The default pass compresses the Safari twin too
      isBuild && !isSafariTarget && gzipAssetsPlugin(),
    ].filter(Boolean),
    define: {
      'process.env.NODE_ENV': JSON.stringify(isProd ? 'production' : 'development'),
      'process.env.DETAILED_LOGS': JSON.stringify(detailedLogs),
      // Read by client/entry.ts
      BBB_SAFARI_ENTRY: JSON.stringify(isBuild ? safariEntry() : null),
    },
    resolve: {
      extensions: ['.mjs', '.js', '.jsx', '.tsx', '.ts', '.json'],
      alias: [
        { find: '/imports', replacement: path.resolve(__dirname, 'imports') },
        { find: '/client', replacement: path.resolve(__dirname, 'client') },
        {
          find: '@tiptap/core/jsx-runtime',
          replacement: path.resolve(__dirname, 'node_modules/@tiptap/core/dist/jsx-runtime/jsx-runtime.js'),
        },
        { find: 'yjs', replacement: path.resolve(__dirname, 'node_modules/yjs') },
        // Exact match only: the wrapper itself imports mermaid/dist/...
        {
          find: /^mermaid$/,
          replacement: path.resolve(__dirname, 'imports/ui/components/bn-shared-notes/mermaid-on-demand.ts'),
        },
      ],
    },
    oxc: {
      jsx: {
        runtime: 'classic',
      },
    },
    css: {
      postcss: {
        plugins: [
          autoprefixer({
            overrideBrowserslist: ['last 2 versions', '>1%'],
          }),
        ],
      },
    },
    server: {
      port: 3000,
      strictPort: true,
      host: true,
      // Reached through nginx under the server's own domain, as with webpack's 'all'.
      allowedHosts: true,
      // HMR through nginx TLS front door (see bbb-html5.nginx.dev).
      hmr: {
        protocol: 'wss',
        clientPort: Number(process.env.HMR_CLIENT_PORT) || 443,
        path: 'ws',
      },
      watch: {
        ignored: ['**/node_modules/**', '**/.yalc/**'],
      },
    },
    optimizeDeps: {
      include: ['react-toggle', 'react-autosize-textarea', 'eventemitter2'],
    },
    build: {
      outDir: 'dist',
      // Dual packaging: build-safari then BBB_DUAL_BUILD=1 build. Safari clears
      // dist; the default pass must keep the twin. Solo `npm run build`
      // still empties dist as usual.
      emptyOutDir: isSafariTarget || process.env.BBB_DUAL_BUILD !== '1',

      sourcemap: true,
      // Checked before loading the client, see the browser gate in bigbluebutton-html5/index.html
      // Note: Keep in sync with bbb-learning-dashboard/vite.config.js
      target: ['chrome87', 'edge88', 'firefox80', 'safari14'],
      cssCodeSplit: false,
      // Safari 14/15 mis-parse some minified JS; ship an unminified twin.
      minify: isSafariTarget ? false : 'oxc',
      cssMinify: true,
      assetsInlineLimit: 0,
      // Default: index.html is the entry. Safari: only the client, without code splitting,
      // as Safari 14/15 stays one file. client/entry.ts picks it.
      rolldownOptions: isSafariTarget ? {
        input: path.resolve(__dirname, 'client/main.tsx'),
        output: {
          codeSplitting: false,
          entryFileNames: 'assets/main.safari-[hash].js',
        },
      } : {
        output: {
          codeSplitting: {
            // As webpack (#22817): no chunk to load in the middle of a meeting, except Mermaid
            groups: [
              { name: 'mermaid', test: /node_modules[\\/](mermaid|@mermaid-js)[\\/]/, priority: 1 },
              { name: 'main', test: (id) => !INDEX_OWN.test(id) },
            ],
            // Else the preload helper, which main imports too, moves into main
            includeDependenciesRecursively: false,
          },
        },
      },
      // Licences of the bundled packages, as webpack's *.LICENSE.txt files. Not in .vite/:
      // build.sh copies dist/*, which skips dot directories.
      license: { fileName: 'licenses.txt' },
    },
  };
});
