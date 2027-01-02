import { isBuyerReason, hasEnquiryImo, type DispatchAlert, type CommercialDeliveryRetry, type CommercialEnquiryDecision, type CommercialEnquiryMutation, type CommercialEnquiryQuery, type EnquiryVesselQuery, type CommercialProduct } from '../../shared/commercialEnquiries.ts';
import { enquiryRemarkParts, missingSpecificationGrade, enquiryViscosities, reviewEnquiryEta } from '../../src/lib/parser.ts';
import { parseProductQuantity } from '../../shared/productQuantity.ts';
import { supplierPortById } from '../../shared/supplierPorts.ts';
import { snapshot } from '../parser/validation.ts';
import { ApiError } from '../auth/validation.ts';
import type { DraftBatchCancellation, EmailBatchWrite, SentBatchWrite } from '../../shared/commercialEnquiries.ts';
import { batchWarnings, combinedSingaporeMessage } from '../../shared/singaporeMessage.ts';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function fail(): never { throw new ApiError(400, 'Invalid enquiry request.'); }
function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || Object.keys(value).some(key => !keys.includes(key))) return fail();
  return value as Record<string, unknown>;
}
function text(value: unknown, max: number, min = 0): string {
  return typeof value === 'string' && value.trim().length >= min && Buffer.byteLength(value, 'utf8') <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) ? value : fail();
}
function uuid(value: unknown): string { return typeof value === 'string' && UUID.test(value) ? value : fail(); }
export function batchQuery(url: URL) {
  if (url.searchParams.size !== 1) return fail();
  return uuid(url.searchParams.get('batch') ?? url.searchParams.get('sentBatch'));
}
export function splitWrite(input: unknown) {
  const v = object(input, ['action','dataMode','id','requestId','expectedRevision','splitRequestId','parts']);
  const expectedRevision = v.expectedRevision;
  if (v.dataMode !== 'live' || v.action !== 'split' || typeof expectedRevision !== 'number' ||
      !Number.isSafeInteger(expectedRevision) || expectedRevision < 1 || !Array.isArray(v.parts) ||
      v.parts.length > 60 || (v.parts.length < 2 && !(v.parts.length === 0 && v.splitRequestId))) return fail();
  const parts = v.parts.map(part => text(part,20000,1));
  if (Buffer.byteLength(parts.join(''),'utf8') > 20000) return fail();
  return { action:'split' as const, dataMode:'live' as const, id:uuid(v.id), requestId:uuid(v.requestId), expectedRevision,
    splitRequestId:v.splitRequestId === null ? null : uuid(v.splitRequestId), parts };
}
export function sentBatchWrite(value: unknown, batchId: string): SentBatchWrite {
  const v = object(value, ['dataMode', 'requestId', 'batchId', 'action', 'items']);
  if (v.batchId !== batchId || v.dataMode !== 'live' || (v.action !== 'retry-batch' && v.action !== 'cancel-batch')
    || !Array.isArray(v.items) || !v.items.length || v.items.length > 60) return fail();
  const items = v.items.map(value => {
    const unconfirmed = v.action === 'retry-batch' && value?.unconfirmed === true;
    const row = object(value, unconfirmed ? ['id', 'expectedRevision', 'unconfirmed'] : ['id', 'expectedRevision']);
    const revision = row.expectedRevision;
    if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1 || revision > 2147483646) return fail();
    return { id: uuid(row.id), expectedRevision: revision, ...(unconfirmed && { unconfirmed: true as const }) };
  });
  if (new Set(items.map(row => row.id)).size !== items.length) return fail();
  return { dataMode: 'live', requestId: uuid(v.requestId), action: v.action, batchId, items };
}
export function emailBatchWrite(value: unknown, batchId: string): EmailBatchWrite | DraftBatchCancellation {
  const v = object(value, ['dataMode', 'requestId', 'batchId', 'action', 'items']);
  if (v.batchId !== batchId || v.dataMode !== 'live' || !Array.isArray(v.items) || !v.items.length || v.items.length > 60) return fail();
  if (v.action === 'cancel-drafts') {
    const items = v.items.map(value => {
      const row = object(value, ['id', 'inboxId', 'expectedRevision']);
      const revision = row.expectedRevision;
      if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0 || revision > 2147483646) return fail();
      return { id: uuid(row.id), inboxId: uuid(row.inboxId), expectedRevision: revision };
    });
    if (new Set(items.map(row => row.id)).size !== items.length ||
      new Set(items.map(row => row.inboxId)).size !== items.length) return fail();
    return { dataMode: 'live', requestId: uuid(v.requestId), action: v.action, batchId, items };
  }
  if ((v.action !== 'confirm-batch' && v.action !== 'save-batch') || v.items.length < 2) return fail();
  const items = v.items.map(commercialMutation);
  const sending = v.action === 'confirm-batch';
  if (items.some(item => !item.source.inboxId || item.action !== (sending ? 'confirm' : 'save')) ||
    new Set(items.map(row => row.source.inboxId)).size !== items.length ||
    new Set(items.map(row => row.id)).size !== items.length) return fail();
  if (sending) {
    if (items.some(item => item.spcDestination !== items[0].spcDestination)) return fail();
    // commercialMutation has already validated each confirmed ETA.
    if (items.some(({reviewed}) => !reviewed.portId || supplierPortById(reviewed.portId)?.countryCode !== 'SG' || batchWarnings(reviewed, true).length) ||
      !combinedSingaporeMessage(items.map(item => item.reviewed)))
      throw new ApiError(400, 'Check all Singapore enquiries before sending.');
  }
  return { dataMode: 'live', requestId: uuid(v.requestId), batchId, action: v.action, items };
}
function warnings(value: unknown): string[] { if (!Array.isArray(value) || value.length > 100) return fail(); return value.map(item => text(item, 2000)); }
function commercialProducts(value: unknown): CommercialProduct[] {
  if (!Array.isArray(value) || value.length > 3) return fail();
  const products = value.map(item => {
    const p = object(item, ['grade','quantityText']);
    if (!['HSFO','VLSFO','LSMGO'].includes(String(p.grade))) return fail();
    return {grade:p.grade as CommercialProduct['grade'],quantityText:text(p.quantityText,100)};
  });
  if (new Set(products.map(p => p.grade)).size !== products.length) return fail();
  return products;
}

