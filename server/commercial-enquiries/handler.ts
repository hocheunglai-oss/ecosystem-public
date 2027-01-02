import type { BuyerLostReason, VesselHistoryRow } from '../../shared/commercialEnquiries.ts';
import type { AdministrationGateway } from '../admin/handler.ts';
import type { AuthConfig } from '../auth/config.ts';
import { ApiError } from '../auth/validation.ts';
import { batchQuery, commercialWrite, commercialQuery, emailBatchWrite, sentBatchWrite, splitWrite, vesselQuery } from './validation.ts';
import { emailBatchBytes, isLostRecordSummary } from '../../shared/commercialEnquiries.ts';
import { fixtureQuery, fixtureWrite } from './fixtures.ts';
import { formatSingaporeMessage, type SingaporeEnquiryMessage } from '../../shared/singaporeMessage.ts';

import { readSupplierBoard } from './speedBoard.ts';

interface EnquiryVesselHistory {
  peers: { trader: string; exact: boolean }[];
  stems: { date: string; suppliers: string[]; nameOnly: boolean }[];
  losses: { date: string; reason: BuyerLostReason }[];
}

function vesselHistoryRows({ peers, stems, losses }: EnquiryVesselHistory): VesselHistoryRow[] {
  const rows: VesselHistoryRow[] = [];
  for (const exact of [true, false]) {
    const names = peers.filter(peer => peer.exact === exact).map(peer => peer.trader);
    if (names.length) rows.push({ label: exact ? 'DUP-EXACT' : 'DUP-PARTIAL', value: names.join(' · ') });
  }
  for (const { date, suppliers, nameOnly } of stems) rows.push({ label: 'Stemmed', date, value: suppliers.join(' · '), nameOnly });
  for (const { date, reason } of losses) rows.push({ label: 'Lost', date, value: reason });
  return rows;
}

interface SpeedBoardRow extends SingaporeEnquiryMessage {
  id: string;
  revision: number;
  buyerTrader: string;
  updatedAt: string;
  event: 'created' | 'amend' | 'reoffer';
  delivery: string | null;
  status: 'open' | 'postponed' | 'cancelled' | 'lost' | 'stem';
}

