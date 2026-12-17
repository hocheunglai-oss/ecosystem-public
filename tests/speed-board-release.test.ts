import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { packageStoreZip } from '../scripts/package-spc-speed-board.mjs';
import { spcSpeedBoardPackageFiles } from '../config/spcSpeedBoard.ts';
import { defaultOpening } from '../tools/eco-spc-speed-board/model.js';
import { portableSettings, restoreSettings } from '../tools/eco-spc-speed-board/transfer.js';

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

test('transfer preserves chat order and template, without exporting private board state or overwriting edits', () => {
  const actor = crypto.randomUUID();
  const chat = { name: 'Original', label: 'Preferred', group: 'buyer', kind: 'group' };
  const saved = { chats: [chat, { ...chat, group: 'supplier', kind: 'contact' }], opening: 'Hello', useTemplate: false };
  const empty = { chats: [], opening: defaultOpening, useTemplate: true };
  const portable = portableSettings(actor, { ...saved, hidden: ['private'], ack: { private: 1 }, seen: ['private'] });
  assert.deepEqual(portable, { format: 'eco-spc-shortcuts-v1', account: actor, ...saved });
  const result = restoreSettings(actor, empty, portable);
  assert.deepEqual(portableSettings(actor, result), portable);
  assert.notEqual(result.chats[0].id, result.chats[1].id);
  assert.throws(() => restoreSettings(crypto.randomUUID(), empty, portable));
  for (const current of [saved, { ...empty, opening: '' }, { ...empty, useTemplate: false }])
    assert.throws(() => restoreSettings(actor, current, portable));
  for (const change of [{ chats: [chat, chat] }, { chats: [{ ...chat, kind: 'other' }] },
    { opening: 'a'.repeat(601) }, { useTemplate: 'yes' }, { chats: [null] }, { format: 'unknown' }])
    assert.throws(() => restoreSettings(actor, empty, { ...portable, ...change }));
});
