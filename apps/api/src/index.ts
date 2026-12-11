import 'dotenv/config';
import { loadConfig } from './config';
import { buildContainer } from './container';
import { createApp } from './app';
import { createLogger } from './lib/logger';

async function main() {
  const config = loadConfig();
  const logger = createLogger();
  const container = buildContainer(config, logger);
  const app = createApp(container);

  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT, plaidMode: config.PLAID_MODE, env: config.NODE_ENV }, 'PulseWallet API listening');
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');
    server.close();
    await container.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
