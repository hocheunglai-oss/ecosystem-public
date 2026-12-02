import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('brief and backup entrypoints load in native emitted Node with the unchanged private rules module', { timeout: 60_000 }, async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const output = await mkdtemp(join(tmpdir(), 'eco-brief-native-'));
  try {
    execFileSync(join(root, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.server.json', '--noEmit', 'false',
      '--rewriteRelativeImportExtensions', '--rootDir', root, '--outDir', output], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
    // Vercel traces the static MJS dependency separately from TypeScript emit.
    await mkdir(join(output, 'config'), { recursive: true });
    await copyFile(join(root, 'config/ecoPrivateStorage.mjs'), join(output, 'config/ecoPrivateStorage.mjs'));
    await writeFile(join(output, 'package.json'), JSON.stringify({ type: 'module' }));
    await symlink(join(root, 'node_modules'), join(output, 'node_modules'), 'dir');
    await mkdir(join(output, 'src'), { recursive: true });
    await copyFile(join(root, 'src/design-system.css'), join(output, 'src/design-system.css'));
    const smoke = join(output, 'native-brief-smoke.mjs');
    await writeFile(smoke, `
import assert from 'node:assert/strict';
let networkCalls = 0;
globalThis.fetch = async () => { networkCalls++; throw Error('NETWORK_FORBIDDEN'); };
const [{default: brief}, {handleBackupDownloads}, rules] = await Promise.all([
  import('./api/admin/platform-brief.js'), import('./server/backup/handler.js'), import('./config/ecoPrivateStorage.mjs'),
]);
assert.equal(typeof brief, 'function');
assert.equal(typeof handleBackupDownloads, 'function');
assert.equal(rules.classifyEcoPrivateBriefObject(rules.ecoPlatformBriefBucket, 'versions/synthetic-v1/brief.css', 1, 'text/css'), 'published');
let body;
const response = {statusCode:200,setHeader(){},end(value){body=value;}};
await brief({method:'GET',url:'/api/admin/platform-brief',headers:{}}, response, {});
assert.equal(response.statusCode,503);
assert.deepEqual(JSON.parse(body),{message:'Brief unavailable.'});
assert.equal(networkCalls,0);
assert.equal(typeof window,'undefined');
console.log('Native brief runtime passed.');
`);
    const options = { cwd: output, encoding: 'utf8' as const, stdio: 'pipe' as const,
      env: { PATH: process.env.PATH ?? '', LANG: 'C', TZ: 'UTC' } };
    assert.match(execFileSync(process.execPath, [smoke], options), /Native brief runtime passed/);
    await rm(join(output, 'config/ecoPrivateStorage.mjs'));
    assert.throws(() => execFileSync(process.execPath, [smoke], options), /ERR_MODULE_NOT_FOUND/);
  } finally { await rm(output, { recursive: true, force: true }); }
});
