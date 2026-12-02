import {
  PLATFORM_BRIEF_DRAFT_BLOCK_ID,
  PLATFORM_BRIEF_DRAFT_MAX_BLOCKS,
  PLATFORM_BRIEF_DRAFT_MAX_REVISION,
  PLATFORM_BRIEF_DRAFT_MAX_TEXT,
  type PlatformBriefDraft,
  type PlatformBriefDraftRecord,
} from '../../shared/platformBriefDraft.ts';
import { ApiError } from '../auth/validation.ts';
import { ecoPlatformBriefDraftObjectPath } from '../../config/ecoPrivateStorage.mjs';

const baseVersionPattern = /^versions\/[a-z0-9][a-z0-9-]{0,79}$/;
const ownerPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const filenamePattern = /^([0-9]{12})\.json$/;
const prefixPattern = /^drafts\/versions\/[a-z0-9][a-z0-9-]{0,79}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const forbiddenControls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const encoder = new TextEncoder();

const invalid = (): never => { throw new ApiError(400, 'Invalid draft.'); };
function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const actual = Object.keys(value);
  if (actual.length !== keys.length || actual.some(key => !keys.includes(key))) return invalid();
  return value as Record<string, unknown>;
}

export function validPlatformBriefBaseVersion(value: unknown): value is string {
  return typeof value === 'string' && baseVersionPattern.test(value);
}

/** Strict JSON contract shared by incoming saves and immutable stored revisions. */
function record(value: unknown, keys: readonly string[]): PlatformBriefDraftRecord {
  const input = object(value, keys);
  if (!validPlatformBriefBaseVersion(input.baseVersion)
    || !Number.isSafeInteger(input.revision) || Number(input.revision) < 0
    || Number(input.revision) > PLATFORM_BRIEF_DRAFT_MAX_REVISION
    || !input.blocks || typeof input.blocks !== 'object' || Array.isArray(input.blocks)) return invalid();
  const entries = Object.entries(input.blocks);
  if (entries.length > PLATFORM_BRIEF_DRAFT_MAX_BLOCKS) return invalid();
  const blocks: Record<string, string> = {};
  for (const [id, text] of entries.sort(([left], [right]) => left.localeCompare(right))) {
    if (!PLATFORM_BRIEF_DRAFT_BLOCK_ID.test(id) || typeof text !== 'string'
      || encoder.encode(text).byteLength > PLATFORM_BRIEF_DRAFT_MAX_TEXT || forbiddenControls.test(text)) return invalid();
    blocks[id] = text;
  }
  return { baseVersion: input.baseVersion, revision: Number(input.revision), blocks };
}

export function platformBriefDraftRecord(value: unknown): PlatformBriefDraftRecord {
  return record(value, ['baseVersion', 'revision', 'blocks']);
}

export function platformBriefDraft(value: unknown): PlatformBriefDraft {
  const input = object(value, ['ownerId', 'baseVersion', 'revision', 'blocks']);
  if (typeof input.ownerId !== 'string' || !ownerPattern.test(input.ownerId)) return invalid();
  return { ownerId: input.ownerId.toLowerCase(), ...record(input, ['ownerId', 'baseVersion', 'revision', 'blocks']) };
}

export function platformBriefDraftPrefix(baseVersion: string, ownerId: string): string {
  if (!validPlatformBriefBaseVersion(baseVersion) || !ownerPattern.test(ownerId)) throw new Error('Invalid draft scope.');
  return `drafts/${baseVersion}/${ownerId.toLowerCase()}`;
}

export function isPlatformBriefDraftPrefix(value: string): boolean { return prefixPattern.test(value); }
export function isPlatformBriefDraftObjectPath(value: string): boolean { return ecoPlatformBriefDraftObjectPath.test(value); }

export function platformBriefDraftFilename(revision: number): string {
  if (!Number.isSafeInteger(revision) || revision < 1 || revision > PLATFORM_BRIEF_DRAFT_MAX_REVISION) throw new Error('Invalid draft revision.');
  return `${String(revision).padStart(12, '0')}.json`;
}

export function platformBriefDraftRevision(value: unknown): number {
  if (typeof value !== 'string') throw new Error('Invalid draft revision.');
  const match = filenamePattern.exec(value), revision = match ? Number(match[1]) : 0;
  if (!match || !Number.isSafeInteger(revision) || revision < 1 || revision > PLATFORM_BRIEF_DRAFT_MAX_REVISION) throw new Error('Invalid draft revision.');
  return revision;
}
