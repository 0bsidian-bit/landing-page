// Writes the files the site serves (app.js, boot.js, sw.js) from their TypeScript in src/.
// Each file is compiled on its own, not bundled, so it stays a plain script like before.
// The worker isn't built here: wrangler bundles src/worker/worker.ts itself.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/site/app.ts', 'src/site/boot.ts', 'src/sw/sw.ts'],
  outdir: '.',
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