export function vesselQuery(value: unknown): EnquiryVesselQuery {
  const v = object(value, ['dataMode','action','imo','vessel','products']);
  if (v.action !== 'vessel-history' || v.dataMode !== 'live') return fail();
  const imo = text(v.imo, 7);
  if (!hasEnquiryImo(imo)) return fail();
  const products = commercialProducts(v.products);
  if (products.some(product => !parseProductQuantity(product.quantityText))) return fail();
  return { dataMode: 'live', action: 'vessel-history', imo, vessel: text(v.vessel, 500), products };
}

export function commercialMutation(value: unknown): CommercialEnquiryMutation {
  const hasDestination = Boolean(value && typeof value === 'object' && 'spcDestination' in value);
  const workingText = Boolean(value && typeof value === 'object' && 'workingText' in value);
  const v = object(value, ['dataMode','requestId','id','expectedRevision','action','source','reviewed', ...(hasDestination ? ['spcDestination'] : []), ...(workingText ? ['workingText'] : [])]);
  if (v.dataMode !== 'live') throw new ApiError(403, 'Switch to LIVE to save shared enquiries.');
  if (!Number.isSafeInteger(v.expectedRevision) || Number(v.expectedRevision) < 0 || Number(v.expectedRevision) > 2147483646 || typeof v.action !== 'string' || !['save','confirm','amend','reoffer'].includes(v.action)) return fail();
  const source = object(v.source, ['rawText','parsed','parserVersion','inboxId']);
  const r = object(v.reviewed, ['vessel','imo','eta','portId','buyerText','buyerId','products','remarks','rmk','viscosity','formattedText','warnings']);
  if (r.portId !== null && !supplierPortById(text(r.portId, 100, 1))) return fail();
  const destination = v.spcDestination;
  if (hasDestination && (v.action !== 'confirm' || (destination !== 'private' && destination !== 'msc')
    || typeof r.portId !== 'string' || supplierPortById(r.portId)?.countryCode !== 'SG')) return fail();
  if (r.buyerId !== null || typeof r.rmk !== 'boolean' || !Array.isArray(r.viscosity) || r.viscosity.length > enquiryViscosities.length || new Set(r.viscosity).size !== r.viscosity.length || r.viscosity.some(item => !enquiryViscosities.includes(item))) return fail();
  const products = commercialProducts(r.products);
  const reviewed = {vessel:text(r.vessel,500),imo:text(r.imo,50),eta:text(r.eta,500),portId:r.portId as string|null,buyerId:null,
    buyerText:r.buyerText === null ? null : text(r.buyerText,500),products,remarks:text(r.remarks,3000),rmk:r.rmk,
    viscosity:r.viscosity as string[],formattedText:text(r.formattedText,20000),warnings:warnings(r.warnings)};
  if (v.action !== 'save') {
    if (!hasEnquiryImo(reviewed.imo)) throw new ApiError(400, 'Enter a seven-digit IMO before sending.');
    const missingGrade = missingSpecificationGrade(enquiryRemarkParts(reviewed.remarks.toUpperCase()), products);
    if (missingGrade) throw new ApiError(400, `Confirm the ${missingGrade} quantity in MT.`);
    if (reviewed.viscosity.length > 1) throw new ApiError(400, 'Select one VLSFO viscosity.');
    if (reviewed.viscosity.length && !products.some(product => product.grade === 'VLSFO')) throw new ApiError(400, 'Confirm the VLSFO quantity in MT.');
    if (!reviewEnquiryEta(reviewed.eta).eta) throw new ApiError(400, 'Check the delivery dates.');
    if (!reviewed.portId || !reviewed.vessel.trim() || !reviewed.eta.trim() || !reviewed.formattedText.trim() || !products.length) return fail();
    reviewed.imo = reviewed.imo.trim();
    for (const p of products) {
      const quantity = parseProductQuantity(p.quantityText);
      if (!quantity || quantity.max > 1_000_000) return fail();
    }
  }
  return {dataMode:'live',requestId:uuid(v.requestId),id:uuid(v.id),expectedRevision:Number(v.expectedRevision),action:v.action as CommercialEnquiryMutation['action'],
    ...(destination === 'private' || destination === 'msc' ? { spcDestination: destination } : {}),
    ...(workingText ? { workingText: text(v.workingText, 20000) } : {}),
    source:{rawText:text(source.rawText,20000),parsed:source.parsed === null ? null : snapshot(source.parsed),
      parserVersion:source.parserVersion === null ? null : text(source.parserVersion,128,1),inboxId:source.inboxId === null ? null : uuid(source.inboxId)},reviewed};
}
export function commercialWrite(value: unknown): DispatchAlert | CommercialEnquiryMutation | CommercialEnquiryDecision | CommercialDeliveryRetry {
  if (!value || typeof value !== 'object' || !('action' in value)
    || !['lost', 'postpone', 'cancel', 'retry-delivery', 'resend-unconfirmed', 'confirm-not-sent', 'alert-dispatch'].includes(String(value.action))) return commercialMutation(value);

  const action = value.action as 'alert-dispatch' | CommercialEnquiryDecision['action'] | CommercialDeliveryRetry['action'];
  const v = object(value, ['dataMode','requestId','id','expectedRevision','action', ...(action === 'lost' ? ['lostReason'] : [])]);
  if (v.dataMode !== 'live') throw new ApiError(403, 'Switch to LIVE to update shared enquiries.');
  if (!Number.isSafeInteger(v.expectedRevision) || Number(v.expectedRevision) < 1 || Number(v.expectedRevision) > 2147483646) return fail();
  const operation = { dataMode: 'live' as const, requestId: uuid(v.requestId), id: uuid(v.id), expectedRevision: Number(v.expectedRevision) };
  if (action !== 'lost') return { ...operation, action };
  const lostReason = v.lostReason;
  if (!isBuyerReason(lostReason)) return fail();
  return { ...operation, action, lostReason };
}

