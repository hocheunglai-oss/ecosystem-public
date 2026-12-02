import assert from 'node:assert/strict';
import test from 'node:test';
import { ecoPlatformBriefBucket as configuredPlatformBriefBucket } from '../config/ecoConnections.ts';
import {
  classifyEcoPrivateBriefObject,
  ecoPlatformBriefBucket,
  ecoPlatformBriefDraftBucket,
  ecoPlatformBriefDraftMaximumBytes,
  ecoPlatformBriefMaximumBytes,
  isEcoPrivateBriefContentType,
} from '../config/ecoPrivateStorage.mjs';
import { platformBriefAssetNames, platformBriefContentType } from '../server/platformBrief/manifest.ts';

const version = 'versions/historical-20261130-v1';
const owner = '10000000-0000-4000-8000-000000000001';
const draft = `drafts/${version}/${owner}/000000000001.json`;

test('all sixteen current payload shapes and every safe historical version use exact published MIME rules', () => {
  assert.equal(ecoPlatformBriefBucket, configuredPlatformBriefBucket, 'legacy and private backup bucket identities must remain compatible');
  assert.equal(platformBriefAssetNames.length, 16);
  for (const name of platformBriefAssetNames) {
    const path = `${version}/${name}`, contentType = platformBriefContentType(name);
    assert.ok(contentType); assert.equal(classifyEcoPrivateBriefObject(ecoPlatformBriefBucket, path, 1, contentType), 'published', name);
  }
  assert.equal(classifyEcoPrivateBriefObject(ecoPlatformBriefBucket, `${version}/index.html`, 1, 'text/plain'), 'published');
  for (const [path, type] of [[`${version}/brief.css`, 'text/plain'], [`${version}/brief.js`, 'text/plain'],
    [`${version}/assets/home.png`, 'text/plain'], [`${version}/index.html`, 'application/javascript']]) {
    assert.equal(classifyEcoPrivateBriefObject(ecoPlatformBriefBucket, path, 1, type), null);
  }
});

test('brief and draft rules reject unknown buckets, unsafe paths, wrong types and out-of-range bytes', () => {
  assert.equal(classifyEcoPrivateBriefObject(ecoPlatformBriefDraftBucket, draft, 1, 'application/json'), 'draft');
  for (const value of [
    ['unknown', draft, 1, 'application/json'],
    [ecoPlatformBriefDraftBucket, draft, 0, 'application/json'],
    [ecoPlatformBriefDraftBucket, draft, ecoPlatformBriefDraftMaximumBytes + 1, 'application/json'],
    [ecoPlatformBriefDraftBucket, draft, 1, 'text/plain'],
    [ecoPlatformBriefDraftBucket, draft + '\n', 1, 'application/json'],
    [ecoPlatformBriefDraftBucket, draft + '\r', 1, 'application/json'],
    [ecoPlatformBriefDraftBucket, draft.replace('/000000000001.json', '/000000000000.json'), 1, 'application/json'],
    [ecoPlatformBriefDraftBucket, draft.replace('/000000000001.json', '/../000000000001.json'), 1, 'application/json'],
    [ecoPlatformBriefBucket, `${version}/index.html`, ecoPlatformBriefMaximumBytes + 1, 'text/html'],
    [ecoPlatformBriefBucket, `${version}/assets/private/file.png`, 1, 'image/png'],
    [ecoPlatformBriefBucket, `${version}/assets/home.svg`, 1, 'image/svg+xml'],
  ] as const) assert.equal(classifyEcoPrivateBriefObject(...value), null, JSON.stringify(value));
  for (const value of [
    [undefined, draft, 'application/json'],
    ['draft', undefined, 'application/json'],
    ['draft', draft, undefined],
    ['published', 42, 'text/html'],
  ] as const) assert.equal(isEcoPrivateBriefContentType(...value), false, JSON.stringify(value));
});
