import { createHash, randomBytes } from 'node:crypto';
import { amendment } from '../../tools/eco-spc-speed-board/enquiry.js';
import { ecoConnections } from '../../config/ecoConnections.ts';
import { combinedSingaporeMessage, formatSingaporeMessage, type SingaporeEnquiryMessage } from '../../shared/singaporeMessage.ts';
import type { AuthConfig } from '../auth/config.ts';
import type { createAuthGateway } from '../auth/gateway.ts';
import { ApiError } from '../auth/validation.ts';

type AccountGateway = Pick<ReturnType<typeof createAuthGateway>, 'authenticatedRpc' | 'cookies'>;
type DispatchRpc = (args: { p_token_hash: string; p_action: string; p_next_hash?: string; p_enquiry?: string; p_claim?: string }) => Promise<unknown>;
type Delivery = SingaporeEnquiryMessage & {
  items?: SingaporeEnquiryMessage[];
  reissue?: string | null;
  previous?: SingaporeEnquiryMessage | null;
  id: string; claimToken: string; groupName: string; reference: string; event?: 'created' | 'amend' | 'reoffer';
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

type DispatchCheck = Pick<Delivery, 'id' | 'claimToken' | 'groupName'> & { event: 'diagnostic'; ordinal: number };

function outgoingText(job: Delivery | DispatchCheck): string {
  if (job.event === 'diagnostic') {
    if (!uuid.test(job.id) || !/\bTEST\b/i.test(job.groupName) ||
        !Number.isInteger(job.ordinal) || job.ordinal < 1 || job.ordinal > 5) throw new ApiError(422, 'Invalid dispatcher check.');
    return `TEST NO ACTION REQUIRED\nECO DISPATCHER ${job.ordinal} · ${job.id.slice(0, 8).toUpperCase()}`;
  }
  // Limit the device to the reviewed operational fields. The private source,
  // buyer and free-form notes stay private, including when the format is edited.
  // A cancellation match stays internal. Only an explicit reoffer gets a heading.
  if (job.reissue != null && (job.event !== 'created' || !/^ECO-\d{8,20}$/.test(job.reissue)))
    throw new ApiError(422, 'Review the delivery details.');
  if (job.items !== undefined) {
    const combined = job.event === 'created' && combinedSingaporeMessage(job.items);
    if (!combined) throw new ApiError(422, 'Review the delivery details.');
    return combined;
  }
  const message = formatSingaporeMessage(job);
  if (!message || !/^ECO-\d{8,}$/.test(job.reference)) throw new ApiError(422, 'Review the delivery details.');
  if (job.event === 'amend') {
    const previousText = job.previous ? formatSingaporeMessage(job.previous) : '';
    return amendment({ text: message, previousText }).message;
  }
  if (job.event === 'reoffer') return '*REOFFER*\n' + message;
  return message;
}

export async function handleWhatsAppDispatch(request: Request, config: AuthConfig, account: AccountGateway, run: DispatchRpc): Promise<Response> {
  const respond = (value: unknown, status = 200) => {
    const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    for (const cookie of account.cookies) headers.append('Set-Cookie', cookie);
    return new Response(JSON.stringify(value), { status, headers });
  };
  try {
    if (config.localStaging) {
      if (request.method === 'GET') return respond({ routes: [] });
      throw new ApiError(403, 'Dispatch is unavailable in staging.');
    }
    if (new URL(request.url).search) throw new ApiError(400, 'Invalid dispatcher request.');
    if (request.headers.get('sec-fetch-site') === 'cross-site' && !request.headers.has('authorization')) throw new ApiError(403, 'Access denied.');
    if (request.method === 'GET') return respond(await account.authenticatedRpc('eco_whatsapp_route'));
    if (request.method !== 'POST') throw new ApiError(405, 'Method not allowed.');
    if (request.headers.get('host') !== new URL(ecoConnections.productionOrigin).host) throw new ApiError(403, 'Connect on ECO.');
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') throw new ApiError(415, 'JSON required.');
    const text = await request.text();
    if (Buffer.byteLength(text, 'utf8') > 2048) throw new ApiError(413, 'Request too large.');
    let input: Record<string, unknown>;
    try { input = JSON.parse(text); } catch { throw new ApiError(400, 'Invalid dispatcher request.'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ApiError(400, 'Invalid dispatcher request.');
    if (input.action === 'connect') {
      if (Object.keys(input).length !== 1 || request.headers.has('authorization') || request.headers.get('origin') !== config.origin
        || request.headers.get('x-eco-request') !== '1' || request.headers.get('x-eco-data-mode') !== 'live') throw new ApiError(403, 'Access denied.');
      const token = randomBytes(32).toString('base64url');
      await account.authenticatedRpc('eco_connect_whatsapp_dispatcher', { p_token_hash: hash(token) });
      return respond({ token });
    }
    const token = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (!token) throw new ApiError(401, 'Connect the ECO dispatcher.');
    const action = typeof input.action === 'string' ? input.action : '';
    if (action === 'renew') {
      const next = input.nextCode;
      if (Object.keys(input).length !== 2 || typeof next !== 'string' ||
          !/^[A-Za-z0-9_-]{43}$/.test(next) || next === token) throw new ApiError(400, 'Invalid dispatcher request.');
      const result = await run({ p_token_hash: hash(token), p_action: action, p_next_hash: hash(next) }) as { renewed?: boolean };
      if (typeof result?.renewed !== 'boolean') throw new ApiError(503, 'Dispatcher unavailable. Try again.');
      return respond({ renewed: result.renewed });
    }
    const jobAction = ['reserve','sent','review','failed-before-send','duplicate','watch'].includes(action);
    if (jobAction ? Object.keys(input).length !== 3 || typeof input.id !== 'string' || !uuid.test(input.id)
      || typeof input.claimToken !== 'string' || !uuid.test(input.claimToken)
      : !['heartbeat','claim','pause','disconnect','blocked'].includes(action) || Object.keys(input).length !== 1) throw new ApiError(400, 'Invalid dispatcher request.');
    const args = { p_token_hash: hash(token), p_action: action, ...(jobAction ? { p_enquiry: input.id as string, p_claim: input.claimToken as string } : {}) };
    const result = await run(args);
    if (action !== 'claim') return respond(result);
    const { job, paused, renew } = result as { job: Delivery | DispatchCheck | null; paused?: boolean; renew?: boolean };
    if (paused === true) return respond({ job: null, paused: true });
    if (!job) return respond(renew === true ? { job: null, renew: true } : { job: null });
    try {
      return respond({ job: { id: job.id, claimToken: job.claimToken, groupName: job.groupName, message: outgoingText(job) } });
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 422)) throw error;
      await run({ p_token_hash: args.p_token_hash, p_action: 'failed-before-send', p_enquiry: job.id, p_claim: job.claimToken });
      return respond({ job: null });
    }
  } catch (error) {
    return respond({ message: error instanceof ApiError ? error.message : 'Dispatcher unavailable. Try again.' }, error instanceof ApiError ? error.status : 503);
  }
}
