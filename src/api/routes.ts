import { Router, Request, Response } from 'express';
import telegramWebhook from './telegram.webhook.js';
import githubWebhook from './github.webhook.js';
import { getQueueStats } from '../services/queue.service.js';
import { prisma } from '../db/client.js';
import { createComponentLogger } from '../utils/logger.js';

const logger = createComponentLogger('routes');
const router = Router();

// Mount webhook routes
router.use('/webhooks/telegram', telegramWebhook);
router.use('/webhooks/github', githubWebhook);

// Health check endpoint
router.get('/health', async (_req: Request, res: Response) => {
  try {
    // Check database connection
    await prisma.$queryRaw`SELECT 1`;

    // Check queue stats
    const queueStats = await getQueueStats();

    res.status(200).json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      database: 'connected',
      queue: queueStats,
    });
  } catch (error) {
    logger.error('Health check failed', { error });
    res.status(503).json({
      status: 'unhealthy',
      timestamp: new Date().toISOString(),
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// API endpoints for dashboard/debugging
router.get('/api/errors', async (req: Request, res: Response) => {
  try {
    const limit = Math.min(parseInt(req.query.limit as string) || 20, 100);
    const offset = parseInt(req.query.offset as string) || 0;

    const [errors, total] = await Promise.all([
      prisma.error.findMany({
        take: limit,
        skip: offset,
        orderBy: { createdAt: 'desc' },
        include: {
          fixes: {
            include: {
              approval: true,
              pullRequest: true,
            },
          },
        },
      }),
      prisma.error.count(),
    ]);

    res.json({
      data: errors,
      pagination: {
        total,
        limit,
        offset,
      },
    });
  } catch (error) {
    logger.error('Error fetching errors', { error });
    res.status(500).json({ error: 'Failed to fetch errors' });
  }
});

router.get('/api/errors/:id', async (req: Request, res: Response) => {
  try {
    const error = await prisma.error.findUnique({
      where: { id: req.params.id },
      include: {
        fixes: {
          include: {
            approval: true,
            pullRequest: true,
          },
        },
      },
    });

    if (!error) {
      res.status(404).json({ error: 'Error not found' });
      return;
    }

    res.json(error);
  } catch (error) {
    logger.error('Error fetching error details', { error });
    res.status(500).json({ error: 'Failed to fetch error details' });
  }
});

router.get('/api/fixes/:id', async (req: Request, res: Response) => {
  try {
    const fix = await prisma.fix.findUnique({
      where: { id: req.params.id },
      include: {
        error: true,
        approval: true,
        pullRequest: true,
      },
    });

    if (!fix) {
      res.status(404).json({ error: 'Fix not found' });
      return;
    }

    res.json(fix);
  } catch (error) {
    logger.error('Error fetching fix details', { error });
    res.status(500).json({ error: 'Failed to fetch fix details' });
  }
});

router.get('/api/stats', async (_req: Request, res: Response) => {
  try {
    const [queueStats, errorCounts, fixCounts, prCounts] = await Promise.all([
      getQueueStats(),
      prisma.error.groupBy({
        by: ['status'],
        _count: { status: true },
      }),
      prisma.fix.groupBy({
        by: ['status'],
        _count: { status: true },
      }),
      prisma.pullRequest.groupBy({
        by: ['status'],
        _count: { status: true },
      }),
    ]);

    res.json({
      queue: queueStats,
      errors: Object.fromEntries(
        errorCounts.map((e) => [e.status, e._count.status])
      ),
      fixes: Object.fromEntries(
        fixCounts.map((f) => [f.status, f._count.status])
      ),
      pullRequests: Object.fromEntries(
        prCounts.map((p) => [p.status, p._count.status])
      ),
    });
  } catch (error) {
    logger.error('Error fetching stats', { error });
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

export default router;
