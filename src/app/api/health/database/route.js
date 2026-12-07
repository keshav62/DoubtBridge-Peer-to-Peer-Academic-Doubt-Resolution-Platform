import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { classifyDatabaseError, logAuthError } from '@/lib/diagnostics';

export const dynamic = 'force-dynamic';

export async function GET() {
  const startedAt = Date.now();
  try {
    // Execute a real SQL query against PostgreSQL to verify connectivity
    await prisma.$queryRawUnsafe('SELECT 1 as health_check');

    return NextResponse.json(
      {
        success: true,
        database: 'connected',
        latencyMs: Date.now() - startedAt,
        message: 'Database connection successful',
      },
      { status: 200 }
    );
  } catch (error) {
    const dbError = classifyDatabaseError(error);
    const correlationId = logAuthError({ route: '/api/health/database', error });

    return NextResponse.json(
      {
        success: false,
        database: 'disconnected',
        category: dbError.category,
        message: dbError.safeMessage,
        correlationId,
      },
      { status: dbError.status }
    );
  }
}
