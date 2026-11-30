import type { IncomingMessage, ServerResponse } from 'node:http';
import { ecoPlatformBriefBucket } from '../../config/ecoConnections.ts';
import { authConfig, type AuthConfig } from '../auth/config.ts';
import { createAuthGateway } from '../auth/gateway.ts';
import { ApiError } from '../auth/validation.ts';
import { handlePlatformBrief, platformBriefHeaders, type PlatformBriefGateway, type PlatformBriefStorage } from './handler.ts';
import { platformBriefManifest, platformBriefMaximumBytes, platformBriefObjectPath, type PlatformBriefManifest } from './manifest.ts';

async function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw signal.reason;
  return new Promise<T>((resolve, reject) => {
    const aborted = () => { signal.removeEventListener('abort', aborted); reject(signal.reason); };
    signal.addEventListener('abort', aborted, { once: true });
    operation.then(value => { signal.removeEventListener('abort', aborted); resolve(value); },
      error => { signal.removeEventListener('abort', aborted); reject(error); });
  });
}

/** Same private authenticated Storage endpoint used by the existing recovery reader. */
export function createPlatformBriefStorage(config: AuthConfig, fetcher: typeof fetch = fetch, timeoutMs = 15_000): PlatformBriefStorage {
  return { async read(path, maximumBytes) {
    if (!platformBriefObjectPath.test(path) || !Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > platformBriefMaximumBytes
      || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15_000) {
      throw new ApiError(503, 'Brief unavailable.');
    }
    const url = new URL('/storage/v1/object/authenticated/' + ecoPlatformBriefBucket + '/' + path, config.supabaseUrl);
    const signal = AbortSignal.timeout(timeoutMs);
    const response = await abortable(fetcher(url.href, {
      method: 'GET', redirect: 'error', cache: 'no-store', signal,
      headers: { apikey: config.secretKey, Authorization: 'Bearer ' + config.secretKey, 'Accept-Encoding': 'identity' },
    }), signal);
    const unavailable = () => new ApiError(503, 'Brief unavailable.');
    if (response.status !== 200 || response.redirected || response.url && response.url !== url.href || !response.body) {
      void response.body?.cancel().catch(() => {}); throw unavailable();
    }
    const length = response.headers.get('content-length');
    if (length !== null && (!/^\d+$/.test(length) || Number(length) !== maximumBytes)) {
      void response.body.cancel().catch(() => {}); throw unavailable();
    }
    const encoding = response.headers.get('content-encoding');
    if (encoding && encoding.toLowerCase() !== 'identity') { void response.body.cancel().catch(() => {}); throw unavailable(); }
    const reader = response.body.getReader(), chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await abortable(reader.read(), signal);
        if (done) break;
        if (!(value instanceof Uint8Array)) throw unavailable();
        size += value.byteLength;
        if (size > maximumBytes) throw unavailable();
        chunks.push(value);
      }
      if (size !== maximumBytes) throw unavailable();
      return { bytes: Buffer.concat(chunks, size), contentType: response.headers.get('content-type') ?? '' };
    } finally {
      // Do not let an unresponsive provider's cancellation delay the error response.
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  } };
}

export interface PlatformBriefDependencies {
  configure(environment: NodeJS.ProcessEnv): AuthConfig;
  gateway(request: Request, config: AuthConfig): PlatformBriefGateway;
  storage(config: AuthConfig): PlatformBriefStorage;
  manifest: PlatformBriefManifest;
}
const defaults: PlatformBriefDependencies = {
  configure: authConfig, gateway: createAuthGateway, storage: createPlatformBriefStorage, manifest: platformBriefManifest,
};
export async function servePlatformBrief(
  req: IncomingMessage, res: ServerResponse, environment = process.env, dependencies: PlatformBriefDependencies = defaults,
): Promise<void> {
  let response: Response;
  try {
    const config = dependencies.configure(environment), headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
    const request = new Request(new URL(req.url ?? '/', config.origin), { method: req.method, headers });
    response = await handlePlatformBrief(request, config, dependencies.gateway(request, config), dependencies.storage(config), dependencies.manifest);
  } catch {
    response = new Response(req.method === 'HEAD' ? null : JSON.stringify({ message: 'Brief unavailable.' }), { status: 503, headers: platformBriefHeaders() });
  }
  res.statusCode = response.status;
  response.headers.forEach((value, key) => { if (key !== 'set-cookie') res.setHeader(key, value); });
  const cookies = response.headers.getSetCookie();
  if (cookies.length) res.setHeader('Set-Cookie', cookies);
  res.end(Buffer.from(await response.arrayBuffer()));
}
