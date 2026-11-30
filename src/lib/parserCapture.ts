import type { ParserFields, ParserSnapshot } from '../../shared/parserService';
import { formatEnquiry, type ParsedEnquiry, type ParserCompany, type ParserPort } from './parser';
import { parseEnquiryWorksheetGuess } from '../vendor/fcuno/lib/enquiryWorksheetParser';

export function parserFields({ vessel, imo, eta, hsfo, vlsfo, lsmgo, remarks }: ParsedEnquiry, buyerText: string, portText: string): ParserFields {
  return { vessel, imo, buyerText, portText, eta, hsfo, vlsfo, lsmgo, remarks };
}

/** Copy evidence at parse time, before any manual edits or AI application. */
export function captureParserSnapshot(raw: string, parsed: ParsedEnquiry, companies: ParserCompany[], ports: ParserPort[]): ParserSnapshot {
  const buyerText = companies.find(item => item.id === parsed.buyerId)?.name || parsed.buyerText;
  const portText = ports.find(item => item.id === parsed.portId)?.name || parseEnquiryWorksheetGuess(raw, { detectBuyer: true, portNames: ports.map(item => item.name) }).port;
  return { fields: parserFields(parsed, buyerText, portText), standardText: formatEnquiry({ ...parsed, buyerName: buyerText, portName: portText }), warnings: [...parsed.warnings], rmk: parsed.rmk, viscosity: [...parsed.vlsfoMaxRemarks] };
}
