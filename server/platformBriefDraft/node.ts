import type { IncomingMessage, ServerResponse } from 'node:http';
import { createClient } from '@supabase/supabase-js';
import { ecoPlatformBriefDraftBucket } from '../../config/ecoPrivateStorage.mjs';
import { PLATFORM_BRIEF_DRAFT_MAX_BYTES } from '../../shared/platformBriefDraft.ts';
import { authConfig, type AuthConfig } from '../auth/config.ts';
import { createAuthGateway } from '../auth/gateway.ts';
import { ApiError } from '../auth/validation.ts';
import { platformBriefManifest, type PlatformBriefManifest } from '../platformBrief/manifest.ts';
import {
  handlePlatformBriefDraft,
  platformBriefDraftHeaders,
  type PlatformBriefDraftGateway,
  type PlatformBriefDraftStorage,
} from './handler.ts';
import { isPlatformBriefDraftObjectPath, isPlatformBriefDraftPrefix } from './validation.ts';

interface DraftBucket {
  list(prefix: string, options: { limit: number; offset: number; sortBy: { column: 'name'; order: 'desc' } }): Promise<{ data: unknown; error: unknown }>;
  upload(path: string, bytes: Uint8Array, options: { contentType: 'application/json'; cacheControl: '0'; upsert: false }): Promise<{ data: unknown; error: unknown }>;
}

async function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw signal.reason;
  return new Promise<T>((resolve, reject) => {
    const aborted = () => { signal.removeEventListener('abort', aborted); reject(signal.reason); };
    signal.addEventListener('abort', aborted, { once: true });
    operation.then(value => { signal.removeEventListener('abort', aborted); resolve(value); },
      error => { signal.removeEventListener('abort', aborted); reject(error); });
  });
}

function property(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
}
function duplicate(error: unknown): boolean {
  return property(error, 'code') === 'ResourceAlreadyExists' || property(error, 'status') === 409 || property(error, 'statusCode') === '409';
}

/** The provider client is injected so all path, ordering and duplicate semantics are testable offline. */
export function createPlatformBriefDraftStorage(
  config: AuthConfig,
  bucket: DraftBucket,
  fetcher: typeof fetch = fetch,
  timeoutMs = 15_000,
): PlatformBriefDraftStorage {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15_000) throw new Error('Invalid storage timeout.');
  return {
    async latest(prefix) {
      if (!isPlatformBriefDraftPrefix(prefix)) throw new Error('Invalid draft scope.');
      const signal = AbortSignal.timeout(timeoutMs);
      const { data, error } = await abortable(bucket.list(prefix, { limit: 1, offset: 0, sortBy: { column: 'name', order: 'desc' } }), signal);
      if (error || !Array.isArray(data) || data.length > 1) throw new Error('Storage unavailable.');
      if (data.length === 0) return null;
      const item = data[0];
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Storage unavailable.');
      const name = property(item, 'name'), id = property(item, 'id'), metadata = property(item, 'metadata');
      const size = property(metadata, 'size'), mime = property(metadata, 'mimetype');
      if (typeof name !== 'string' || typeof id !== 'string' || !id || !/^\d{12}\.json$/.test(name)
        || !Number.isSafeInteger(size) || Number(size) < 1 || Number(size) > PLATFORM_BRIEF_DRAFT_MAX_BYTES
        || mime !== 'application/json') throw new Error('Storage unavailable.');
      return { name, size: Number(size) };
    },
    async read(path, maximumBytes) {
      if (!isPlatformBriefDraftObjectPath(path) || !Number.isSafeInteger(maximumBytes)
        || maximumBytes < 1 || maximumBytes > PLATFORM_BRIEF_DRAFT_MAX_BYTES) throw new Error('Invalid draft object.');
      const url = new URL(`/storage/v1/object/authenticated/${ecoPlatformBriefDraftBucket}/${path}`, config.supabaseUrl);
      const signal = AbortSignal.timeout(timeoutMs);
      const response = await abortable(fetcher(url.href, {
        method: 'GET', redirect: 'error', cache: 'no-store', signal,
        headers: { apikey: config.secretKey, Authorization: `Bearer ${config.secretKey}`, 'Accept-Encoding': 'identity' },
      }), signal);
      const unavailable = () => new Error('Storage unavailable.');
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
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    },
    async create(path, bytes) {
      if (!isPlatformBriefDraftObjectPath(path) || !(bytes instanceof Uint8Array)
        || bytes.byteLength < 1 || bytes.byteLength > PLATFORM_BRIEF_DRAFT_MAX_BYTES) throw new Error('Invalid draft object.');
      const signal = AbortSignal.timeout(timeoutMs);
      const { data, error } = await abortable(bucket.upload(path, Uint8Array.from(bytes), { contentType: 'application/json', cacheControl: '0', upsert: false }), signal);
      if (error) {
        if (duplicate(error)) return false;
        throw new Error('Storage unavailable.');
      }
      if (!data || typeof data !== 'object' || property(data, 'path') !== path
        || property(data, 'fullPath') !== `${ecoPlatformBriefDraftBucket}/${path}`) throw new Error('Storage unavailable.');
      return true;
    },
  };
}

