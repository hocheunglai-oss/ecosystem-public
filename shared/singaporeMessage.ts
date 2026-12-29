import { formatEnquiry, reviewEnquiryEta, specialEnquiryRemarks } from '../src/lib/parser.ts';
import { hasEnquiryImo, type CommercialProduct } from './commercialEnquiries.ts';
import { parseProductQuantity } from './productQuantity.ts';

export interface SingaporeEnquiryMessage {
  vessel: string;
  imo: string;
  eta: string;
  products: CommercialProduct[];
  rmk: boolean;
  viscosity: string[];
  specialTerms?: string[];
}

export function formatSingaporeMessage(enquiry: SingaporeEnquiryMessage): string {
  if (!enquiry.vessel.trim() || !hasEnquiryImo(enquiry.imo) || !reviewEnquiryEta(enquiry.eta).eta ||
    !enquiry.products.length || enquiry.products.some(product => !parseProductQuantity(product.quantityText))) return '';
  if (enquiry.viscosity.length > 1 || enquiry.viscosity.length && !enquiry.products.some(product => product.grade === 'VLSFO')) return '';
  return formatReviewedMessage(enquiry);
}

// Bulk Review already checks every field for inline errors. Reuse that result for the preview.
export function formatReviewedMessage(enquiry: SingaporeEnquiryMessage) {
  const message = formatEnquiry({ vessel: enquiry.vessel.replace(/\s+/g, ' '), imo: enquiry.imo, eta: enquiry.eta.replace(/\s+/g, ' '),
    portName: 'Singapore', buyerName: '', products: enquiry.products, rmk: enquiry.rmk, vlsfoMaxRemarks: enquiry.viscosity,
    remarks: specialEnquiryRemarks.filter(term => enquiry.specialTerms?.includes(term)).join(' / ') });
  return message.includes('[CONFIRM ') ? '' : message;
}

export function combinedSingaporeMessage(items: readonly SingaporeEnquiryMessage[]): string {
  if (!Array.isArray(items) || items.length < 2 || items.length > 60) return '';
  return combineMessageParts(items.map(formatSingaporeMessage));
}

export function combineMessageParts(parts: string[]) {
  const message = parts.join('\n\n');
  return parts.every(Boolean) && message.length <= 60000 ? message : '';
}
