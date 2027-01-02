import type { ParserSnapshot } from './parserService.ts';
import type { FixtureAssignment } from './fixtureWorkflow.ts';

export type CommercialEnquiryStatus = 'draft' | 'confirmed';
export type CommercialEnquiryScope = 'mine' | 'singapore' | 'workbench' | 'lost' | 'lost-records';
export type CommercialEnquiryOutcome = 'postponed' | 'lost' | 'cancelled';
export const buyerLostReasons = [
  'MINIMUM MARGIN', 'CREDIT OR PAYMENT TERMS', 'COVERAGE (SUPPLIER NOT COVERED)',
  'COVERAGE (LIMITED BY CUSTOMER)', 'NOT TIMELY OFFERED', 'DOUBLE TRADING', 'T&C', 'UNKNOWN',
] as const;
export type BuyerLostReason = string;
export function isBuyerReason(value: unknown): value is BuyerLostReason {
  return typeof value === 'string' && value.length > 0 && value.length <= 160 && value.trim() === value && !/\p{Cc}/u.test(value);
}
// Only this projection may cross owners in the Lost Records report.
const lostRecordFields = new Set(['id', 'reference', 'revision', 'status', 'outcome', 'ownerId', 'ownerName',
  'vessel', 'imo', 'eta', 'products', 'port', 'lostReason', 'queue', 'createdAt', 'confirmedAt', 'updatedAt']);
function reportFields(value: unknown, keys: string[]) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => typeof (value as Record<string, unknown>)[key] === 'string');
}
export function isLostRecordSummary(value: unknown): value is { ownerId: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return row.status === 'confirmed' && row.outcome === 'lost' && row.queue === null && isBuyerReason(row.lostReason)
    && Object.keys(row).length === lostRecordFields.size && typeof row.ownerId === 'string' && Number.isSafeInteger(row.revision)
    && Object.entries(row).every(([key, item]) => lostRecordFields.has(key)
      && (['port', 'products', 'queue', 'revision'].includes(key) || typeof item === 'string'))
    && (row.port === null || reportFields(row.port, ['id', 'countryCode', 'countryName', 'portName']))
    && Array.isArray(row.products) && row.products.every(item => reportFields(item, ['grade', 'quantityText']));
}
export interface CommercialProduct { grade: 'HSFO' | 'VLSFO' | 'LSMGO'; quantityText: string }
export interface EnquiryVesselQuery {
  dataMode: 'live'; action: 'vessel-history'; imo: string; vessel: string; products: CommercialProduct[];
}
export interface VesselHistoryRow {
  label: 'DUP-EXACT' | 'DUP-PARTIAL' | 'Stemmed' | 'Lost';
  value: string;
  date?: string;
  nameOnly?: boolean;
}
export const hasEnquiryImo = (value: string) => /^[0-9]{7}$/.test(value.trim());
/** Immutable, client-reported parsing evidence; an inbox link is independently verified. */
export interface CommercialSource { rawText: string; parsed: ParserSnapshot | null; parserVersion: string | null; inboxId: string | null }
export interface CommercialReviewed {
  vessel: string; imo: string; eta: string; portId: string | null;
  buyerText: string | null; buyerId: null;
  products: CommercialProduct[]; remarks: string; rmk: boolean;
  viscosity: string[]; formattedText: string; warnings: string[];
}
export interface CommercialPort { id: string; countryCode: string; countryName: string; portName: string }
export const deliveryStates = ['queued', 'claimed', 'sending', 'sent', 'manual_review', 'failed_before_send'] as const;
export type AlertState = 'pending' | 'sending' | 'accepted' | 'failed' | 'unconfirmed';
export interface DispatchAlertStatus { email: AlertState; whatsapp?: AlertState; automatic: boolean }
export type SpcDestination = 'private' | 'msc';
export type SpcGroups = Record<SpcDestination, string>;
export interface CommercialQueue {
  spcDestination?: SpcDestination;
  outage?: 'paused' | 'offline'; alert?: DispatchAlertStatus;
  status: 'awaiting_connection'; queuedAt: string; delivery?: typeof deliveryStates[number]; retry?: 1 | 2; attempts?: number; userRetries?: number }
