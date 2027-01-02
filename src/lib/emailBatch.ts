import { hasEnquiryImo, type CommercialEnquiryMutation, type EmailBatchRow } from '../../shared/commercialEnquiries';
import { PARSER_VERSION, emptyParserFields, publicImoSource, lookupName, mrvUrl } from '../../shared/parserService';
import { isValidImo } from '../vendor/fcuno/lib/enquiryWorksheetParser';
import { fixtureGrades as grades } from '../../shared/fixtureWorkflow';
import { parseProductQuantity } from '../../shared/productQuantity';
import { batchWarnings } from '../../shared/singaporeMessage';
import { supplierPortById, supplierPortForLocation } from '../../shared/supplierPorts';
import { captureParserSnapshot, reviewSavedEnquiryEta } from './parserCapture';
import { compareEnquiryPreview, formatEnquiry, parseEnquiry, reviewEnquiryEta, type ParserPort } from './parser';
import { parserApi } from './parserApi';
import { reportingDate } from './reportingDate';
import { parseSplitOrder } from './parseSplitOrder';

export type BatchDraft = Omit<CommercialEnquiryMutation, 'action' | 'dataMode'> & {
  referenceDay: string;
  previewConflict?: boolean;
  suggestion?: { value: string; url: string; edition?: string };
  lookupError?: string;
  pasted?: { vessel: string; imo: string };
};
// Owned by the live enquiry workspace, never shared across accounts or sessions.
export type BatchSession = {
  results: Map<string, Map<string, Pick<BatchDraft, 'suggestion' | 'lookupError'>>>;
  edits: Map<string, { id: string; revision: number; vessel: string; imo: string }>;
  starts: number[];
};

export const vesselKey = (name: string) => name.trim().replace(/\s+/g, ' ').toUpperCase();

export function batchDraft(row: EmailBatchRow, ports: (ParserPort & { country: string })[]): BatchDraft {
  const saved = row.record;
  const workingText = saved?.workingText ?? row.rawText;
  const day = reportingDate.format(new Date(saved?.createdAt ?? row.receivedAt));
  const parsed = (row.multiple ? parseSplitOrder : parseEnquiry)(workingText, [], ports, day);
  const port = ports.find(p => p.id === (saved ? saved.reviewed.portId : parsed.portId));
  const reviewed = saved ? { ...saved.reviewed } : {
    vessel: parsed.vessel, imo: parsed.imo, eta: parsed.eta, products: parsed.products, portId: (port && supplierPortForLocation(port)?.id) || null,
    buyerId: null, buyerText: parsed.buyerText || null, remarks: parsed.remarks, rmk: parsed.rmk,
    viscosity: parsed.vlsfoMaxRemarks, warnings: parsed.warnings, formattedText: '',
  };
  const restored = saved && reviewSavedEnquiryEta(saved, parsed.eta);
  if (restored) {
    reviewed.eta = restored.eta;
    reviewed.warnings = restored.warnings;
  }
  const standard = preview(reviewed, port?.name);
  reviewed.formattedText = restored?.preview ?? standard;
  const previewConflict = reviewed.formattedText !== standard && !compareEnquiryPreview(reviewed.formattedText,
    { ...reviewed, buyerId: '', portId: reviewed.portId ?? '', vlsfoMaxRemarks: reviewed.viscosity }, [], ports).matches;
  return {
    id: saved?.id ?? crypto.randomUUID(), expectedRevision: saved?.revision ?? 0,
    requestId: crypto.randomUUID(), workingText, reviewed, previewConflict, referenceDay: day,
    source: saved?.source ?? { rawText: row.rawText, inboxId: row.inboxId, parserVersion: PARSER_VERSION,
      parsed: captureParserSnapshot(row.rawText, parsed, [], ports) },
  };
}

export function batchQuantity({ products }: BatchDraft['reviewed'], grade: typeof grades[number], quantityText: string) {
  const next = grades.flatMap(key => {
    const amount = key === grade ? quantityText : products.find(p => p.grade === key)?.quantityText;
    return amount?.trim() ? [{grade: key, quantityText: amount}] : [];
  });
  return { products: next };
}

