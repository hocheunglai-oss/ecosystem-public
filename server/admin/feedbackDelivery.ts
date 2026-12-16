import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { createClient } from '@supabase/supabase-js';
import { ecoConnections } from '../../config/ecoConnections.ts';
import { authConfig, type AuthConfig } from '../auth/config.ts';
import { uuid } from './validation.ts';

const peer = ecoConnections.feedbackDelivery;
const issuer = 'https://oidc.vercel.com/' + peer.teamSlug;
const audience = ecoConnections.productionOrigin + peer.path;
const keys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks'), { timeoutDuration: 5000 });

export async function verifyMailWorker(token: string, getKey: JWTVerifyGetKey = keys) {
  const { payload } = await jwtVerify(token, getKey, {
    algorithms: ['RS256'], issuer, audience, requiredClaims: ['exp', 'iat'],
    subject: 'owner:' + peer.teamSlug + ':project:' + peer.projectName + ':environment:production',
    maxTokenAge: '2h',
  });
  if (payload.owner_id !== ecoConnections.vercel.teamId || payload.project_id !== peer.projectId ||
      payload.environment !== 'production' || payload.aud !== audience) throw Error('Unexpected worker');
}

function deliveryStore(config: AuthConfig) {
  const client = createClient(config.supabaseUrl, config.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (url, init) => fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(6000) }) },
  });
  return async (name: string, params: Record<string, string>) => {
    const { data, error } = await client.rpc(name, params);
    if (error) throw Error('Delivery unavailable');
    return data;
  };
}

type Input = IncomingMessage & { body?: unknown };
async function command(req: Input) {
  let body = req.body;
  if (body === undefined) {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      const bytes = Buffer.from(chunk);
      if ((size += bytes.length) > 512) throw Error();
      chunks.push(bytes);
    }
    body = Buffer.concat(chunks).toString('utf8');
  }
  if (typeof body === 'string') {
    if (Buffer.byteLength(body) > 512) throw Error();
    body = JSON.parse(body);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
  const input = body as Record<string, unknown>;
  const fields = Object.keys(input).sort().join(',');
  if (input.action === 'claim' && fields === 'action') return { action: 'claim' } as const;
  if (input.action !== 'finish' || fields !== 'action,claim,id,outcome' || typeof input.outcome !== 'string' ||
      !['accepted', 'failed', 'retry', 'unconfirmed'].includes(input.outcome)) throw Error();
  return { action: 'finish', id: uuid(input.id), claim: uuid(input.claim), outcome: input.outcome } as const;
}

export async function serveFeedbackDelivery(req: Input, res: ServerResponse, env = process.env,
  store = deliveryStore, verify = verifyMailWorker) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  function reply(status: number, value: unknown = {}) {
    res.statusCode = status;
    res.end(JSON.stringify(value));
  }
  if (req.method !== 'POST') return reply(405);
  if (env.VERCEL_ENV !== 'production' || env.VERCEL_PROJECT_ID !== ecoConnections.vercel.projectId ||
      env.VERCEL_ORG_ID !== ecoConnections.vercel.teamId || env.ECO_ORIGIN !== ecoConnections.productionOrigin ||
      req.url !== peer.path || req.headers.host !== new URL(ecoConnections.productionOrigin).host) return reply(403);
  const auth = req.headers.authorization ?? '';
  if (!auth.startsWith('Bearer ') || auth.length > 16384 || req.headers.origin !== undefined ||
      req.headers['sec-fetch-site'] !== undefined || req.headers.cookie !== undefined) return reply(401);
  try { await verify(auth.slice(7)); } catch { return reply(401); }
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return reply(415);
  let input: Awaited<ReturnType<typeof command>>;
  try { input = await command(req); } catch { return reply(400); }
  try {
    const rpc = store(authConfig(env));
    if (input.action === 'claim') return reply(200, { job: await rpc('eco_claim_feedback_mail', {}) });
    const saved = await rpc('eco_finish_feedback_mail', {
      p_id: input.id, p_claim: input.claim, p_outcome: input.outcome,
    });
    return reply(saved === true ? 200 : 409);
  } catch { return reply(503); }
}
