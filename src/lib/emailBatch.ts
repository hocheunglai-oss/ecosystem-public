import { hasEnquiryImo, type CommercialEnquiryMutation, type EmailBatchRow } from '../../shared/commercialEnquiries';
import { PARSER_VERSION, emptyParserFields, publicImoSource, lookupName, mrvUrl } from '../../shared/parserService';
import { isValidImo } from '../vendor/fcuno/lib/enquiryWorksheetParser';
import { parseProductQuantity } from '../../shared/productQuantity';
import { supplierPortById, supplierPortForLocation } from '../../shared/supplierPorts';
import { formatSingaporeMessage } from '../../shared/singaporeMessage';
import { captureParserSnapshot, reviewSavedEnquiryEta } from './parserCapture';
import { compareEnquiryPreview, formatEnquiry, parseEnquiry, reviewEnquiryEta, type ParserPort } from './parser';
import { parserApi } from './parserApi';
import { reportingDate } from './reportingDate';

export type BatchDraft = CommercialEnquiryMutation & {
  previewConflict?: boolean;
  suggestion?: { value: string; url: string; edition?: string };
  lookupError?: string;
  pasted?: { vessel: string; imo: string };
};
// Owned by the live enquiry workspace. Never persist vessel lookups across accounts.
export type BatchLookups = {
  results: Map<string, Map<string, Pick<BatchDraft, 'suggestion' | 'lookupError'>>>;
  starts: number[];
};

export const vesselKey = (name: string) => name.trim().replace(/\s+/g, ' ').toUpperCase();

export function batchDraft(row: EmailBatchRow, ports: (ParserPort & { country: string })[]): BatchDraft {
  const saved = row.record;
  const workingText = saved?.workingText ?? row.rawText;
  const day = reportingDate.format(new Date(saved?.createdAt ?? row.receivedAt));
  const parsed = parseEnquiry(workingText, [], ports, day);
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
  const standard = formatEnquiry({ ...reviewed, vlsfoMaxRemarks: reviewed.viscosity, buyerName: '', portName: port?.name ?? '' });
  reviewed.formattedText = restored?.preview ?? standard;
  const previewConflict = reviewed.formattedText !== standard && !compareEnquiryPreview(reviewed.formattedText,
    { ...reviewed, buyerId: '', portId: reviewed.portId ?? '', vlsfoMaxRemarks: reviewed.viscosity }, [], ports).matches;
  return {
    action: 'save', dataMode: 'live', id: saved?.id ?? crypto.randomUUID(), expectedRevision: saved?.revision ?? 0,
    requestId: crypto.randomUUID(), workingText, reviewed, previewConflict,
    source: saved?.source ?? { rawText: row.rawText, inboxId: row.inboxId, parserVersion: PARSER_VERSION,
      parsed: captureParserSnapshot(row.rawText, parsed, [], ports) },
  };
}

// Accept a deliberately pasted vessel/IMO pair, never infer a number from free-form text.
export function vesselAndImo(text: string) {
  const match = text.trim().match(/^([\p{L}\d][\p{L}\d .'-]*?)\s+(?:\((?:IMO\s*)?(\d{7})\)|IMO\s*:?\s*(\d{7}))$/iu);
  if (!match || !/\p{L}/u.test(match[1]) || /\d{7}|\bIMO\b|-$/.test(match[1].toUpperCase())) return;
  return { vessel: vesselKey(match[1]), imo: match[2] ?? match[3] };
}

export function batchFields(row: BatchDraft, changes: Partial<BatchDraft['reviewed']>): BatchDraft {
  const reviewed = { ...row.reviewed, ...changes };
  if (changes.imo === undefined && vesselKey(reviewed.vessel) !== vesselKey(row.reviewed.vessel)) reviewed.imo = '';
  if (!row.previewConflict) reviewed.formattedText = formatEnquiry({ ...reviewed, vlsfoMaxRemarks: reviewed.viscosity,
    buyerName: '', portName: supplierPortById(reviewed.portId ?? '')?.portName ?? '' });
  return { ...row, reviewed, pasted: undefined, suggestion: undefined, lookupError: undefined };
}

export function batchProblem(row: BatchDraft): string {
  const r = row.reviewed;
  if (row.pasted) return 'Check IMO';
  if (row.previewConflict) return 'Check preview';
  if (supplierPortById(r.portId ?? '')?.countryCode !== 'SG') return 'Check port';
  if (!r.vessel.trim()) return 'Check vessel';
  if (!reviewEnquiryEta(r.eta).eta) return 'Check ETA';
  if (!r.products.length || r.products.some(p => (parseProductQuantity(p.quantityText)?.max ?? Infinity) > 1000000)) return 'Check quantities';
  if (r.warnings.some(warning => {
    const grade = warning.match(/^(?:Confirm the |Conflicting )?(HSFO|VLSFO|LSMGO) quantit/i)?.[1];
    return grade && !r.products.some(p => p.grade === grade);
  })) return 'Check quantities';
  if (r.viscosity.length > 1 || (r.viscosity.length && !r.products.some(p => p.grade === 'VLSFO'))) return 'Check viscosity';
  if (!hasEnquiryImo(r.imo)) return row.suggestion ? 'Double-check IMO' : 'Check IMO';
  if (!formatSingaporeMessage(r)) return 'Check details';
  return '';
}

export function outbound(row: BatchDraft) {
  const terms = row.reviewed.remarks.toUpperCase().split(/[/\n]/).map(term => term.trim());
  return { ...row.reviewed, specialTerms: terms };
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