export async function handleCommercialEnquiries(request: Request, config: AuthConfig, gateway: AdministrationGateway): Promise<Response> {
  const respond = (data: unknown, status = 200) => {
    const headers = new Headers({'Content-Type':'application/json','Cache-Control':'private, no-store, max-age=0',Pragma:'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
    for (const cookie of gateway.cookies) headers.append('Set-Cookie',cookie);
    return new Response(JSON.stringify(data),{status,headers});
  };
  try {
    if (!['GET','POST'].includes(request.method)) throw new ApiError(405,'Method not allowed.');
    const url = new URL(request.url);
    const fixtures = url.pathname === '/api/enquiries/fixtures';
    if (!fixtures && url.pathname !== '/api/enquiries/records') throw new ApiError(404,'Not found.');
    if (request.headers.get('x-eco-data-mode') !== 'live') throw new ApiError(403,'Switch to LIVE to use shared enquiries.');
    const sentBatch = url.searchParams.has('sentBatch');
    const batchId = !fixtures && (sentBatch || url.searchParams.has('batch')) ? batchQuery(url) : null;
    let input;
    if (request.method === 'POST') {
      if (url.search && !batchId) throw new ApiError(400,'Invalid enquiry query.');
      const origin = request.headers.get('origin');
      if ((origin !== config.origin && origin !== config.deploymentOrigin) || request.headers.get('x-eco-request') !== '1' || request.headers.get('sec-fetch-site') === 'cross-site') throw new ApiError(403,'Access denied.');
      if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') throw new ApiError(415,'JSON required.');
      const raw = await request.text();
      if (Buffer.byteLength(raw,'utf8') > (batchId ? emailBatchBytes : 131072)) throw new ApiError(413,'Request too large.');
      try { input = JSON.parse(raw); } catch { throw new ApiError(400,'Invalid enquiry request.'); }
      // Keep the vessel name and offered quantities out of request URLs.
      input = fixtures ? fixtureWrite(input) : batchId ? (sentBatch ? sentBatchWrite : emailBatchWrite)(input, batchId) :
        input?.action === 'split' ? splitWrite(input) : input?.action === 'vessel-history' ? vesselQuery(input) : commercialWrite(input);
    }
    const board = request.method === 'GET' && !fixtures && (url.search === '?board=1' || url.searchParams.get('board') === '2');
    const query = request.method === 'GET' && !board && !batchId ? fixtures ? fixtureQuery(url) : commercialQuery(url) : null;
    const actor = await gateway.currentUser();
    if (!actor?.isActive || !actor.activated) throw new ApiError(401,'Sign in required.');
    if (input?.action === 'split') {
      return respond(await gateway.authenticatedRpc('eco_split_enquiry', { p_input: input }));
    }
    if (input?.action === 'alert-dispatch') {
      return respond(await gateway.authenticatedRpc('eco_report_dispatch', { p_id: input.id, p_revision: input.expectedRevision }));
    }
    if (input?.action === 'vessel-history') {
      const { dataMode, imo, vessel, products } = input;
      const result = await gateway.authenticatedRpc<EnquiryVesselHistory>('eco_enquiry_vessel_history', { p_query: { dataMode, imo, vessel, products } });
      return respond(vesselHistoryRows(result));
    }
    if (batchId && sentBatch) {
      if (input) return respond(await gateway.authenticatedRpc('eco_sent_email_batch', { p_input: input }));
      const batch = await gateway.authenticatedRpc<{ownerId:string;batchId:string;items:{ownerId:string;batchId:string}[]}>(
        'eco_sent_email_batch', { p_input: { dataMode: 'live', action: 'read-batch', batchId } });
      if (batch.ownerId !== actor.id || batch.batchId !== batchId || batch.items.some(row => row.ownerId !== actor.id || row.batchId !== batchId))
        throw new ApiError(404, 'Batch unavailable.');
      return respond(batch);
    }
    if (batchId) {
      if (input) return respond(await gateway.authenticatedRpc(
        input.action === 'cancel-drafts' ? 'eco_cancel_draft_batch' : 'eco_write_email_batch', { p_input: input }));
      const batch = await gateway.authenticatedRpc<{ownerId:string;batchId:string;items:{record:{ownerId:string}|null}[]}>(
        'eco_get_email_batch', { p_batch: batchId });
      if (batch.ownerId !== actor.id || batch.batchId !== batchId || batch.items.some(row => row.record && row.record.ownerId !== actor.id))
        throw new ApiError(404, 'Batch unavailable.');
      return respond(batch);
    }
    if (board) {
      if (!actor.isAdmin && !actor.isSpcTrader) throw new ApiError(403,'Access denied.');
      if (url.searchParams.get('board') === '2') return respond(await readSupplierBoard(url, actor.id, gateway));
      const data = await gateway.authenticatedRpc<{ items: SpeedBoardRow[] }>('eco_get_spc_speed_board');
      return respond({ version: 1, account: actor.id, items: data.items.map(item => ({
        id: item.id, revision: item.revision, buyerTrader: item.buyerTrader, updatedAt: item.updatedAt,
        event: item.event, delivery: item.delivery, status: item.status, text: formatSingaporeMessage(item),
      })) });
    }
    if (query && 'scope' in query && query.scope === 'singapore' && !actor.isAdmin && !actor.isSpcTrader) throw new ApiError(403,'Access denied.');
    if (fixtures) {
      if (input?.action === 'restore' && !actor.isAdmin) throw new ApiError(403,'Access denied.');
      if (query && 'edit' in query) return respond(await gateway.authenticatedRpc('eco_get_fixture_editor', { p_id: query.edit }));
      if (input && (input.action === 'reinstate' || (input.action === 'cancel' && !('reason' in input)))) {
        return respond(await gateway.authenticatedRpc('eco_change_fixture_cancellation', { p_input: input }));
      }
      if (input && 'version' in input) return respond(await gateway.authenticatedRpc('eco_mutate_fixture_register', { p_input: input }));
      return respond(await gateway.authenticatedRpc(query ? 'eco_get_fixtures' : 'eco_mutate_fixture', query ? {p_query:query} : {p_input:input}));
    }
    if (!query) return respond(await gateway.authenticatedRpc('eco_mutate_commercial_enquiry', {p_input:input}));
    type Owned = { id: string; ownerId: string };
    if ('scope' in query) {
      const page = await gateway.authenticatedRpc<{items: Owned[]; nextCursor: string | null}>('eco_get_commercial_enquiries', {p_query:query});
      if (page.items.some(row => query.scope === 'lost-records' ? !isLostRecordSummary(row)
        : row.ownerId !== actor.id || (query.ids && !query.ids.includes(row.id))))
        throw new ApiError(503, 'Enquiry service unavailable.');
      return respond(page);
    }
    const detail = await gateway.authenticatedRpc<{item: Owned | null}>('eco_get_commercial_enquiries', {p_query:query});
    if (detail.item !== null && detail.item.ownerId !== actor.id) throw new ApiError(404, 'Record not found.');
    return respond(detail);
  } catch (error) {
    return respond({message:error instanceof ApiError ? error.message : 'Enquiry service unavailable.'},error instanceof ApiError ? error.status : 503);
  }
}
