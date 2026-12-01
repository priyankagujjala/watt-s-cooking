const SECRET_KEY_RE = /^(password|passwd|secret|token|api[_-]?key|authorization|connectionstring|mqtt_password|db_password|api_token)$/i;
const CRED_URL_RE = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s:@]+)@/gi;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;

/**
 * Redact sensitive strings such as URLs with credentials or Bearer tokens.
 */
export function redactString(input) {
  if (typeof input !== 'string') return input;
  return input
    .replace(CRED_URL_RE, '$1***:***@')
    .replace(BEARER_RE, 'Bearer [REDACTED]');
}

/**
 * Recursively clone and redact sensitive keys/values from metadata objects.
 */
export function redactValue(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value !== 'object') return value;

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
    };
  }

  if (seen.has(value)) return '[Circular]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen));
  }

  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (SECRET_KEY_RE.test(key)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = redactValue(val, seen);
    }
  }
  return out;
}

/**
 * Structured logger that redacts secrets, tokens, passwords, and connection strings.
 */
export function createLogger(scope = 'cloud') {
  function emit(level, message, meta) {
    const entry = {
      ts: new Date().toISOString(),
      level,
      scope,
      msg: redactString(String(message)),
    };
    if (meta !== undefined) {
      entry.meta = redactValue(meta);
    }
    const line = JSON.stringify(entry);
    if (level === 'error') {
      console.error(line);
    } else if (level === 'warn') {
      console.warn(line);
    } else {
      console.log(line);
    }
  }

  return {
    info: (msg, meta) => emit('info', msg, meta),
    warn: (msg, meta) => emit('warn', msg, meta),
    error: (msg, meta) => emit('error', msg, meta),
    debug: (msg, meta) => emit('debug', msg, meta),
  };
}
