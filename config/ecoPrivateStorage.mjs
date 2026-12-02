/** Server-only private briefing Storage identities and backup validation rules. */
export const ecoPlatformBriefBucket = 'eco-platform-brief';
export const ecoPlatformBriefDraftBucket = 'eco-platform-brief-drafts';
export const ecoPlatformBriefMaximumBytes = 4 * 1024 * 1024;
export const ecoPlatformBriefDraftMaximumBytes = 128 * 1024;

const version = '[a-z0-9][a-z0-9-]{0,79}';
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const ecoPlatformBriefObjectPath = /* @__PURE__ */ new RegExp(`^versions/${version}/(?:index\\.html|brief\\.css|brief\\.js|assets/[a-z0-9]+(?:-[a-z0-9]+)*\\.png)$`);
export const ecoPlatformBriefDraftObjectPath = /* @__PURE__ */ new RegExp(`^drafts/versions/${version}/${uuid}/(?!000000000000)[0-9]{12}\\.json$`);

function publishedType(path, contentType) {
  if (path.endsWith('/index.html')) return contentType === 'text/html' || contentType === 'text/plain';
  if (path.endsWith('/brief.css')) return contentType === 'text/css';
  if (path.endsWith('/brief.js')) return contentType === 'application/javascript';
  return path.includes('/assets/') && path.endsWith('.png') && contentType === 'image/png';
}

export function classifyEcoPrivateBriefPath(bucketId, path, size) {
  if (typeof path !== 'string' || path.length > 200 || /[\u0000-\u001f\u007f]/.test(path)
    || !Number.isSafeInteger(size) || size < 1) return null;
  if (bucketId === ecoPlatformBriefBucket && size <= ecoPlatformBriefMaximumBytes && ecoPlatformBriefObjectPath.test(path)) return 'published';
  if (bucketId === ecoPlatformBriefDraftBucket && size <= ecoPlatformBriefDraftMaximumBytes && ecoPlatformBriefDraftObjectPath.test(path)) return 'draft';
  return null;
}

export function isEcoPrivateBriefContentType(kind, path, contentType) {
  if (typeof path !== 'string' || typeof contentType !== 'string') return false;
  return kind === 'published' ? publishedType(path, contentType) : kind === 'draft' && contentType === 'application/json';
}

/** Returns null for every unknown bucket or malformed object. */
export function classifyEcoPrivateBriefObject(bucketId, path, size, contentType) {
  const kind = classifyEcoPrivateBriefPath(bucketId, path, size);
  return kind && isEcoPrivateBriefContentType(kind, path, contentType) ? kind : null;
}

export function isEcoPrivateBriefBucket(value) {
  return value === ecoPlatformBriefBucket || value === ecoPlatformBriefDraftBucket;
}
