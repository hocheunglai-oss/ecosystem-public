import { buyerLostReasons } from '../../shared/commercialEnquiries.ts';

export interface LostReason { id: string; label: string; active: boolean }
export interface BuyerDirectory { revision: number; reasons: LostReason[] }

// Offline/test workspaces do not publish settings to the shared LIVE directory.
export const defaultLostReasons: LostReason[] = buyerLostReasons.map((label, index) => ({
  id: 'buyer-' + (index + 1), label, active: true,
}));

export function lostReasonsFor(state: { lostReasons?: LostReason[] }): LostReason[] {
  return state.lostReasons?.some(reason => reason.id.startsWith('spc-supplier-lost-'))
    ? defaultLostReasons : state.lostReasons ?? defaultLostReasons;
}
