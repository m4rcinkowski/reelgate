import { build } from 'esbuild';

await build({
  entryPoints: ['src/server/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  outfile: 'dist/server.mjs',
  sourcemap: false,
  minify: true,
  legalComments: 'none',
  banner: {
    js: "import { createRequire as __reelgateCreateRequire } from 'node:module'; const require = __reelgateCreateRequire(import.meta.url);",
  },
  logLevel: 'info',
});
