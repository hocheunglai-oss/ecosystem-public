import { isBuyerReason, isLostRecordSummary, deliveryStates } from '../../shared/commercialEnquiries';
import type {
  EmailBatchRow, EmailBatchWrite, SentBatchRow, SentBatchWrite,
  DispatchAlert, CommercialDeliveryRetry, CommercialEnquiry, CommercialEnquiryDecision, CommercialEnquiryMutation, CommercialEnquiryMutationResult,
  CommercialEnquiryPage, CommercialEnquiryScope, CommercialEnquirySummary, VesselHistoryRow, EnquiryVesselQuery,
} from '../../shared/commercialEnquiries';
import { assertSessionAvailable } from './sessionGuard';
import { assertLiveDataWritable } from './testWorkspaceGuard';
import {
  fixtureGrades, isFixtureDate, type FixtureAssignment, type FixtureMutation, type FixtureOptions,
} from '../../shared/fixtureWorkflow';
import { fixtureHistoryPageSize, type FixtureHistoryPage, type FixtureCancellationMutation, type FixtureRegisterEditor, type FixtureRegisterMutation } from '../../shared/fixtureHistory';

const unavailable = () => new Error('Enquiries are unavailable. Try again.');
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const strings = <K extends string>(value: unknown, keys: K[]): value is Record<string, unknown> & Record<K, string> =>
  record(value) && keys.every(key => typeof value[key] === 'string');
