import pino from 'pino';

export function createLogger(level = process.env.LOG_LEVEL ?? 'info') {
  return pino({
    level,
    // Never log secrets or PII-bearing auth material.
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["plaid-verification"]',
        '*.code',
        '*.otp',
        '*.publicToken',
        '*.accessToken',
        '*.password',
        '*.totpCode',
      ],
      censor: '[REDACTED]',
    },
  });
}
