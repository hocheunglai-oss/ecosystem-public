import { PARSER_VERSION, type ParserFields, type ParserSnapshot } from '../../shared/parserService';
import type { CommercialEnquiry } from '../../shared/commercialEnquiries';
import { formatEnquiry, isDeliveryDateWarning, normalizeEnquiryLabels, reviewEnquiryEta, type ParsedEnquiry, type ParserCompany, type ParserPort } from './parser';
import { parseEnquiryWorksheetGuess } from '../vendor/fcuno/lib/enquiryWorksheetParser';
import { normalizeSpcPort } from '../vendor/fcuno/lib/spcEnquiryText';

export function parserFields({ vessel, imo, eta, hsfo, vlsfo, lsmgo, remarks }: ParsedEnquiry, buyerText: string, portText: string): ParserFields {
  return { vessel, imo, buyerText, portText, eta, hsfo, vlsfo, lsmgo, remarks };
}

/** Copy evidence at parse time, before any manual edits or AI application. */
export function captureParserSnapshot(raw: string, parsed: ParsedEnquiry, companies: ParserCompany[], ports: ParserPort[]): ParserSnapshot {
  const buyerText = companies.find(item => item.id === parsed.buyerId)?.name || parsed.buyerText;
  const portText = ports.find(item => item.id === parsed.portId)?.name || parseEnquiryWorksheetGuess(normalizeEnquiryLabels(raw), { detectBuyer: true, portNames: ports.map(item => item.name) }).port;
  return { fields: parserFields(parsed, buyerText, portText), standardText: formatEnquiry({ ...parsed, buyerName: buyerText, portName: portText }), warnings: [...parsed.warnings], rmk: parsed.rmk, viscosity: [...parsed.vlsfoMaxRemarks] };
}

/** Restore a parser-owned ETA in an open draft without saving or changing the original receipt. */
export function reviewSavedEnquiryEta(enquiry: Pick<CommercialEnquiry, 'reviewed' | 'source' | 'workingText' | 'port' | 'status' | 'outcome'>, parsedEta: string) {
  const { reviewed, source, workingText, port } = enquiry;
  const stored = reviewEnquiryEta(reviewed.eta);
  const openDraft = enquiry.status === 'draft' && !enquiry.outcome;
  const recovered = openDraft && !stored.eta && Boolean(parsedEta) &&
    source.parserVersion !== PARSER_VERSION && source.parsed?.fields.eta === reviewed.eta &&
    (workingText ?? source.rawText) === source.rawText;
  const eta = recovered ? parsedEta : reviewed.eta;
  const warnings = recovered ? reviewed.warnings.filter(warning => !isDeliveryDateWarning(warning)) : reviewed.warnings;
  let preview = enquiry.status === 'draft' && workingText !== undefined ? reviewed.formattedText : null;
  if (openDraft && preview && port && eta) {
    const segments = preview.split(' / ');
    const prefix = normalizeSpcPort(port.portName) + ' ';
    const segment = segments[1];
    const previous = segment?.startsWith(prefix) ? segment.slice(prefix.length) : '';
    if (previous && (recovered
      ? segment === source.parsed?.standardText.split(' / ')[1]
      : stored.eta && reviewEnquiryEta(previous).eta === stored.eta)) {
      segments[1] = prefix + reviewEnquiryEta(eta).display;
      preview = segments.join(' / ');
    }
  }
  return { eta, warnings, preview };
}
