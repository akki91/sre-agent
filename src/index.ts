import express from 'express';
import { config } from './config.js';
import { logger } from './utils/logger.js';
import { connectDatabase, disconnectDatabase } from './db/client.js';
import { closeQueue } from './services/queue.service.js';
import { startFixWorker } from './workers/fix.worker.js';
import routes from './api/routes.js';

const app = express();

// Middleware - use raw body for webhooks (needed for signature verification)
app.use(
  express.json({
    verify: (req, _res, buf) => {
      // Store raw body for webhook signature verification
      (req as express.Request & { rawBody: string }).rawBody = buf.toString();
    },
  })
);

// Request logging
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    logger.debug('Request', {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      duration: `${duration}ms`,
    });
  });
  next();
});

// Routes
app.use(routes);

// Error handling middleware
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logger.error('Unhandled error', { error: err.message, stack: err.stack });
  res.status(500).json({ error: 'Internal server error' });
});

// Graceful shutdown
async function shutdown(signal: string) {
  logger.info(`Received ${signal}, shutting down gracefully`);

  try {
    await closeQueue();
    await disconnectDatabase();
    process.exit(0);
  } catch (error) {
    logger.error('Error during shutdown', { error });
    process.exit(1);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Start server
async function main() {
  try {
    // Connect to database
    await connectDatabase();

    // Start fix worker
    startFixWorker();

    // Start HTTP server
    app.listen(config.port, () => {
      logger.info(`SRE Agent started`, {
        port: config.port,
        env: config.nodeEnv,
      });
      logger.info('Endpoints:', {
        health: `http://localhost:${config.port}/health`,
        githubWebhook: `http://localhost:${config.port}/webhooks/github`,
        telegramWebhook: `http://localhost:${config.port}/webhooks/telegram`,
        api: `http://localhost:${config.port}/api`,
      });
    });
  } catch (error) {
    logger.error('Failed to start server', { error });
    process.exit(1);
  }
}

main();
