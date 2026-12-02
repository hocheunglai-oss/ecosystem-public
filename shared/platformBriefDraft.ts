export const PLATFORM_BRIEF_DRAFT_PATH = '/api/admin/platform-brief-draft';
export const PLATFORM_BRIEF_DRAFT_MAX_BYTES = 128 * 1024;
export const PLATFORM_BRIEF_DRAFT_MAX_BLOCKS = 100;
export const PLATFORM_BRIEF_DRAFT_MAX_TEXT = 8 * 1024;
export const PLATFORM_BRIEF_DRAFT_MAX_REVISION = 999_999_999_999;
export const PLATFORM_BRIEF_DRAFT_BLOCK_ID = /^[a-z][a-z0-9-]{0,63}$/;

/** Immutable Storage record. Published HTML, scripts and images remain immutable. */
export interface PlatformBriefDraftRecord {
  baseVersion: string;
  revision: number;
  blocks: Record<string, string>;
}

/** API DTO. ownerId is a stale-tab precondition; the server session remains authoritative. */
export interface PlatformBriefDraft extends PlatformBriefDraftRecord {
  ownerId: string;
}