function preview(r: BatchDraft['reviewed'], portName = '') {
  return formatEnquiry({ ...r, vlsfoMaxRemarks: r.viscosity, buyerName: '', portName });
}

export function batchFields(row: BatchDraft, changes: Partial<BatchDraft['reviewed']>): BatchDraft {
  const reviewed = { ...row.reviewed, ...changes };
  if (changes.imo === undefined && vesselKey(reviewed.vessel) !== vesselKey(row.reviewed.vessel)) reviewed.imo = '';
  if (!row.previewConflict) reviewed.formattedText = preview(reviewed, supplierPortById(reviewed.portId ?? '')?.portName);
  if (!('imo' in changes || 'vessel' in changes)) return { ...row, reviewed };
  return { ...row, reviewed, pasted: undefined, suggestion: undefined, lookupError: undefined };
}

export function batchReview(row: BatchDraft, message: string) {
  const validEta = !!reviewEnquiryEta(row.reviewed.eta).eta;
  const warnings = batchWarnings(row.reviewed, validEta);
  const problem = batchProblem(row, message, validEta) || (warnings.length ? 'Review' : '');
  return { problem, warnings };
}

function batchProblem(row: BatchDraft, message: string, validEta: boolean): string {
  const r = row.reviewed;
  if (row.pasted) return 'Check IMO';
  if (row.previewConflict) return 'Check preview';
  if (supplierPortById(r.portId ?? '')?.countryCode !== 'SG') return 'Check port';
  if (!r.vessel.trim()) return 'Check vessel';
  if (!validEta) return 'Check ETA';
  if (!r.products.length || r.products.some(p => (parseProductQuantity(p.quantityText)?.max ?? Infinity) > 1000000)) return 'Check quantities';
  if (r.warnings.some(warning => {
    const grade = warning.match(/^(?:Confirm the |Conflicting )?(HSFO|VLSFO|LSMGO) quantit/i)?.[1];
    return grade && !r.products.some(p => p.grade === grade);
  })) return 'Check quantities';
  if (r.viscosity.length > 1 || (r.viscosity.length && !r.products.some(p => p.grade === 'VLSFO'))) return 'Check viscosity';
  if (!hasEnquiryImo(r.imo)) return row.suggestion ? 'Double-check IMO' : 'Check IMO';
  if (!message) return 'Check details';
  return '';
}

// One authenticated read for the whole batch. These are references, never reviewed fields.
export async function directoryImos(names: string[], signal: AbortSignal) {
  const hits = new Map<string, NonNullable<BatchDraft['suggestion']>>();
  const keys = names.filter(lookupName);
  if (!keys.length) return hits;
  const refs = await parserApi.vessels(keys, signal);
  for (const { vessel, value, url, edition } of refs) {
    if (!keys.includes(vessel) || !/^[1-9]/.test(value) || !isValidImo(value)) continue;
    if (url === mrvUrl && edition && /^20\d{2} v\d{1,5}$/.test(edition)) hits.set(vessel, { value, url, edition });
    else if (publicImoSource(url)) hits.set(vessel, { value, url });
  }
  return hits;
}

// Look up each distinct name once. Only a cited, exact-name IMO can be offered for confirmation.
export async function suggestImo(vessel: string, signal: AbortSignal) {
  const requestId = crypto.randomUUID(), sourceRevision = crypto.randomUUID();
  const result = await parserApi.fix({ rawText: 'Vessel: ' + vessel, current: { ...emptyParserFields(), vessel },
    sourceRevision, requestId, dataMode: 'live', parserVersion: PARSER_VERSION }, signal);
  if (result.requestId !== requestId || result.sourceRevision !== sourceRevision || result.parserVersion !== PARSER_VERSION) return;
  const matches = result.suggestions.filter(item => item.field === 'imo' && vesselKey(item.vessel ?? '') === vessel
    && /^[1-9]/.test(item.value) && isValidImo(item.value) && publicImoSource(item.sourceUrl));
  if (matches.length === 1) return { value: matches[0].value, url: publicImoSource(matches[0].sourceUrl) };
}
