import type { AdministrationGateway } from '../admin/handler.ts';
import { ApiError } from '../auth/validation.ts';
import { formatSingaporeMessage, type SingaporeEnquiryMessage } from '../../shared/singaporeMessage.ts';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
interface BoardRow {
  batchId?: string;
  batchPosition?: number;
  id: string;
  key: string;
  revision: number;
  buyerTrader: string;
  createdAt: string;
  updatedAt: string;
  delivery: string | null;
  status: string;
  canReply: boolean;
  replyScope?: string | null;
  event: string;
  eventRevision: number;
  message: SingaporeEnquiryMessage;
  previous: SingaporeEnquiryMessage | null;
}
interface BoardResult {
  token: string;
  index?: [string, string][];
  items?: BoardRow[];
}

export async function readSupplierBoard(url: URL, account: string, gateway: AdministrationGateway) {
  const keys = [...url.searchParams.keys()].sort().join(',');
  const param = (name: string) => url.searchParams.get(name) ?? '';
  const rpc = 'eco_read_supplier_board';
  if (
    keys === 'board,reply,revision' &&
    uuid.test(param('reply')) &&
    /^[1-9]\d{0,8}$/.test(param('revision'))
  ) {
    const { group } = await gateway.authenticatedRpc<{ group: string | null }>(rpc, {
      p_reply: param('reply'),
      p_revision: Number(param('revision')),
    });
    return { version: 2, account, group };
  }
  const args: Record<string, unknown> = {};
  const fullIndex = keys === 'all,board,token' && param('all') === '1';
  if ((keys === 'board,token' || fullIndex) && /^[a-f0-9]{32}$/.test(param('token'))) args.p_token = param('token');
  else if (keys === 'board,ids') {
    const ids = param('ids').split(',');
    if (ids.length > 50 || ids.some((id) => !uuid.test(id)))
      throw new ApiError(400, 'Invalid board entries.');
    args.p_ids = ids;
  } else if (keys !== 'board') throw new ApiError(400, 'Invalid board query.');
  const result = await gateway.authenticatedRpc<BoardResult>(rpc, args);
  return {
    version: 2,
    minimumExtensionVersion: '1.1.0',
    account,
    token: result.token,
    // Older panels reject snapshots above 250. Their initial page and
    // change index must describe the same ongoing-first slice.
    index: fullIndex ? result.index : result.index?.slice(0, 250),
    items: result.items?.map((row) => ({
      ...(row.batchId && uuid.test(row.batchId) ? { batchId: row.batchId, batchPosition: row.batchPosition } : {}),
      id: row.id,
      key: row.key,
      revision: row.revision,
      buyerTrader: row.buyerTrader,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      event: row.event,
      eventRevision: row.eventRevision,
      delivery: row.delivery,
      status: row.status,
      canReply: row.canReply,
      ...(row.canReply && row.replyScope && /^[a-f0-9]{32}$/.test(row.replyScope) && { replyScope: row.replyScope }),
      vessel: row.message.vessel,
      text: formatSingaporeMessage(row.message),
      previousText: row.previous ? formatSingaporeMessage(row.previous) : '',
    })),
  };
}
