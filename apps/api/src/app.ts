import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import type { Container } from './container';
import { errorHandler } from './lib/errors';
import { requireActiveSession } from './middleware/sessionGuard';
import { adminRoutes } from './routes/admin';
import { authRoutes } from './routes/auth';
import { devRoutes } from './routes/dev';
import { meRoutes } from './routes/me';
import { walletRoutes } from './routes/wallet';
import { webhookRoutes } from './routes/webhooks';

export function createApp(c: Container) {
  const app = express();
  app.disable('x-powered-by');
  if (c.config.TRUST_PROXY) app.set('trust proxy', 1);

  app.use(helmet());
  app.use(cors({ origin: c.config.CORS_ORIGINS.split(',').map((s) => s.trim()), credentials: false }));
  if (c.config.NODE_ENV !== 'test') app.use(pinoHttp({ logger: c.logger, autoLogging: { ignore: (req) => req.url === '/health' } }));

  app.get('/health', async (_req, res) => {
    await c.db.query('SELECT 1');
    await c.redis.ping();
    res.json({ ok: true });
  });

  // Webhooks need the raw body, so they are mounted before the JSON parser.
  app.use('/webhooks', webhookRoutes(c));

  app.use(express.json({ limit: '64kb' }));
  app.use('/auth', authRoutes(c));
  app.use('/me', requireActiveSession(c.sessions), meRoutes(c));
  app.use('/wallet', requireActiveSession(c.sessions), walletRoutes(c));
  app.use('/admin', adminRoutes(c));
  if (c.config.PLAID_MODE === 'mock' && c.config.NODE_ENV !== 'production') app.use('/dev', devRoutes(c));

  app.use((_req, res) => res.status(404).json({ error: 'NOT_FOUND' }));
  app.use(errorHandler(c.logger));
  return app;
}
