import { ecoConnections, ecoVerificationOrigin } from '../../config/ecoConnections.ts';

export interface AuthConfig {
  origin: string;
  supabaseUrl: string;
  publishableKey: string;
  secretKey: string;
  rateLimitSecret: string;
  secureCookies: boolean;
  localStaging?: true;
  deploymentOrigin?: string;
  newUserPassword?: string;
  speedBoardStoreUrl?: string;
  speedBoardStoreVersion?: string;
}

export function authConfig(env = process.env): AuthConfig {
  const { ECO_ORIGIN, ECO_SUPABASE_URL, ECO_SUPABASE_PUBLISHABLE_KEY, ECO_SUPABASE_SECRET_KEY, ECO_RATE_LIMIT_SECRET } = env;
  if (!ecoConnections.supabaseProjectRef || !ECO_ORIGIN || !ECO_SUPABASE_URL || !ECO_SUPABASE_PUBLISHABLE_KEY ||
      !ECO_SUPABASE_SECRET_KEY || !ECO_RATE_LIMIT_SECRET || ECO_RATE_LIMIT_SECRET.length < 32) throw new Error('AUTH_NOT_CONFIGURED');
  const origin = new URL(ECO_ORIGIN);
  const database = new URL(ECO_SUPABASE_URL);
  const verificationOrigin = env.ECO_VERIFICATION_ORIGIN;
  // A release may opt in to one fixed, team-owned verification host instead of
  // its changing raw URL. Keep the same canonical + one supplemental invariant.
  // Never infer trust from request headers, a wildcard or a Git branch alias.
  if (verificationOrigin !== undefined && (verificationOrigin !== ecoVerificationOrigin ||
      ECO_ORIGIN !== ecoConnections.productionOrigin || env.VERCEL_ENV !== 'production' ||
      env.VERCEL_PROJECT_ID !== ecoConnections.vercel.projectId || env.VERCEL_ORG_ID !== ecoConnections.vercel.teamId ||
      !env.VERCEL_URL || !/^[a-z0-9-]+\.vercel\.app$/.test(env.VERCEL_URL))) throw new Error('AUTH_NOT_CONFIGURED');
  if (env.ECO_LOCAL_STAGING === '1') {
    if (env.VERCEL || env.VERCEL_ENV || env.VERCEL_PROJECT_ID || env.VERCEL_ORG_ID ||
        origin.origin !== ECO_ORIGIN || database.origin !== ECO_SUPABASE_URL ||
        origin.protocol !== 'http:' || database.protocol !== 'http:' ||
        origin.hostname !== '127.0.0.1' || database.hostname !== '127.0.0.1' ||
        !origin.port || !database.port || origin.port === database.port) throw new Error('AUTH_NOT_CONFIGURED');
    return { origin: ECO_ORIGIN, supabaseUrl: ECO_SUPABASE_URL, publishableKey: ECO_SUPABASE_PUBLISHABLE_KEY,
      secretKey: ECO_SUPABASE_SECRET_KEY, rateLimitSecret: ECO_RATE_LIMIT_SECRET, secureCookies: false,
      localStaging: true, newUserPassword: env.ECO_NEW_USER_PASSWORD };
  }
  if ((env.VERCEL_ENV === 'production' && ECO_ORIGIN !== ecoConnections.productionOrigin) ||
      (env.VERCEL_PROJECT_ID && env.VERCEL_PROJECT_ID !== ecoConnections.vercel.projectId) ||
      (env.VERCEL_ORG_ID && env.VERCEL_ORG_ID !== ecoConnections.vercel.teamId)) throw new Error('AUTH_NOT_CONFIGURED');
  if (origin.origin !== ECO_ORIGIN || origin.username || origin.password ||
      (origin.protocol !== 'https:' && !(env.NODE_ENV !== 'production' && origin.hostname === '127.0.0.1')) ||
      database.origin !== ECO_SUPABASE_URL || database.protocol !== 'https:' ||
      database.hostname !== `${ecoConnections.supabaseProjectRef}.supabase.co`) throw new Error('AUTH_NOT_CONFIGURED');
  let deploymentOrigin: string | undefined;
  // Only the verified raw host, or its explicitly pinned verification replacement,
  // may supplement the canonical origin for this exact Vercel project.
  if (env.VERCEL_PROJECT_ID === ecoConnections.vercel.projectId && env.VERCEL_ORG_ID === ecoConnections.vercel.teamId &&
      ['production','preview'].includes(env.VERCEL_ENV ?? '') && env.VERCEL_URL && /^[a-z0-9-]+\.vercel\.app$/.test(env.VERCEL_URL)) {
    deploymentOrigin = verificationOrigin ?? `https://${env.VERCEL_URL}`;
  }
  return { origin: origin.origin, deploymentOrigin, supabaseUrl: database.origin, publishableKey: ECO_SUPABASE_PUBLISHABLE_KEY,
    secretKey: ECO_SUPABASE_SECRET_KEY, rateLimitSecret: ECO_RATE_LIMIT_SECRET, secureCookies: origin.protocol === 'https:',
    newUserPassword: env.ECO_NEW_USER_PASSWORD, speedBoardStoreUrl: env.ECO_SPEED_BOARD_CHROME_WEB_STORE_URL,
    speedBoardStoreVersion: env.ECO_SPEED_BOARD_CHROME_WEB_STORE_VERSION };
}
