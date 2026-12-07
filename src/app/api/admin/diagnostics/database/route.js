import { NextResponse } from 'next/server';
import { prisma, buildSafeDatabaseUrl } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { requireRole, ROLES } from '@/lib/permissions';
import { classifyDatabaseError, logAuthError } from '@/lib/diagnostics';

export const dynamic = 'force-dynamic';

/**
 * Protected Admin Database Diagnostic Endpoint
 * ─────────────────────────────────────────────────────────────────
 * - Requires authenticated ADMIN role (401 unauthenticated, 403 non-admin).
 * - Tests Prisma connectivity (`SELECT 1`) and schema readiness (`User` table).
 * - Distinguishes connection errors, DB auth failures, and missing tables.
 * - Never exposes database passwords, URLs, or environment secrets.
 */
export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json(
        { success: false, category: 'UNAUTHENTICATED', error: 'Authentication required.' },
        { status: 401 }
      );
    }

    try {
      requireRole(user, [ROLES.ADMIN]);
    } catch (authzError) {
      return NextResponse.json(
        { success: false, category: 'UNAUTHORIZED', error: authzError.message },
        { status: authzError.status || 403 }
      );
    }

    const startedAt = Date.now();
    await prisma.$queryRawUnsafe('SELECT 1 as health_check');
    const queryLatencyMs = Date.now() - startedAt;

    const userCount = await prisma.user.count();

    let poolMode = 'direct';
    try {
      const normalized = buildSafeDatabaseUrl(process.env.DATABASE_URL);
      if (normalized) {
        const parsed = new URL(normalized);
        poolMode =
          parsed.searchParams.get('pgbouncer') === 'true' || parsed.port === '6543'
            ? 'pgbouncer'
            : 'direct';
      }
    } catch {
      poolMode = 'unknown';
    }

    return NextResponse.json({
      success: true,
      connected: true,
      schemaReady: true,
      poolMode,
      latencyMs: queryLatencyMs,
      userCount,
    });
  } catch (error) {
    const dbError = classifyDatabaseError(error);
    const correlationId = logAuthError({
      route: '/api/admin/diagnostics/database',
      error,
    });

    return NextResponse.json(
      {
        success: false,
        connected: dbError.category === 'SCHEMA_ERROR',
        schemaReady: dbError.category !== 'SCHEMA_ERROR',
        category: dbError.category,
        error: dbError.safeMessage,
        correlationId,
      },
      { status: dbError.status }
    );
  }
}