function summary(value: unknown, owner: string): CommercialEnquirySummary {
  if (!record(value) || !uuid(value.id) || !uuid(value.ownerId) || value.ownerId !== owner
    || !Number.isSafeInteger(value.revision) || Number(value.revision) < 1
    || !['draft', 'confirmed'].includes(String(value.status))
    || value.outcome !== undefined && !['postponed', 'lost', 'cancelled'].includes(String(value.outcome))
    || value.outcome === 'lost' && !isBuyerReason(value.lostReason)
    || !strings(value, ['reference', 'ownerName', 'vessel', 'imo', 'eta', 'createdAt', 'updatedAt'])
    || !Array.isArray(value.products) || value.products.some(item => !record(item) || !['HSFO', 'VLSFO', 'LSMGO'].includes(String(item.grade)) || typeof item.quantityText !== 'string')
    || value.port !== null && !strings(value.port, ['id', 'countryCode', 'countryName', 'portName'])
    || value.queue !== null && (!record(value.queue) || value.queue.status !== 'awaiting_connection' || typeof value.queue.queuedAt !== 'string'
      || value.queue.spcDestination !== undefined && value.queue.spcDestination !== 'private' && value.queue.spcDestination !== 'msc'
      || [value.queue.attempts, value.queue.userRetries].some(n => n !== undefined && (!Number.isSafeInteger(n) || Number(n) < 0))
      || value.queue.retry !== undefined && (value.queue.delivery !== 'queued' || value.queue.retry !== 1 && value.queue.retry !== 2)
      || value.queue.delivery !== undefined && !(deliveryStates as readonly unknown[]).includes(value.queue.delivery))) throw unavailable();
  // List rows intentionally omit all source text, buyer data and private notes.
  const item = Object.fromEntries(['id', 'reference', 'ownerId', 'ownerName', 'revision', 'status', 'vessel', 'imo', 'eta', 'products', 'port', 'queue', 'createdAt', 'updatedAt', 'confirmedAt']
    .map(key => [key, value[key]])) as unknown as CommercialEnquirySummary;
  if (value.outcome) item.outcome = value.outcome as CommercialEnquirySummary['outcome'];
  if (value.outcome === 'lost') item.lostReason = value.lostReason as CommercialEnquirySummary['lostReason'];
  if (value.fixture !== undefined) item.fixture = fixtureAssignment(value.fixture);
  if (uuid(value.batchId) && Number.isSafeInteger(value.batchSize) && Number.isSafeInteger(value.batchPosition)
    && Number(value.batchPosition) >= 1 && Number(value.batchPosition) <= Number(value.batchSize) && Number(value.batchSize) <= 60) {
    item.batchId = value.batchId;
    item.batchCanResend = value.batchCanResend === true;
    item.batchSize = Number(value.batchSize);
    item.batchPosition = Number(value.batchPosition);
  }
  return item;
}
export function commercialDetail(value: unknown, owner: string): CommercialEnquiry {
  const item = summary(value, owner);
  if (!record(value) || !record(value.source) || typeof value.source.rawText !== 'string'
    || value.workingText !== undefined && typeof value.workingText !== 'string'
    || !record(value.reviewed) || !strings(value.reviewed, ['vessel', 'imo', 'eta', 'remarks', 'formattedText'])
    || !Array.isArray(value.reviewed.products) || !Array.isArray(value.reviewed.warnings)
    || value.reviewed.warnings.some(warning => typeof warning !== 'string') || !Array.isArray(value.reviewed.viscosity)
    || typeof value.reviewed.rmk !== 'boolean') throw unavailable();
  return { ...item, source: value.source, reviewed: value.reviewed,
    ...(typeof value.workingText === 'string' ? { workingText: value.workingText } : {}) } as unknown as CommercialEnquiry;
}
export function commercialPage(value: unknown, owner: string, scope: CommercialEnquiryScope = 'mine'): CommercialEnquiryPage {
  if (!record(value) || !Array.isArray(value.items) || value.items.length > 100 || value.nextCursor !== null && typeof value.nextCursor !== 'string') throw unavailable();
  const { spcGroups } = value;
  if (spcGroups !== undefined && (scope !== 'workbench' || !strings(spcGroups, ['private','msc'])
    || spcGroups.private === spcGroups.msc)) throw unavailable();
  return { ...(spcGroups && { spcGroups }), items: value.items.map(item => {
    if (scope !== 'lost-records') return summary(item, owner);
    if (!isLostRecordSummary(item)) throw unavailable();
    return summary(item, item.ownerId);
  }), nextCursor: value.nextCursor };
}
async function request(query: URLSearchParams, input?: DispatchAlert | EnquiryVesselQuery | CommercialEnquiryMutation | CommercialEnquiryDecision | CommercialDeliveryRetry | EmailBatchWrite | SentBatchWrite | FixtureMutation | FixtureRegisterMutation | FixtureCancellationMutation, signal?: AbortSignal, resource: 'records' | 'fixtures' | 'fixture-history' = 'records'): Promise<unknown> {
  // Keep LIVE records out of TEST.
  assertSessionAvailable(); assertLiveDataWritable();
  const path = resource === 'fixture-history' ? '/api/access/fixture-history' : `/api/enquiries/${resource}`;
  const response = await fetch(path + (query.size ? `?${query}` : ''), {
    method: input ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
    headers: { 'X-Eco-Data-Mode': 'live', ...(input ? { 'Content-Type': 'application/json', 'X-Eco-Request': '1' } : {}) },
    body: input ? JSON.stringify(input) : undefined,
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(25_000)]) : AbortSignal.timeout(25_000),
  });
  if (!response.headers.get('content-type')?.includes('application/json')) throw unavailable();
  const text = await response.text();
  if (text.length > 2_000_000) throw unavailable();
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw unavailable(); }
  if (!response.ok) throw Object.assign(new Error(record(data) && typeof data.message === 'string' ? data.message : 'Enquiry could not be saved.'), { status: response.status });
  return data;
}
async function batchRows(owner: string, id: string, signal: AbortSignal, key: 'batch' | 'sentBatch'): Promise<unknown[]> {
  const data = await request(new URLSearchParams({ [key]: id }), undefined, signal);
  if (!record(data) || data.ownerId !== owner || data.batchId !== id || !Array.isArray(data.items)
    || !data.items.length || data.items.length > 60) throw unavailable();
  return data.items;
}
export const commercialEnquiryApi = {
  alertDispatch: async ({ id, revision }: CommercialEnquirySummary) => {
    const data = await request(new URLSearchParams(), { action: 'alert-dispatch', dataMode: 'live',
      requestId: crypto.randomUUID(), id, expectedRevision: revision });
    if (!record(data) || typeof data.state !== 'string') throw unavailable();
    return { state: data.state, whatsapp: typeof data.whatsapp === 'string' ? data.whatsapp : undefined, phone: typeof data.phone === 'string' && /^\+[1-9]\d{7,14}$/.test(data.phone) ? data.phone.slice(1) : '' };
  },
  vesselHistory: async (query: Pick<EnquiryVesselQuery, 'imo' | 'vessel' | 'products'>, signal: AbortSignal): Promise<VesselHistoryRow[]> => {
    const data = await request(new URLSearchParams(), { ...query, action: 'vessel-history', dataMode: 'live' }, signal);
    if (!Array.isArray(data) || data.some(row => !strings(row, ['label','value'])
      || (row.date !== undefined && !isFixtureDate(row.date)))) throw unavailable();
    return data;
  },
  batch: async (owner: string, batch: string, signal: AbortSignal): Promise<EmailBatchRow[]> => {
    return (await batchRows(owner, batch, signal, 'batch')).map(row => {
      if (!record(row) || !uuid(row.inboxId) || typeof row.rawText !== 'string' || typeof row.receivedAt !== 'string'
        || !Number.isFinite(Date.parse(row.receivedAt))) throw unavailable();
      const item = row.record === null ? null : commercialDetail(row.record, owner);
      if (item && (item.batchId !== batch || item.source.inboxId !== row.inboxId || item.status !== 'draft' || item.outcome)) throw unavailable();
      return { inboxId: row.inboxId, rawText: row.rawText, receivedAt: row.receivedAt, record: item };
    });
  },
  sentBatch: async (owner: string, sentBatch: string, signal: AbortSignal): Promise<SentBatchRow[]> => {
    let position = 0;
    return (await batchRows(owner, sentBatch, signal, 'sentBatch')).map(row => {
      const item = summary(row, owner);
      if (!record(row) || typeof row.canResend !== 'boolean' || item.batchId !== sentBatch
        || !item.batchPosition || item.batchPosition <= position || item.status !== 'confirmed' || item.fixture || item.outcome
        || !item.queue?.delivery || row.canResend && item.queue.delivery !== 'failed_before_send'
        || row.canResendUnconfirmed && item.queue.delivery !== 'manual_review') throw unavailable();
      position = item.batchPosition;
      return { ...item, canResend: row.canResend || row.canResendUnconfirmed === true };
    });
  },
  writeBatch: async (input: EmailBatchWrite | SentBatchWrite, signal?: AbortSignal) => {
    const sent = input.action === 'retry-batch' || input.action === 'cancel-batch';
    const data = await request(new URLSearchParams({ [sent ? 'sentBatch' : 'batch']: input.batchId }), input, signal);
    if (!record(data) || data.requestId !== input.requestId || !Array.isArray(data.ids)
      || data.ids.length !== input.items.length || data.ids.some((id, i) => id !== input.items[i].id)) throw unavailable();
  },
  page: async (owner: string, scope: CommercialEnquiryScope, cursor?: string, signal?: AbortSignal,
    filters: { search?: string; ids?: string[] } = {}) =>
    commercialPage(await request(new URLSearchParams({
      scope, limit: '25', ...(cursor ? { cursor } : {}),
      ...(filters.search ? { search: filters.search } : {}), ...(filters.ids ? { ids: filters.ids.join(',') } : {}),
    }), undefined, signal), owner, scope),
  detail: async (owner: string, id: string, signal?: AbortSignal) => {
    const data = await request(new URLSearchParams({ id }), undefined, signal);
    if (!record(data)) throw unavailable();
    const item = commercialDetail(data.item, owner);
    if (item.id !== id) throw unavailable();
    return item;
  },
  byInbox: async (owner: string, inboxId: string, signal?: AbortSignal) => {
    const data = await request(new URLSearchParams({ inboxId }), undefined, signal);
    if (!record(data)) throw unavailable();
    if (data.item === null) return null;
    const item = commercialDetail(data.item, owner);
    if (item.source.inboxId !== inboxId) throw unavailable();
    return item;
  },
  mutate: async (owner: string, input: CommercialEnquiryMutation | CommercialEnquiryDecision | CommercialDeliveryRetry, signal?: AbortSignal): Promise<CommercialEnquiryMutationResult> => {
    const data = await request(new URLSearchParams(), input, signal);
    if (!record(data) || data.requestId !== input.requestId) throw unavailable();
    const item = commercialDetail(data.item, owner);
    if (item.id !== input.id) throw unavailable();
    return { requestId: input.requestId, item };
  },
};

