// Writes the files the site serves (app.js, boot.js, sw.js, styles.css) from src/.
// Each script is bundled with what it imports into one plain, minified script.
// The worker is Rust (src/worker), built by scripts/build-worker.sh.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/site/app.ts', 'src/site/boot.ts', 'src/sw/sw.ts'],
  outdir: '.',
  bundle: true,
  format: 'iife',
  minify: true,
  entryNames: '[name]',
  target: 'es2022',
  charset: 'utf8',
  logLevel: 'warning',
  tsconfigRaw: {
    compilerOptions: {
      // The scripts ran in sloppy mode; strict type checking shouldn't add "use strict"
      alwaysStrict: false,
      useDefineForClassFields: true,
      verbatimModuleSyntax: true,
    },
  },
});

// Fonts are served as they are, so their addresses stay as written
await build({
  entryPoints: ['src/site/styles.css'],
  outfile: 'styles.css',
  minify: true,
  logLevel: 'warning',
});
