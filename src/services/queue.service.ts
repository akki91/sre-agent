import { Queue, Worker, Job, QueueEvents } from 'bullmq';
import { config } from '../config.js';
import { createComponentLogger } from '../utils/logger.js';
import type { FixJobData, FixJobResult } from '../models/types.js';

const logger = createComponentLogger('queue');

// Connection options for BullMQ - use URL string directly
const connectionOptions = {
  connection: {
    url: config.redisUrl,
    maxRetriesPerRequest: null as null,
  },
};

// Fix processing queue
export const fixQueue = new Queue<FixJobData, FixJobResult, string>('fix-queue', {
  ...connectionOptions,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 5000,
    },
    removeOnComplete: {
      count: 100,
    },
    removeOnFail: {
      count: 500,
    },
  },
});

fixQueue.on('error', (err) => {
  logger.error('Queue error', { error: err.message });
});

// Queue events for monitoring
export const queueEvents = new QueueEvents('fix-queue', connectionOptions);

queueEvents.on('completed', ({ jobId }) => {
  logger.info('Job completed', { jobId });
});

queueEvents.on('failed', ({ jobId, failedReason }) => {
  logger.error('Job failed', { jobId, reason: failedReason });
});

export async function addFixJob(jobData: FixJobData): Promise<Job<FixJobData, FixJobResult, string>> {
  const job = await fixQueue.add(
    'process-github-issue',
    jobData,
    {
      jobId: `fix-${jobData.errorId}`,
    }
  );

  logger.info('Fix job added to queue', {
    jobId: job.id,
    errorId: jobData.errorId,
    type: jobData.type,
  });
  return job;
}

export function createFixWorker(
  processor: (job: Job<FixJobData, FixJobResult, string>) => Promise<FixJobResult>
): Worker<FixJobData, FixJobResult, string> {
  const worker = new Worker<FixJobData, FixJobResult, string>('fix-queue', processor, {
    ...connectionOptions,
    concurrency: 2,
    limiter: {
      max: 10,
      duration: 60000, // 10 jobs per minute max
    },
  });

  worker.on('ready', () => {
    logger.info('Fix worker ready');
  });

  worker.on('active', (job) => {
    logger.debug('Processing job', { jobId: job.id });
  });

  worker.on('completed', (job, result) => {
    logger.info('Job completed', { jobId: job.id, result });
  });

  worker.on('failed', (job, err) => {
    logger.error('Job failed', { jobId: job?.id, error: err.message });
  });

  worker.on('error', (err) => {
    logger.error('Worker error', { error: err.message });
  });

  return worker;
}

export async function getQueueStats() {
  const [waiting, active, completed, failed, delayed] = await Promise.all([
    fixQueue.getWaitingCount(),
    fixQueue.getActiveCount(),
    fixQueue.getCompletedCount(),
    fixQueue.getFailedCount(),
    fixQueue.getDelayedCount(),
  ]);

  return { waiting, active, completed, failed, delayed };
}

export async function closeQueue(): Promise<void> {
  await fixQueue.close();
  await queueEvents.close();
  logger.info('Queue closed');
}
