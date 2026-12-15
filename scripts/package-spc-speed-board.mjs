import { constants } from 'node:fs';
import { copyFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const source = new URL('../tools/eco-spc-speed-board/', import.meta.url);
const files = ['README.md', 'manifest.json', 'background.js', 'eco.js', 'chat.js', 'dock.css', 'panel.html', 'panel.js', 'panel.css', 'model.js', 'enquiry.js', 'spc-enquiry-chat-button.webp', 'spc-sidebar-logo.png'];

export async function packageSpcSpeedBoard(destination) {
  await mkdir(destination, { mode: 0o755 });
  await mkdir(join(destination, 'fonts'));
  await Promise.all([
    ...files.map(file => copyFile(new URL(file, source), join(destination, file), constants.COPYFILE_EXCL)),
    copyFile(new URL('../src/design-system.css', import.meta.url), join(destination, 'design-system.css'), constants.COPYFILE_EXCL),
    ...['dm-sans.woff2', 'dm-sans-OFL.txt', 'manrope.woff2', 'manrope-OFL.txt'].map(file =>
      copyFile(new URL('../public/fonts/' + file, import.meta.url), join(destination, 'fonts', file), constants.COPYFILE_EXCL)),
  ]);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3) throw new Error('Pass a new folder path for the unpacked Chrome extension.');
  const destination = resolve(process.argv[2]);
  await packageSpcSpeedBoard(destination);
  console.log(destination);
}
