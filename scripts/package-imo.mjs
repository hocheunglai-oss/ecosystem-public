import { readFile, writeFile } from 'node:fs/promises';
import { zipSync } from 'fflate';

// Only the search companion and shared artwork. No Speed Board code or permissions.
if (process.argv.length !== 3) throw new Error('Pass a new ZIP destination.');
const root = new URL('../tools/eco-imo/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));
const files = {};
manifest.icons = {};
for (const size of [16, 48, 128]) {
  const name = `icon-${size}.png`;
  manifest.icons[size] = name;
  files[name] = await readFile(new URL('../eco-spc-speed-board/' + name, root));
}
files['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
for (const name of ['eco.js', 'worker.js']) files[name] = await readFile(new URL(name, root));
await writeFile(process.argv[2], zipSync(files, { mtime: new Date(2020, 0, 1) }), { flag: 'wx' });
