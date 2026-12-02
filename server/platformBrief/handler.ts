import { createHash } from 'node:crypto';
import type { AuthConfig } from '../auth/config.ts';
import type { AuthGateway } from '../auth/gateway.ts';
import { ApiError } from '../auth/validation.ts';
import {
  platformBriefContentType, platformBriefManifest,
  platformBriefMaximumBytes, platformBriefObjectPath, platformBriefPath,
  type PlatformBriefManifest,
} from './manifest.ts';
import { platformBriefSignInHtml, platformBriefSignInPolicy, platformBriefSignInScript } from './signin.ts';

export type PlatformBriefGateway = Pick<AuthGateway, 'cookies' | 'currentUser' | 'getPreview'>;
export interface PlatformBriefStorage {
  read(path: string, maximumBytes: number): Promise<{ bytes: Uint8Array; contentType: string }>;
}

export function platformBriefHeaders(): Headers {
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
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'",
  });
}

const platformBriefDocumentPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'";

/** Every byte, including screenshots, crosses the same live administrator boundary. */
export async function handlePlatformBrief(
  request: Request, config: AuthConfig, gateway: PlatformBriefGateway, storage: PlatformBriefStorage,
  manifest: PlatformBriefManifest = platformBriefManifest,
): Promise<Response> {
  const headers = platformBriefHeaders();
  let documentRequest = false;
  const respond = (body: string | Uint8Array | null, status = 200) => {
    for (const cookie of gateway.cookies) headers.append('Set-Cookie', cookie);
    // Response requires an ArrayBuffer-backed body, not a possible shared view.
    const bytes = request.method === 'HEAD' ? null : body instanceof Uint8Array ? Uint8Array.from(body).buffer : body;
    return new Response(bytes, { status, headers });
  };
  const signIn = () => {
    headers.set('Content-Type', 'text/html; charset=utf-8');
    headers.set('Content-Security-Policy', platformBriefSignInPolicy);
    headers.set('Content-Length', String(Buffer.byteLength(platformBriefSignInHtml)));
    return respond(platformBriefSignInHtml, 401);
  };
  try {
    const url = new URL(request.url);
    if ((url.origin !== config.origin && url.origin !== config.deploymentOrigin) || url.pathname !== platformBriefPath || url.hash) {
      throw new ApiError(404, 'Not found.');
    }
    if (url.searchParams.has('signin')) {
      if (url.search !== '?signin=1') throw new ApiError(404, 'Not found.');
      if (!['GET', 'HEAD'].includes(request.method)) {
        headers.set('Allow', 'GET, HEAD');
        throw new ApiError(405, 'Method not allowed.');
      }
      headers.set('Content-Type', 'application/javascript; charset=utf-8');
      headers.set('Content-Length', String(Buffer.byteLength(platformBriefSignInScript)));
      return respond(platformBriefSignInScript);
    }
    const embedded = url.search === '?embed=1';
    if (!embedded && ([...url.searchParams.keys()].some(key => key !== 'asset') || url.searchParams.getAll('asset').length > 1)) throw new ApiError(404, 'Not found.');
    const name = url.searchParams.get('asset') ?? 'index.html';
    const contentType = platformBriefContentType(name);
    if (!contentType || !Object.hasOwn(manifest.assets, name)) throw new ApiError(404, 'Not found.');
    documentRequest = name === 'index.html';
    if (!['GET', 'HEAD'].includes(request.method)) {
      headers.set('Allow', 'GET, HEAD');
      throw new ApiError(405, 'Method not allowed.');
    }
    const user = await gateway.currentUser();
    if (!user?.isActive || !user.activated) {
      if (documentRequest) return signIn();
      throw new ApiError(401, 'Sign in required.');
    }
    if (!user.isAdmin || await gateway.getPreview()) throw new ApiError(403, 'Access denied.');

    const asset = manifest.assets[name], objectPath = manifest.prefix + '/' + name;
    if (!Object.hasOwn(manifest.assets, name) || !asset || !platformBriefObjectPath.test(objectPath)
      || asset.contentType !== contentType || !Number.isSafeInteger(asset.size)
      || asset.size < 1 || asset.size > platformBriefMaximumBytes
      || !/^[a-f0-9]{64}$/.test(asset.sha256) || /^0+$/.test(asset.sha256)) {
      throw new ApiError(503, 'Brief unavailable.');
    }
    const content = await storage.read(objectPath, asset.size);
    // Supabase intentionally serves stored HTML as plain text. The immutable
    // manifest and SHA, not an untrusted filename, authorize this HTML response.
    const storedType = content.contentType.split(';')[0].trim().toLowerCase();
    const validStoredType = storedType === asset.contentType || asset.contentType === 'text/html' && storedType === 'text/plain';
    if (!(content.bytes instanceof Uint8Array) || content.bytes.byteLength !== asset.size
      || !validStoredType
      || createHash('sha256').update(content.bytes).digest('hex') !== asset.sha256) {
      throw new ApiError(503, 'Brief unavailable.');
    }
    // Only the authenticated document may call the separate owner-draft API.
    // Assets and error responses retain the stricter connect-src 'none' policy.
    if (documentRequest) {
      headers.set('Content-Security-Policy', embedded
        ? platformBriefDocumentPolicy.replace("frame-ancestors 'none'", "frame-ancestors 'self'")
        : platformBriefDocumentPolicy);
      if (embedded) headers.set('X-Frame-Options', 'SAMEORIGIN');
    }
    headers.set('Content-Type', asset.contentType + (asset.contentType.startsWith('text/') || name === 'brief.js' ? '; charset=utf-8' : ''));
    headers.set('Content-Length', String(asset.size));
    return respond(Buffer.from(content.bytes));
  } catch (error) {
    const status = error instanceof ApiError && [401, 403, 404, 405].includes(error.status) ? error.status : 503;
    if (status === 401 && documentRequest) return signIn();
    const message = status === 401 ? 'Sign in required.' : status === 403 ? 'Access denied.'
      : status === 404 ? 'Not found.' : status === 405 ? 'Method not allowed.' : 'Brief unavailable.';
    return respond(JSON.stringify({ message }), status);
  }
}
