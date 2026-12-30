// Builds the try-out phone app into ../staneal: a folder of plain files that any web host, or the Android app, can serve.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), app = path.join(here, '..');
const out = path.resolve(process.argv[2] || path.join(app, '../staneal'));
await rm(out, { recursive: true, force: true });
await cp(path.join(app, 'public'), out, { recursive: true });
await build({
  entryPoints: [path.join(here, 'backend.js')], outfile: path.join(out, 'backend.js'),
  bundle: true, minify: true, format: 'iife', platform: 'browser', target: 'es2022', loader: { '.sql': 'text' }, legalComments: 'none',
  alias: { 'node:crypto': path.join(here, 'crypto-shim.js'), 'node:util': path.join(here, 'util-shim.js') },
  inject: [path.join(here, 'buffer-global.js')], define: { 'import.meta.url': 'document.baseURI' }, external: ['fs', 'fs/promises', 'path', 'url', 'module', 'node:*'],
  logOverride: { 'empty-import-meta': 'silent' },
});
const db = path.join(app, 'node_modules/@electric-sql/pglite/dist');
await mkdir(path.join(out, 'db'));
for (const f of ['pglite.wasm', 'pglite.data', 'initdb.wasm']) await cp(path.join(db, f), path.join(out, 'db', f));

const page = path.join(out, 'index.html');
await writeFile(page, (await readFile(page, 'utf8')).replace('<script src="app.js">', '<script src="backend.js"></script>\n<script src="app.js">'));

// The list the offline cache keeps, with a version that changes whenever any file does.
const files = (await readdir(out, { recursive: true, withFileTypes: true })).filter((f) => f.isFile() && f.name !== 'sw.js').map((f) => path.relative(out, path.join(f.parentPath, f.name)).split(path.sep).join('/')).sort();
const hash = createHash('sha256');
for (const f of files) hash.update(f).update(await readFile(path.join(out, f)));
const sw = path.join(out, 'sw.js');
await writeFile(sw, (await readFile(sw, 'utf8')).replace("'dev'", `'${hash.digest('hex').slice(0, 12)}'`).replace('[]', JSON.stringify(['./', ...files.filter((f) => f !== 'index.html')])));
console.log(`Built ${files.length + 1} files in ${out}`);
