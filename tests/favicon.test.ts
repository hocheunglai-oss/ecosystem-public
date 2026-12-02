import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';

const faviconHref = '/favicon.ico?v=spc-fb8043583dbed9af';

test('favicon is the unchanged 64px Cosulich flag served by SPC', async () => {
  // Copied from https://spc.fcuno.com/favicon.ico?fb8043583dbed9af.
  // Preserve the official bytes rather than re-encoding or approximating it.
  const bytes = await readFile(new URL('../public/favicon.ico', import.meta.url));
  assert.equal(bytes.length, 17470);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), 'cadffa5b38710687f0588c131e2d0fca77eb93fbc016a8ad0331c67409e4d8b3');
  assert.equal(bytes.readUInt16LE(0), 0);
  assert.equal(bytes.readUInt16LE(2), 1);
  assert.equal(bytes.readUInt16LE(4), 1);
  assert.equal(bytes[6], 64);
  assert.equal(bytes[7], 64);
  assert.equal(bytes.readUInt16LE(12), 32);
  assert.equal(bytes.readUInt32LE(14) + bytes.readUInt32LE(18), bytes.length);
});

for (const file of ['index.html', 'public/privacy.html', 'public/backup-privacy.html']) {
  test(`${file} advertises the same cache-busted ICO with its correct type`, async () => {
    const html = await readFile(new URL('../' + file, import.meta.url), 'utf8');
    const icons = [...html.matchAll(/<link\b[^>]*>/g)].map(match => match[0]).filter(link => /\brel="icon"/.test(link));
    assert.equal(icons.length, 1);
    assert.equal(icons[0].match(/\bhref="([^"]+)"/)?.[1], faviconHref);
    assert.match(icons[0], /\btype="image\/x-icon"/);
    assert.match(icons[0], /\bsizes="64x64"/);
    assert.doesNotMatch(icons[0], /image\/svg\+xml|favicon\.svg/);
  });
}

test('favicon bypasses SPA rewriting only at its exact static path', async () => {
  const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const fallback = config.rewrites.find((rule: { destination: string }) => rule.destination === '/index.html');
  assert.ok(fallback);
  const route = new RegExp(`^${fallback.source}$`);
  assert.equal(route.test(new URL(faviconHref, 'https://eco.example.test').pathname), false);
  for (const path of ['/favicon.ico-extra', '/faviconXico', '/favicon.ico/extra', '/favicon.svg', '/workspace/enquiries']) {
    assert.equal(route.test(path), true, path);
  }
});

test('the retired E/F favicon is absent while the separate homepage logo remains', async () => {
  await assert.rejects(access(new URL('../public/favicon.svg', import.meta.url)), { code: 'ENOENT' });
  const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /href="\/logo-transparent\.png"/);
  const logo = await readFile(new URL('../public/logo-transparent.png', import.meta.url));
  assert.equal(logo.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});
