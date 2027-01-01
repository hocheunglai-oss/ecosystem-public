import { splitOrderText } from '../../shared/enquirySplit';
import { incompleteYear, incompleteYearWarning, parseEnquiry } from './parser';

export function parseSplitOrder(...[raw, companies, ports, day]: Parameters<typeof parseEnquiry>) {
  const order = splitOrderText(raw);
  const parsed = parseEnquiry(order, companies, ports, day);
  if (incompleteYear.test(order)) {
    parsed.eta = '';
    parsed.warnings.push(incompleteYearWarning);
  }
  return parsed;
}