export function commercialQuery(url: URL): CommercialEnquiryQuery {
  const q = Object.fromEntries(url.searchParams);
  if (url.searchParams.size !== Object.keys(q).length || Object.keys(q).some(key => !['id','inboxId','scope','limit','cursor','search','ids'].includes(key))) return fail();
  if (q.id !== undefined) { if (Object.keys(q).length !== 1) return fail(); return {dataMode:'live',id:uuid(q.id)}; }
  if (q.inboxId !== undefined) { if (Object.keys(q).length !== 1) return fail(); return {dataMode:'live',inboxId:uuid(q.inboxId)}; }
  const scope = q.scope ?? 'mine', limit = q.limit === undefined ? 25 : Number(q.limit);
  if (!['mine','singapore','workbench','lost','lost-records'].includes(scope) || !Number.isInteger(limit) || limit < 1 || limit > 50 || (q.limit !== undefined && !/^[1-9][0-9]?$/.test(q.limit))) return fail();
  const search = q.search === undefined ? undefined : text(q.search, 640).trim();
  if (search !== undefined && (scope !== 'lost-records' || q.search.length > 160)) return fail();
  const ids = q.ids?.split(',').map(id => uuid(id).toLowerCase());
  if (ids && (scope !== 'workbench' || q.cursor !== undefined || ids.length > limit || new Set(ids).size !== ids.length)) return fail();
  if (q.cursor !== undefined) {
    const [stamp,id,extra] = q.cursor.split('|');
    if (q.cursor.length > 100 || extra !== undefined || !/^\d{4}-\d\d-\d\d[T ]/.test(stamp) || !Number.isFinite(Date.parse(stamp)) || !UUID.test(id ?? '')) return fail();
  }
  return {dataMode:'live',scope:scope as Extract<CommercialEnquiryQuery, { scope: string }>['scope'],limit,
    ...(q.cursor ? {cursor:q.cursor} : {}), ...(search ? {search} : {}), ...(ids ? {ids} : {})};
}
