#!/usr/bin/env node

/**
 * DoubtBridge — Safe Database Connectivity Diagnostic Script
 *
 * Verifies Supabase PostgreSQL connectivity (`SELECT 1`) and `User` table readiness
 * using normalized pooler settings, without exposing credentials or secrets.
 *
 * Usage:
 *   node scripts/check-db.js
 */

try {
  require('dotenv').config();
} catch {
  // Optional if environment variables are already injected
}

const { PrismaClient } = require('@prisma/client');

function normalizeUrl(rawUrl) {
  if (!rawUrl) return undefined;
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

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('[ERROR] DATABASE_URL is not configured.');
    process.exit(1);
  }

  let hostSummary = 'unknown';
  let poolMode = 'direct';
  try {
    const parsed = new URL(normalizeUrl(process.env.DATABASE_URL));
    hostSummary = `${parsed.hostname}:${parsed.port || 5432}`;
    poolMode = parsed.searchParams.get('pgbouncer') === 'true' ? 'pgbouncer' : 'direct';
  } catch {
    // Ignore parse errors
  }

  const prisma = new PrismaClient({
    datasources: { db: { url: normalizeUrl(process.env.DATABASE_URL) } },
    log: ['error'],
  });

  const startedAt = Date.now();
  try {
    console.log(`[DB Check] Host: ${hostSummary} | Mode: ${poolMode}`);
    await prisma.$queryRawUnsafe('SELECT 1 as ok');
    const pingMs = Date.now() - startedAt;

    const userCount = await prisma.user.count();
    console.log(`[DB Check] SUCCESS — SELECT 1 (${pingMs}ms), User table accessible (${userCount} records).`);
  } catch (error) {
    const code = error?.code || error?.errorCode || 'UNKNOWN';
    const sanitized = String(error?.message || error).replace(
      /postgres(?:ql)?:\/\/[^@\s]+@/gi,
      'postgresql://[REDACTED]@'
    );
    console.error(`[DB Check] FAILED (${code}): ${sanitized}`);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

main();
