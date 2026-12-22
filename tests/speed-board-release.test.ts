import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { packageStoreZip } from '../scripts/package-spc-speed-board.mjs';
import { spcSpeedBoardPackageFiles } from '../config/spcSpeedBoard.ts';

test('Store ZIP has a root manifest, correct icons and only reviewed runtime files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'eco-store-'));
  try {
    const path = join(dir, 'board.zip');
    await packageStoreZip(path);
    await assert.rejects(packageStoreZip(path), { code: 'EEXIST' });
    const files = unzipSync(await readFile(path));
    const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString());
    assert.deepEqual(manifest.permissions, ['storage', 'debugger', 'notifications']);
    assert.equal(manifest.update_url, undefined);
    const sources = spcSpeedBoardPackageFiles.filter(([, name]) => name !== 'README.md');
    assert.deepEqual(Object.keys(files).sort(), sources.map(([, name]) => name).sort());
    for (const [source, name] of sources) assert.deepEqual(Buffer.from(files[name]), await readFile(source));
    for (const size of [16, 48, 128]) {
      const png = Buffer.from(files[manifest.icons[size]]);
      assert.equal(png.readUInt32BE(16), size);
      assert.equal(png.readUInt32BE(20), size);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