function fixtureAssignment(value: unknown): FixtureAssignment {
  if (!record(value) || !uuid(value.id) || !uuid(value.supplierTraderId) || typeof value.supplierTrader !== 'string'
      || !Number.isSafeInteger(value.revision) || Number(value.revision) < 1 || (value.status !== 'pending' && value.status !== 'confirmed')
      || !isFixtureDate(value.date) || !isFixtureDate(value.eta) || typeof value.etaReviewed !== 'boolean'
      || !['date', 'range', 'earliest'].includes(String(value.etaKind))
      || (value.etaKind === 'range' ? !isFixtureDate(value.etaEnd) || value.etaEnd <= value.eta : value.etaEnd !== null)) throw unavailable();
  return { id: value.id, revision: Number(value.revision), confirmed: value.status === 'confirmed',
    status: value.deleted === true ? 'deleted' : value.cancelled === true ? 'cancelled' : value.status, supplierTraderId: value.supplierTraderId,
    supplierTrader: value.supplierTrader, date: value.date, eta: value.eta, etaEnd: value.etaEnd as string | null,
    etaKind: value.etaKind as FixtureAssignment['etaKind'], etaReviewed: value.etaReviewed };
}
export const fixtureApi = {
  history: async (query: string, signal: AbortSignal) => {
    const page = await request(new URLSearchParams(query), undefined, signal, 'fixture-history') as FixtureHistoryPage;
    if (!Array.isArray(page?.items) || page.items.length > fixtureHistoryPageSize || !Number.isSafeInteger(page.total) ||
        page.total < page.items.length) throw unavailable();
    return page;
  },
  pending: async (id: string, signal?: AbortSignal) => {
    const value = await request(new URLSearchParams({ id }), undefined, signal, 'fixtures');
    const fixture = fixtureAssignment(value);
    if (!record(value) || !uuid(value.enquiryId) || fixture.id !== id || fixture.confirmed || fixture.status === 'deleted') throw unavailable();
    return { enquiryId: value.enquiryId, fixture };
  },
  options: async (signal?: AbortSignal): Promise<FixtureOptions> => {
    const value = await request(new URLSearchParams({ options: '1' }), undefined, signal, 'fixtures');
    if (!record(value) || !Array.isArray(value.traders) || value.traders.some(trader => !record(trader) || !uuid(trader.id) || !strings(trader, ['name', 'office']))
      || !Array.isArray(value.accounts) || value.accounts.some(account => !strings(account, ['id', 'name'])) || !record(value.quantityReview)) throw unavailable();
    const ranges = value.quantityReview;
    for (const grade of fixtureGrades) {
      const range = ranges[grade];
      if (!record(range) || typeof range.min !== 'number' || typeof range.max !== 'number' || !Number.isFinite(range.min)
          || !Number.isFinite(range.max) || range.min <= 0 || range.max < range.min) throw unavailable();
    }
    return value as unknown as FixtureOptions;
  },
  editor: async (id: string, signal?: AbortSignal) => {
    const value = await request(new URLSearchParams({ edit: id }), undefined, signal, 'fixtures');
    if (!record(value) || !record(value.item) || value.item.id !== id || !record(value.fields) || !Array.isArray(value.fields.lines)
      || typeof value.version !== 'string' || !/^[0-9a-f]{32}$/.test(value.version) || !Array.isArray(value.suppliers)
      || !Array.isArray(value.accounts) || !record(value.quantityReview)) throw unavailable();
    return value as unknown as FixtureRegisterEditor;
  },
  assign: async (input: Extract<FixtureMutation, { action: 'assign' }>) => fixtureAssignment(await request(new URLSearchParams(), input, undefined, 'fixtures')),
  edit: async (input: FixtureRegisterMutation | FixtureCancellationMutation) => {
    const value = await request(new URLSearchParams(), input, undefined, 'fixtures');
    if (!record(value) || value.id !== input.id) throw unavailable();
    if ('expectedRevision' in input) {
      const assignment = fixtureAssignment(value.assignment);
      if (assignment.id !== input.id) throw unavailable();
      return assignment;
    }
  },
};
