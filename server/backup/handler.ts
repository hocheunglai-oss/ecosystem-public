import { attachmentMaxBytes, profileAttachmentPath } from '../../shared/attachments.ts';
import { ecoConnections } from '../../config/ecoConnections.ts';
import { classifyEcoPrivateBriefObject, classifyEcoPrivateBriefPath } from '../../config/ecoPrivateStorage.mjs';
import { BackupAuthError, verifyBackupToken } from './oidc.ts';

export const BACKUP_DOWNLOAD_LIMITS = Object.freeze({ objects: 20, requestBytes: 24_576,
  objectBytes: 20 * 1024 * 1024, signedSeconds: 300 });
export interface BackupObject { id: string; bucketId: string; path: string; size: number; version: string | null }
export interface BackupStorage {
  info(path: string, bucketId?: string): Promise<{ id: string; bucketId: string; name: string; size: number; version: string | null; contentType: string; managed?: boolean; sha256?: string | null }>;
  sign(path: string, seconds: number, bucketId?: string): Promise<string>;
}
const FAILURE_STAGES = ['REQUEST', 'AUTHENTICATION', 'INVENTORY', 'OBJECT_INFO', 'ATTACHMENT_INVENTORY', 'SIGNING'] as const;
type FailureStage = typeof FAILURE_STAGES[number];
export interface BackupDownloadFailure { stage: FailureStage; status: number }
/** No provider exception, object path, credential or response body is retained. */
export class BackupStorageError extends Error {
  readonly stage: FailureStage;
  constructor(stage: 'OBJECT_INFO' | 'ATTACHMENT_INVENTORY' | 'SIGNING') {
    super('Backup storage unavailable.'); this.stage = stage;
  }
}
class RequestError extends Error {
  readonly status: number;
  constructor(status: number) { super('Backup request rejected.'); this.status = status; }
}
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const objectPath = new RegExp(`^${uuid}/${uuid}/([a-f0-9]{64})\\.pdf$`);
const objectId = new RegExp(`^${uuid}$`);
const reject = (status = 400): never => { throw new RequestError(status); };
export function parseBackupObjects(value: unknown): BackupObject[] {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).join(',') !== 'objects') reject();
  const objects = (value as { objects: unknown }).objects;
  if (!Array.isArray(objects) || !objects.length || objects.length > BACKUP_DOWNLOAD_LIMITS.objects) reject();
  const paths = new Set(), ids = new Set();
  return (objects as unknown[]).map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return reject();
    const item = value as BackupObject;
    const report = item.bucketId === ecoConnections.supplierReportsBucket;
    const attachment = item.bucketId === ecoConnections.profileAttachmentsBucket;
    const privateBrief = classifyEcoPrivateBriefPath(item.bucketId, item.path, item.size);
    const validPath = report ? objectPath.test(item.path) : attachment ? profileAttachmentPath.test(item.path) : Boolean(privateBrief);
    const validSize = report ? Number.isSafeInteger(item.size) && item.size >= 5 && item.size <= BACKUP_DOWNLOAD_LIMITS.objectBytes
      : attachment ? Number.isSafeInteger(item.size) && item.size >= 0 && item.size <= attachmentMaxBytes : Boolean(privateBrief);
    if (Object.keys(item).sort().join(',') !== 'bucketId,id,path,size,version'
      || !(report || attachment || privateBrief) || typeof item.id !== 'string' || !objectId.test(item.id)
      || typeof item.path !== 'string' || item.path.length > 200
      || !validPath || !validSize
      || (item.version !== null && (typeof item.version !== 'string' || !/^[A-Za-z0-9_.-]{1,200}$/.test(item.version)))
      || paths.has(item.bucketId + '/' + item.path) || ids.has(item.id)) reject();
    paths.add(item.bucketId + '/' + item.path); ids.add(item.id);
    return { id: item.id, bucketId: item.bucketId, path: item.path, size: item.size, version: item.version };
  });
}
export async function handleBackupDownloads(request: Request, storage: BackupStorage, options: {
  enabled: boolean; authenticate?: typeof verifyBackupToken; now?: () => number;
  onFailure?: (failure: BackupDownloadFailure) => void;
}): Promise<Response> {
  const respond = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: {
    'Content-Type': 'application/json', 'Cache-Control': 'private, no-store, max-age=0',
    Pragma: 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  } });
  let stage: FailureStage = 'REQUEST';
  try {
    if (!options.enabled) return respond({ message: 'Not found.' }, 404);
    const url = new URL(request.url);
    if (url.pathname !== ecoConnections.backup.storagePath || url.search) reject(404);
    if (request.method !== 'POST') reject(405);
    stage = 'AUTHENTICATION';
    const authorization = request.headers.get('authorization');
    if (!authorization || !/^Bearer [A-Za-z0-9_.-]{1,16384}$/.test(authorization)) throw new BackupAuthError();
    await (options.authenticate ?? verifyBackupToken)(authorization.slice(7));
    stage = 'REQUEST';
    if (request.headers.has('origin') || request.headers.has('sec-fetch-site')) reject(403);
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') reject();
    const raw = await request.text(); if (Buffer.byteLength(raw) > BACKUP_DOWNLOAD_LIMITS.requestBytes) reject(413);
    let parsed: unknown; try { parsed = JSON.parse(raw); } catch { return reject(); }
    const items = parseBackupObjects(parsed), output = [];
    for (const item of items) {
      stage = 'INVENTORY';
      const current = await storage.info(item.path, item.bucketId);
      const report = item.bucketId === ecoConnections.supplierReportsBucket;
      const attachment = item.bucketId === ecoConnections.profileAttachmentsBucket;
      const privateBrief = classifyEcoPrivateBriefObject(item.bucketId, item.path, item.size, current.contentType);
      if (current.id !== item.id || current.bucketId !== item.bucketId || current.name !== item.path
        || current.size !== item.size || current.version !== item.version
        || (report ? current.contentType !== 'application/pdf' : attachment ? current.managed !== true
          || !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(current.contentType)
          || !(current.sha256 === null || typeof current.sha256 === 'string' && /^[a-f0-9]{64}$/.test(current.sha256)) : !privateBrief)) reject(409);
      const expiresAt = new Date((options.now ?? Date.now)() + BACKUP_DOWNLOAD_LIMITS.signedSeconds * 1000).toISOString();
      stage = 'SIGNING';
      const signed = new URL(await storage.sign(item.path, BACKUP_DOWNLOAD_LIMITS.signedSeconds, item.bucketId));
      if (signed.origin !== `https://${ecoConnections.supabaseProjectRef}.supabase.co`
        || signed.username || signed.password || signed.hash
        || signed.pathname !== `/storage/v1/object/sign/${item.bucketId}/${item.path}`
        || [...signed.searchParams.keys()].join(',') !== 'token' || !signed.searchParams.get('token')) reject(503);
      output.push({ ...item, sha256: report ? objectPath.exec(item.path)![1] : attachment ? current.sha256 : null, url: signed.href, expiresAt });
    }
    return respond({ schemaVersion: 1, projectRef: ecoConnections.supabaseProjectRef, objects: output }, 200);
  } catch (error) {
    const status = error instanceof BackupAuthError ? 401 : error instanceof RequestError ? error.status : 503;
    if (error instanceof BackupStorageError && FAILURE_STAGES.includes(error.stage)) stage = error.stage;
    try { options.onFailure?.({ stage, status }); } catch { /* Diagnostics never alter access or the response. */ }
    return respond({ message: status === 401 ? 'Backup authentication failed.' : 'Backup request unavailable.' }, status);
  }
}
