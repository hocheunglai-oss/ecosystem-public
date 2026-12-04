import { formatEnquiry, reviewEnquiryEta, specialEnquiryRemarks } from '../../src/lib/parser.ts';
import { hasEnquiryImo, type CommercialProduct } from '../../shared/commercialEnquiries.ts';
import { parseProductQuantity } from '../../shared/productQuantity.ts';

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
  const message = formatEnquiry({ vessel: enquiry.vessel.replace(/\s+/g, ' '), imo: enquiry.imo, eta: enquiry.eta.replace(/\s+/g, ' '),
    portName: 'Singapore', buyerName: '', products: enquiry.products, rmk: enquiry.rmk, vlsfoMaxRemarks: enquiry.viscosity,
    remarks: specialEnquiryRemarks.filter(term => enquiry.specialTerms?.includes(term)).join(' / ') });
  return message.includes('[CONFIRM ') ? '' : message;
}
