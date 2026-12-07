import { PrismaClient } from '@prisma/client';

if (typeof window !== 'undefined') {
  throw new Error('Prisma client cannot be executed in the browser. Database access is server-only.');
}

/**
 * Normalizes DATABASE_URL for Supabase PostgreSQL + PgBouncer serverless reliability:
 * - Ensures `pgbouncer=true` is set when using the Supabase pooler (port 6543).
 * - Ensures `connection_limit` is bounded for serverless concurrency.
 * - Ensures `connect_timeout` and `pool_timeout` tolerate cross-region / cold-start handshakes.
 *
 * Never logs or exposes the connection string or credentials.
 */
export function buildSafeDatabaseUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return undefined;
  }

  try {
    const parsed = new URL(rawUrl);

    const isPooler =
      parsed.port === '6543' ||
      parsed.hostname.includes('pooler.supabase.com') ||
      parsed.searchParams.get('pgbouncer') === 'true';

    if (isPooler && !parsed.searchParams.has('pgbouncer')) {
      parsed.searchParams.set('pgbouncer', 'true');
    }

    if (!parsed.searchParams.has('connection_limit')) {
      parsed.searchParams.set('connection_limit', '5');
    }

    if (!parsed.searchParams.has('connect_timeout')) {
      parsed.searchParams.set('connect_timeout', '30');
    }

    if (!parsed.searchParams.has('pool_timeout')) {
      parsed.searchParams.set('pool_timeout', '30');
    }

    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

const globalForPrisma = globalThis;

function createPrismaClient() {
  const safeUrl = buildSafeDatabaseUrl(process.env.DATABASE_URL);

  return new PrismaClient({
    ...(safeUrl ? { datasources: { db: { url: safeUrl } } } : {}),
    log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error'],
  });
}

// Reuse a single PrismaClient instance across both development hot-reloads
// and warm Vercel serverless function containers to prevent pool exhaustion.
export const prisma = globalForPrisma.prisma || createPrismaClient();
globalForPrisma.prisma = prisma;

export default prisma;
