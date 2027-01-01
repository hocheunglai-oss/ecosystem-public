import { splitOrderText } from '../../shared/enquirySplit';
import { parseEnquiry } from './parser';

export function parseSplitOrder(...[raw, companies, ports, day]: Parameters<typeof parseEnquiry>) {
  const order = splitOrderText(raw);
  const parsed = parseEnquiry(order, companies, ports, day);
  if (/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(?:19|20)\d\b(?!\s*(?:m(?:t|etric)|tons?))/i.test(order)) {
    parsed.eta = '';
    parsed.warnings.push('WARNING: Incomplete year. Check ETA.');
  }
  return parsed;
}