export function deliveryLabel(queue: CommercialQueue, label = deliveryStatus(queue)): string {
  return queue.spcDestination ? queue.spcDestination.toUpperCase() + ' · ' + label : label;
}
function deliveryStatus(queue: CommercialQueue): string {
  if (!queue.delivery) return 'Awaiting connection';
  if (queue.delivery === 'sent') return 'Sent to WhatsApp';
  const attempts = queue.attempts ? ' · ' + queue.attempts + (queue.attempts === 1 ? ' attempt' : ' attempts') : '';
  if (queue.delivery === 'manual_review') return 'Delivery unconfirmed' + attempts;
  if (queue.delivery === 'failed_before_send') return 'Failed to send' + (queue.outage ? ' · Dispatcher ' + queue.outage : '') + attempts;
  if (queue.delivery === 'queued' && queue.retry) return 'WhatsApp retry queued';
  return queue.delivery === 'queued' ? 'Queued for WhatsApp' : 'Sending to WhatsApp' + attempts;
}
/** Safe projection used by both lists; never contains source, buyer or private notes. */
export interface CommercialEnquirySummary {
  batchId?: string; batchSize?: number; batchPosition?: number; batchCanResend?: boolean;
  id: string; reference: string; ownerId: string; ownerName: string; revision: number;
  status: CommercialEnquiryStatus; vessel: string; imo: string; eta: string;
  products: CommercialProduct[]; port: CommercialPort | null; queue: CommercialQueue | null;
  createdAt: string; updatedAt: string; confirmedAt: string | null;
  fixture?: FixtureAssignment;
  outcome?: CommercialEnquiryOutcome;
  lostReason?: BuyerLostReason;
}
export interface CommercialEnquiry extends CommercialEnquirySummary { source: CommercialSource; reviewed: CommercialReviewed; workingText?: string }
export interface CommercialEnquiryPage { spcGroups?: SpcGroups; items: CommercialEnquirySummary[]; nextCursor: string | null }
export interface CommercialEnquiryMutation {
  spcDestination?: SpcDestination;
  dataMode: 'live'; requestId: string; id: string; expectedRevision: number;
  action: 'save' | 'confirm' | 'amend' | 'reoffer'; source: CommercialSource; reviewed: CommercialReviewed;
  workingText?: string;
}
export type CommercialEnquiryDecision = Pick<CommercialEnquiryMutation, 'id' | 'requestId' | 'dataMode' | 'expectedRevision'> &
  ({ action: 'cancel' | 'postpone' } | { action: 'lost'; lostReason: BuyerLostReason });
export type DispatchAlert = Pick<CommercialEnquiryMutation, 'id' | 'requestId' | 'dataMode' | 'expectedRevision'> & { action: 'alert-dispatch' };
export type CommercialDeliveryRetry = Pick<CommercialEnquiryMutation, 'id' | 'requestId' | 'dataMode' | 'expectedRevision'> & { action: 'retry-delivery' | 'resend-unconfirmed' | 'confirm-not-sent' };
export interface CommercialEnquiryMutationResult { requestId: string; item: CommercialEnquiry }
export interface EmailBatchRow { inboxId: string; rawText: string; receivedAt: string; record: CommercialEnquiry | null; multiple?: boolean }
export interface EmailBatchWrite {
  dataMode: 'live'; requestId: string; batchId: string; action: 'save-batch' | 'confirm-batch';
  items: CommercialEnquiryMutation[];
}
export interface DraftBatchCancellation {
  dataMode: 'live'; requestId: string; batchId: string; action: 'cancel-drafts';
  items: { id: string; inboxId: string; expectedRevision: number }[];
}
export interface SentBatchRow extends CommercialEnquirySummary { canResend: boolean }
export interface SentBatchWrite {
  dataMode: 'live'; requestId: string; batchId: string; action: 'retry-batch' | 'cancel-batch';
  items: (Pick<CommercialEnquiryMutation, 'id' | 'expectedRevision'> & { unconfirmed?: true })[];
}
export const emailBatchBytes = 2_000_000;
export type CommercialEnquiryQuery = { dataMode: 'live'; id: string } | { dataMode: 'live'; inboxId: string } | { dataMode: 'live'; scope: CommercialEnquiryScope; limit: number; cursor?: string; search?: string; ids?: string[] };
