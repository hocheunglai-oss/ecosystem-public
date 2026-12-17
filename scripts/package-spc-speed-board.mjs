import { constants } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { zipSync } from 'fflate';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spcSpeedBoardPackageFiles } from '../config/spcSpeedBoard.ts';

const root = new URL('../', import.meta.url);

export async function packageSpcSpeedBoard(destination) {
  await mkdir(destination, { mode: 0o755 });
  await mkdir(join(destination, 'fonts'));
  await Promise.all(spcSpeedBoardPackageFiles.map(([source, name]) =>
    copyFile(new URL(source, root), join(destination, name), constants.COPYFILE_EXCL)));
}

// The trader download has a containing folder. Google requires manifest.json at the ZIP root.
export async function packageStoreZip(destination) {
  const files = await Promise.all(spcSpeedBoardPackageFiles
    .filter(([, name]) => name !== 'README.md')
    .map(async ([source, name]) => [name, await readFile(new URL(source, root))]));
  const zip = zipSync(Object.fromEntries(files), { mtime: new Date(2020, 0, 1) });
  await writeFile(destination, zip, { flag: 'wx' });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const store = process.argv[2] === '--store';
  if (process.argv.length !== (store ? 4 : 3)) throw new Error('Pass a new folder or --store <new-zip-path>.');
  const destination = resolve(process.argv[store ? 3 : 2]);
  if (store) await packageStoreZip(destination);
  else await packageSpcSpeedBoard(destination);
  console.log(destination);
}
