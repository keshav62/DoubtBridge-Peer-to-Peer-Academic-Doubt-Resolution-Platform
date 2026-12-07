/**
 * Safe production error logger and database failure classifier.
 * Logs structured diagnostic information while strictly preventing disclosure of
 * sensitive material such as passwords, hashes, session secrets, cookies, or credentials.
 */

const CONNECTION_ERROR_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024']);
const DB_AUTH_ERROR_CODES = new Set(['P1000']);
const SCHEMA_ERROR_CODES = new Set(['P1003', 'P2021', 'P2022']);

export function sanitizeDiagnosticMessage(message) {
  if (typeof message !== 'string') return 'Unknown internal error';
  return message.replace(
    /postgres(?:ql)?:\/\/[^@\s]+@/gi,
    'postgresql://[REDACTED_CREDENTIALS]@'
  );
}

/**
 * Classifies Prisma/database errors without exposing connection strings or secrets.
 *
 * @param {Error|any} error
 * @returns {{ category: 'CONNECTION_ERROR'|'DB_AUTH_ERROR'|'SCHEMA_ERROR'|'INTERNAL_ERROR', status: number, safeMessage: string, code: string|null, isDatabaseError: boolean }}
 */
export function classifyDatabaseError(error) {
  const code = error?.code || error?.errorCode || null;
  const msg = typeof error?.message === 'string' ? error.message : '';
  const name = error?.name || '';

  if (
    CONNECTION_ERROR_CODES.has(code) ||
    msg.includes("Can't reach database server") ||
    msg.includes('Timed out fetching a new connection') ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('ENOTFOUND') ||
    (name === 'PrismaClientInitializationError' && !DB_AUTH_ERROR_CODES.has(code))
  ) {
    return {
      category: 'CONNECTION_ERROR',
      status: 503,
      safeMessage: 'Database server is temporarily unreachable. Please try again shortly.',
      code,
      isDatabaseError: true,
    };
  }

  if (DB_AUTH_ERROR_CODES.has(code) || msg.includes('Authentication failed against database server')) {
    return {
      category: 'DB_AUTH_ERROR',
      status: 503,
      safeMessage: 'Database authentication configuration error.',
      code,
      isDatabaseError: true,
    };
  }

  if (SCHEMA_ERROR_CODES.has(code) || msg.includes('does not exist in the current database')) {
    return {
      category: 'SCHEMA_ERROR',
      status: 500,
      safeMessage: 'Database schema is out of sync or missing required tables.',
      code,
      isDatabaseError: true,
    };
  }

  return {
    category: 'INTERNAL_ERROR',
    status: 500,
    safeMessage: 'Unexpected internal server error.',
    code,
    isDatabaseError: false,
  };
}

/**
 * @param {Object} params
 * @param {string} params.route - e.g. '/api/auth/login'
 * @param {Error|any} params.error - The caught exception
 * @param {string} [params.correlationId] - Optional request correlation ID
 * @returns {string} - Correlation ID
 */
export function logAuthError({ route, error, correlationId = null }) {
  const cid =
    correlationId ||
    (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID()
      : `cid_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);

  const dbClassification = classifyDatabaseError(error);
  const category = dbClassification.isDatabaseError
    ? dbClassification.category
    : error?.name || 'AuthError';

  const safeMessage = sanitizeDiagnosticMessage(error?.message);

  const logPayload = {
    tag: 'AUTH_DIAGNOSTICS',
    route,
    category,
    message: safeMessage,
    prismaCode: error?.code || error?.errorCode || null,
    correlationId: cid,
    timestamp: new Date().toISOString(),
  };

  console.error(JSON.stringify(logPayload));

  return cid;
}