export interface PlatformBriefDraftDependencies {
  configure(environment: NodeJS.ProcessEnv): AuthConfig;
  gateway(request: Request, config: AuthConfig): PlatformBriefDraftGateway;
  storage(config: AuthConfig): PlatformBriefDraftStorage;
  manifest: Pick<PlatformBriefManifest, 'prefix'>;
}

const defaults: PlatformBriefDraftDependencies = {
  configure: authConfig,
  gateway: createAuthGateway,
  storage(config) {
    const service = createClient(config.supabaseUrl, config.secretKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: (input, init) => fetch(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) }) },
    });
    const source = service.storage.from(ecoPlatformBriefDraftBucket);
    const bucket: DraftBucket = {
      list: (prefix, options) => source.list(prefix, options),
      upload: (path, bytes, options) => source.upload(path, bytes, options),
    };
    return createPlatformBriefDraftStorage(config, bucket);
  },
  manifest: platformBriefManifest,
};

export async function servePlatformBriefDraft(
  req: IncomingMessage & { body?: unknown },
  res: ServerResponse,
  environment = process.env,
  dependencies: PlatformBriefDraftDependencies = defaults,
): Promise<void> {
  let response: Response;
  try {
    const declared = req.headers['content-length'];
    if (typeof declared === 'string' && /^\d+$/.test(declared) && Number(declared) > PLATFORM_BRIEF_DRAFT_MAX_BYTES) throw new ApiError(413, 'Request too large.');
    const config = dependencies.configure(environment), headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
    let body: string | undefined;
    if (req.method === 'POST') {
      if (req.body !== undefined) body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      else {
        const chunks: Buffer[] = []; let size = 0;
        for await (const chunk of req) {
          const bytes = Buffer.from(chunk); size += bytes.byteLength;
          if (size > PLATFORM_BRIEF_DRAFT_MAX_BYTES) throw new ApiError(413, 'Request too large.');
          chunks.push(bytes);
        }
        body = Buffer.concat(chunks).toString('utf8');
      }
      if (Buffer.byteLength(body ?? '') > PLATFORM_BRIEF_DRAFT_MAX_BYTES) throw new ApiError(413, 'Request too large.');
    }
    const request = new Request(new URL(req.url ?? '/', config.origin), { method: req.method, headers, body });
    response = await handlePlatformBriefDraft(request, config, dependencies.gateway(request, config), dependencies.storage(config), dependencies.manifest);
  } catch (error) {
    const status = error instanceof ApiError && error.status === 413 ? 413 : 503;
    response = new Response(JSON.stringify({ message: status === 413 ? 'Request too large.' : 'Draft unavailable.' }), { status, headers: platformBriefDraftHeaders() });
  }
  res.statusCode = response.status;
  response.headers.forEach((value, key) => { if (key !== 'set-cookie') res.setHeader(key, value); });
  const cookies = response.headers.getSetCookie();
  if (cookies.length) res.setHeader('Set-Cookie', cookies);
  res.end(await response.text());
}
