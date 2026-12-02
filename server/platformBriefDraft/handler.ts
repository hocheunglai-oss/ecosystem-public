import type { AuthConfig } from '../auth/config.ts';
import type { AuthGateway } from '../auth/gateway.ts';
import { ApiError } from '../auth/validation.ts';
import {
  PLATFORM_BRIEF_DRAFT_MAX_BYTES,
  PLATFORM_BRIEF_DRAFT_MAX_REVISION,
  PLATFORM_BRIEF_DRAFT_PATH,
  type PlatformBriefDraft,
  type PlatformBriefDraftRecord,
} from '../../shared/platformBriefDraft.ts';
import { platformBriefManifest, type PlatformBriefManifest } from '../platformBrief/manifest.ts';
import {
  platformBriefDraft,
  platformBriefDraftFilename,
  platformBriefDraftPrefix,
  platformBriefDraftRecord,
  platformBriefDraftRevision,
  validPlatformBriefBaseVersion,
} from './validation.ts';

export type PlatformBriefDraftGateway = Pick<AuthGateway, 'cookies' | 'currentUser' | 'getPreview'>;
export interface PlatformBriefDraftStorage {
  latest(prefix: string): Promise<{ name: string; size: number } | null>;
  read(path: string, maximumBytes: number): Promise<{ bytes: Uint8Array; contentType: string }>;
  create(path: string, bytes: Uint8Array): Promise<boolean>;
}

export function platformBriefDraftHeaders(): Headers {
  return new Headers({
    'Cache-Control': 'private, no-store, max-age=0',
    'CDN-Cache-Control': 'no-store',
    'Vercel-CDN-Cache-Control': 'no-store',
    Pragma: 'no-cache',
    Vary: 'Cookie',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'",
  });
}

async function loadDraft(storage: PlatformBriefDraftStorage, prefix: string, baseVersion: string): Promise<PlatformBriefDraftRecord> {
  const latest = await storage.latest(prefix);
  if (!latest) return { baseVersion, revision: 0, blocks: {} };
  try {
    const revision = platformBriefDraftRevision(latest.name);
    if (!Number.isSafeInteger(latest.size) || latest.size < 1 || latest.size > PLATFORM_BRIEF_DRAFT_MAX_BYTES) throw new Error('Invalid stored draft.');
    const stored = await storage.read(`${prefix}/${latest.name}`, latest.size);
    if (!(stored.bytes instanceof Uint8Array) || stored.bytes.byteLength !== latest.size
      || stored.contentType.split(';')[0].trim().toLowerCase() !== 'application/json') throw new Error('Invalid stored draft.');
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(stored.bytes);
    const record = platformBriefDraftRecord(JSON.parse(decoded));
    if (record.baseVersion !== baseVersion || record.revision !== revision) throw new Error('Invalid stored draft.');
    return record;
  } catch {
    throw new ApiError(503, 'Draft unavailable.');
  }
}

/** The caller's ownerId is only a stale-tab precondition; the real session always derives the Storage owner. */
export async function handlePlatformBriefDraft(
  request: Request,
  config: AuthConfig,
  gateway: PlatformBriefDraftGateway,
  storage: PlatformBriefDraftStorage,
  manifest: Pick<PlatformBriefManifest, 'prefix'> = platformBriefManifest,
): Promise<Response> {
  const headers = platformBriefDraftHeaders();
  const respond = (value: unknown, status = 200) => {
    for (const cookie of gateway.cookies) headers.append('Set-Cookie', cookie);
    return new Response(JSON.stringify(value), { status, headers });
  };
  try {
    const url = new URL(request.url);
    if ((url.origin !== config.origin && url.origin !== config.deploymentOrigin)
      || url.pathname !== PLATFORM_BRIEF_DRAFT_PATH || url.search || url.hash) throw new ApiError(404, 'Not found.');
    if (!['GET', 'POST'].includes(request.method)) {
      headers.set('Allow', 'GET, POST');
      throw new ApiError(405, 'Method not allowed.');
    }
    if (!validPlatformBriefBaseVersion(manifest.prefix)) throw new ApiError(503, 'Draft unavailable.');
    const user = await gateway.currentUser();
    if (!user?.isActive || !user.activated) throw new ApiError(401, 'Sign in required.');
    if (!user.isAdmin || await gateway.getPreview()) throw new ApiError(403, 'Access denied.');
    const prefix = platformBriefDraftPrefix(manifest.prefix, user.id);

    if (request.method === 'GET') return respond({ ownerId: user.id.toLowerCase(), ...await loadDraft(storage, prefix, manifest.prefix) });

    const origin = request.headers.get('origin');
    if ((origin !== config.origin && (!config.deploymentOrigin || origin !== config.deploymentOrigin))
      || request.headers.get('x-eco-request') !== '1' || request.headers.get('sec-fetch-site') === 'cross-site') throw new ApiError(403, 'Access denied.');
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new ApiError(415, 'JSON required.');
    const raw = await request.text();
    if (Buffer.byteLength(raw) > PLATFORM_BRIEF_DRAFT_MAX_BYTES) throw new ApiError(413, 'Request too large.');
    let input: PlatformBriefDraft;
    try { input = platformBriefDraft(JSON.parse(raw)); }
    catch (error) { if (error instanceof ApiError) throw error; throw new ApiError(400, 'Invalid draft.'); }
    if (input.ownerId !== user.id.toLowerCase() || input.baseVersion !== manifest.prefix) throw new ApiError(409, 'Draft changed. Reload and try again.');
    const current = await loadDraft(storage, prefix, manifest.prefix);
    if (input.revision !== current.revision || current.revision >= PLATFORM_BRIEF_DRAFT_MAX_REVISION) throw new ApiError(409, 'Draft changed. Reload and try again.');
    const record: PlatformBriefDraftRecord = { baseVersion: manifest.prefix, revision: current.revision + 1, blocks: input.blocks };
    const bytes = Buffer.from(JSON.stringify(record));
    if (bytes.byteLength > PLATFORM_BRIEF_DRAFT_MAX_BYTES) throw new ApiError(413, 'Request too large.');
    const path = `${prefix}/${platformBriefDraftFilename(record.revision)}`;
    if (!await storage.create(path, bytes)) throw new ApiError(409, 'Draft changed. Reload and try again.');
    return respond({ ownerId: user.id.toLowerCase(), ...record });
  } catch (error) {
    const status = error instanceof ApiError && [400, 401, 403, 404, 405, 409, 413, 415].includes(error.status) ? error.status : 503;
    const message = status === 400 ? 'Invalid draft.' : status === 401 ? 'Sign in required.' : status === 403 ? 'Access denied.'
      : status === 404 ? 'Not found.' : status === 405 ? 'Method not allowed.' : status === 409 ? 'Draft changed. Reload and try again.'
      : status === 413 ? 'Request too large.' : status === 415 ? 'JSON required.' : 'Draft unavailable.';
    return respond({ message }, status);
  }
}
