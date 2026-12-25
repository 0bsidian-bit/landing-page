// Writes the files the site serves (the pages, app.js, boot.js, sw.js, styles.css) from src/.
// Each script is bundled with what it imports into one plain, minified script.
// The worker is Rust (src/worker), built by scripts/build-worker.sh.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const scripts = {
  entryPoints: ['src/site/app.ts', 'src/site/boot.ts'],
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
};

await build(scripts);

// Fonts are served as they are, so their addresses stay as written
await build({
  entryPoints: ['src/site/styles.css'],
  outfile: 'styles.css',
  minify: true,
  logLevel: 'warning',
});

// Every ?v= comes from the file's own contents
const hash = (...parts) => createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 8);
const read = file => readFileSync(file, 'utf8');
const versions = {
  styles: hash(read('styles.css')),
  about: hash(read('about.css')),
  app: hash(read('app.js')),
  boot: hash(read('boot.js')),
};
const byFile = { 'styles.css': versions.styles, 'about.css': versions.about, 'app.js': versions.app, 'boot.js': versions.boot };

const pages = ['index.html', 'about.html', '404.html'].map(name => {
  const html = read(`src/pages/${name}`)
    .replace(/(styles\.css|about\.css|app\.js|boot\.js)\?v=BUILD/g, (_, file) => `${file}?v=${byFile[file]}`);
  writeFileSync(name, html);
  return html;
});

const cache = hash(pages[0], pages[1], versions.about, versions.styles, versions.app, versions.boot, read('src/sw/sw.ts'));
await build({
  ...scripts,
  entryPoints: ['src/sw/sw.ts'],
  define: { VERSIONS: JSON.stringify({ ...versions, cache }) },
});
