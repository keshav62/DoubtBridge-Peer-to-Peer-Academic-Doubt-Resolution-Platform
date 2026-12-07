import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { prisma, buildSafeDatabaseUrl } from '@/lib/prisma';
import { classifyDatabaseError, sanitizeDiagnosticMessage } from '@/lib/diagnostics';
import { globalMockCookieStore } from '../mock-headers.mjs';
import { GET as healthDbGet } from '@/app/api/health/database/route';
import { GET as adminDiagDbGet } from '@/app/api/admin/diagnostics/database/route';
import { POST as registerHandler } from '@/app/api/auth/register/route';
import { POST as loginHandler } from '@/app/api/auth/login/route';
import { GET as meHandler } from '@/app/api/auth/me/route';

test('Integration: Supabase Prisma Connectivity, Diagnostics & Auth Flow', async (t) => {
  const ts = Date.now();
  const rawPassword = 'ConnectivityPassword123!';
  const studentEmail = `db_conn_student_${ts}@doubtbridge.test`;
  const adminEmail = `db_conn_admin_${ts}@doubtbridge.test`;
  const createdUserIds = [];

  t.after(async () => {
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } },
      });
    }
    globalMockCookieStore.clear();
    await prisma.$disconnect();
  });

  // ── 1. URL Normalization ────────────────────────────────────────────────────
  await t.test('1. buildSafeDatabaseUrl normalizes Supabase pooler URLs cleanly', () => {
    const raw = 'postgresql://postgres.abc:secret@aws-0-eu-north-1.pooler.supabase.com:6543/postgres';
    const normalized = new URL(buildSafeDatabaseUrl(raw));

    assert.equal(normalized.searchParams.get('pgbouncer'), 'true');
    assert.equal(normalized.searchParams.get('connection_limit'), '5');
    assert.equal(normalized.searchParams.get('connect_timeout'), '30');
    assert.equal(normalized.searchParams.get('pool_timeout'), '30');

    // Preserves explicitly configured parameters
    const custom =
      'postgresql://postgres.abc:secret@aws-0-eu-north-1.pooler.supabase.com:6543/postgres?pgbouncer=true&connection_limit=10&connect_timeout=45&pool_timeout=60';
    const preserved = new URL(buildSafeDatabaseUrl(custom));
    assert.equal(preserved.searchParams.get('connection_limit'), '10');
    assert.equal(preserved.searchParams.get('connect_timeout'), '45');
    assert.equal(preserved.searchParams.get('pool_timeout'), '60');
  });

  // ── 2. Error Classification & Redaction ─────────────────────────────────────
  await t.test('2. classifyDatabaseError separates connectivity, DB auth, and schema errors', () => {
    const connErr = Object.assign(new Error("Can't reach database server at host:6543"), {
      name: 'PrismaClientInitializationError',
      errorCode: 'P1001',
    });
    assert.equal(classifyDatabaseError(connErr).category, 'CONNECTION_ERROR');
    assert.equal(classifyDatabaseError(connErr).status, 503);

    const authErr = Object.assign(new Error('Authentication failed against database server'), {
      name: 'PrismaClientInitializationError',
      errorCode: 'P1000',
    });
    assert.equal(classifyDatabaseError(authErr).category, 'DB_AUTH_ERROR');
    assert.equal(classifyDatabaseError(authErr).status, 503);

    const schemaErr = Object.assign(new Error('The table public.User does not exist in the current database'), {
      code: 'P2021',
    });
    assert.equal(classifyDatabaseError(schemaErr).category, 'SCHEMA_ERROR');
    assert.equal(classifyDatabaseError(schemaErr).status, 500);

    const leaked = sanitizeDiagnosticMessage(
      'Failed connecting to postgresql://postgres.xyz:SuperSecretPass123@aws-0.pooler.supabase.com:6543/postgres'
    );
    assert.ok(!leaked.includes('SuperSecretPass123'));
    assert.ok(leaked.includes('postgresql://[REDACTED_CREDENTIALS]@'));
  });

  // ── 3. Singleton Instance Caching ───────────────────────────────────────────
  await t.test('3. Shared PrismaClient instance is cached globally', () => {
    assert.strictEqual(globalThis.prisma, prisma);
  });

  // ── 4. Public Database Health Endpoint ──────────────────────────────────────
  await t.test('4. GET /api/health/database confirms live PostgreSQL SELECT 1', async () => {
    const res = await healthDbGet();
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.database, 'connected');
    assert.equal(typeof data.latencyMs, 'number');
  });

  // ── 5. Registration, Duplicate Email, Login & /api/auth/me ──────────────────
  await t.test('5. Live register -> duplicate 409 -> login -> /api/auth/me succeeds', async () => {
    globalMockCookieStore.clear();

    // A. Register student
    const regReq = new Request('http://localhost:3000/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Connectivity Tester',
        email: studentEmail,
        password: rawPassword,
        confirmPassword: rawPassword,
        role: 'STUDENT',
      }),
    });
    const regRes = await registerHandler(regReq);
    assert.equal(regRes.status, 201);
    const regData = await regRes.json();
    assert.equal(regData.success, true);
    assert.equal(regData.user.email, studentEmail);
    createdUserIds.push(regData.user.id);

    // B. Duplicate email returns 409
    const dupReq = new Request('http://localhost:3000/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Duplicate Tester',
        email: studentEmail,
        password: rawPassword,
        role: 'STUDENT',
      }),
    });
    const dupRes = await registerHandler(dupReq);
    assert.equal(dupRes.status, 409);

    // C. Verify prisma.user.findUnique directly & password hash stored
    const dbUser = await prisma.user.findUnique({ where: { email: studentEmail } });
    assert.ok(dbUser);
    assert.equal(await bcrypt.compare(rawPassword, dbUser.passwordHash), true);

    // D. Login
    globalMockCookieStore.clear();
    const loginReq = new Request('http://localhost:3000/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: studentEmail, password: rawPassword }),
    });
    const loginRes = await loginHandler(loginReq);
    assert.equal(loginRes.status, 200);

    // E. GET /api/auth/me
    const meRes = await meHandler();
    assert.equal(meRes.status, 200);
    const meData = await meRes.json();
    assert.equal(meData.success, true);
    assert.equal(meData.user.email, studentEmail);
    assert.equal(meData.user.passwordHash, undefined);
  });

  // ── 6. Protected Admin Database Diagnostics Endpoint ────────────────────────
  await t.test('6. /api/admin/diagnostics/database enforces ADMIN authz and returns safe diagnostics', async () => {
    // A. Unauthenticated -> 401
    globalMockCookieStore.clear();
    const unauthRes = await adminDiagDbGet();
    assert.equal(unauthRes.status, 401);

    // B. Student -> 403
    const studentLoginReq = new Request('http://localhost:3000/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: studentEmail, password: rawPassword }),
    });
    await loginHandler(studentLoginReq);
    const studentRes = await adminDiagDbGet();
    assert.equal(studentRes.status, 403);

    // C. Create temporary admin, login, and verify 200
    const adminHash = await bcrypt.hash(rawPassword, 10);
    const adminUser = await prisma.user.create({
      data: {
        name: 'Diag Admin',
        email: adminEmail,
        passwordHash: adminHash,
        role: 'ADMIN',
        isActive: true,
      },
    });
    createdUserIds.push(adminUser.id);

    globalMockCookieStore.clear();
    const adminLoginReq = new Request('http://localhost:3000/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: adminEmail, password: rawPassword }),
    });
    await loginHandler(adminLoginReq);

    const adminRes = await adminDiagDbGet();
    assert.equal(adminRes.status, 200);
    const diagData = await adminRes.json();
    assert.equal(diagData.success, true);
    assert.equal(diagData.connected, true);
    assert.equal(diagData.schemaReady, true);
    assert.equal(typeof diagData.latencyMs, 'number');
    assert.equal(typeof diagData.userCount, 'number');
    // Ensure no credentials or URLs are returned
    const serialized = JSON.stringify(diagData);
    assert.ok(!serialized.includes('postgresql://'));
    assert.ok(!serialized.includes('DATABASE_URL'));
  });
});
