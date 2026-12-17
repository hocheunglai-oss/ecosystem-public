import { constants } from 'node:fs';
import { copyFile, mkdir } from 'node:fs/promises';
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

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3) throw new Error('Pass a new folder path for the unpacked Chrome extension.');
  const destination = resolve(process.argv[2]);
  await packageSpcSpeedBoard(destination);
  console.log(destination);
}
