import type { IncomingMessage, ServerResponse } from 'node:http';
import { waitUntil } from '@vercel/functions';
import { getVercelOidcToken } from '@vercel/oidc';
import { ecoConnections } from '../../config/ecoConnections.ts';
import { createClient } from '@supabase/supabase-js';
import { authConfig } from '../auth/config.ts';
import { createAuthGateway } from '../auth/gateway.ts';
import { ApiError } from '../auth/validation.ts';
import { commercialNodeRequest } from '../commercial-enquiries/node.ts';
import { handleWhatsAppDispatch } from './handler.ts';

// No incident data, credentials or destination supplied by the extension.
// The independent minute worker picks up the same notice if this wake fails.
export async function wakeDispatchWorker(env: NodeJS.ProcessEnv, token = getVercelOidcToken, send = fetch) {
  if (env.VERCEL_ENV !== 'production' || env.VERCEL_PROJECT_ID !== ecoConnections.vercel.projectId ||
      env.VERCEL_ORG_ID !== ecoConnections.vercel.teamId || env.ECO_ORIGIN !== ecoConnections.productionOrigin) return;
  const audience = ecoConnections.feedbackDelivery.wakeUrl;
  const identity = await token({ audience });
  const response = await send(audience, {
    method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { Authorization: 'Bearer ' + identity },
  });
  if (!response.ok) throw Error('Dispatcher alert wake unavailable');
}

export async function serveWhatsAppDispatch(req: IncomingMessage & { body?: unknown }, res: ServerResponse, env = process.env) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    const config = authConfig(env);
    const request = await commercialNodeRequest(req, config.origin);
    const response = await handleWhatsAppDispatch(request, config, createAuthGateway(request, config), async args => {
      const client = createClient(config.supabaseUrl, config.secretKey, { auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(10_000) }) } });
      const blocked = args.p_action === 'blocked';
      const { data, error } = blocked
        ? await client.rpc('eco_dispatch_blocked', { p_token_hash: args.p_token_hash })
        : args.p_action === 'renew'
          ? await client.rpc('eco_renew_dispatcher', { p_token_hash: args.p_token_hash, p_next_hash: args.p_next_hash })
          : await client.rpc('eco_whatsapp_dispatch', args);
      if (error?.code === '28000') throw new ApiError(401, 'Connect the ECO dispatcher.');
      if (error) throw new ApiError(503, 'Dispatcher unavailable. Try again.');
      if (blocked ? data === true : data?.wake === true) {
        waitUntil(wakeDispatchWorker(env).catch(() => console.warn('Dispatcher notice awaiting scheduled collection')));
      }
      if (blocked) return { accepted: true };
      return data;
    });
    res.statusCode = response.status;
    const cookies = response.headers.getSetCookie();
    if (cookies.length) res.setHeader('Set-Cookie', cookies);
    res.end(await response.text());
  } catch (error) {
    res.statusCode = error instanceof ApiError ? error.status : 503;
    res.end(JSON.stringify({ message: error instanceof ApiError ? error.message : 'Dispatcher unavailable.' }));
  }
}
