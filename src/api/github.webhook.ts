import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { createComponentLogger } from '../utils/logger.js';
import { prisma } from '../db/client.js';
import { addFixJob } from '../services/queue.service.js';
import * as telegramService from '../services/telegram.service.js';
import { config } from '../config.js';
import type { GitHubIssueWebhookPayload } from '../models/types.js';

const logger = createComponentLogger('github-webhook');
const router = Router();

// Labels that trigger auto-fix (configurable)
const AUTO_FIX_LABELS = ['bug', 'fix', 'auto-fix', 'sre-agent'];

function verifyWebhookSignature(payload: string, signature: string | undefined): boolean {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  if (!secret) {
    logger.warn('GitHub webhook secret not configured, skipping verification');
    return true;
  }

  if (!signature) {
    return false;
  }

  const sig = signature.startsWith('sha256=') ? signature.slice(7) : signature;
  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(payload, 'utf8')
    .digest('hex');

  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSignature));
}

function shouldProcessIssue(payload: GitHubIssueWebhookPayload): boolean {
  // Process newly opened issues OR when sre-agent label is added
  if (payload.action !== 'opened' && payload.action !== 'labeled') {
    return false;
  }

  // Check if issue has any of the auto-fix labels
  const hasAutoFixLabel = payload.issue.labels.some((label) =>
    AUTO_FIX_LABELS.includes(label.name.toLowerCase())
  );

  // Process if it has auto-fix label OR if it's a bug-related issue
  const titleLower = payload.issue.title.toLowerCase();
  const bodyLower = (payload.issue.body || '').toLowerCase();

  const isBugRelated =
    titleLower.includes('bug') ||
    titleLower.includes('error') ||
    titleLower.includes('fix') ||
    titleLower.includes('crash') ||
    titleLower.includes('broken') ||
    bodyLower.includes('stack trace') ||
    bodyLower.includes('stacktrace') ||
    bodyLower.includes('exception');

  return hasAutoFixLabel || isBugRelated;
}

router.post('/', async (req: Request, res: Response) => {
  const rawReq = req as Request & { rawBody: string };

  try {
    // Verify webhook signature
    const signature = req.headers['x-hub-signature-256'] as string;
    if (!verifyWebhookSignature(rawReq.rawBody, signature)) {
      logger.warn('Invalid GitHub webhook signature');
      res.status(401).json({ error: 'Invalid signature' });
      return;
    }

    // Check event type
    const eventType = req.headers['x-github-event'] as string;
    if (eventType !== 'issues') {
      logger.debug('Ignoring non-issue event', { eventType });
      res.status(200).json({ status: 'ignored', reason: 'not an issue event' });
      return;
    }

    const payload = req.body as GitHubIssueWebhookPayload;
    logger.info('Received GitHub issue webhook', {
      action: payload.action,
      issueNumber: payload.issue.number,
      repo: payload.repository.full_name,
    });

    // Check if we should process this issue
    if (!shouldProcessIssue(payload)) {
      logger.debug('Issue does not match auto-fix criteria', {
        action: payload.action,
        issueNumber: payload.issue.number,
        labels: payload.issue.labels.map((l) => l.name),
      });
      res.status(200).json({ status: 'ignored', reason: 'does not match auto-fix criteria' });
      return;
    }

    const { issue, repository } = payload;

    // Create unique source ID for this issue
    const sourceId = `github:${repository.full_name}#${issue.number}`;

    // Extract any stacktrace from issue body
    const stacktrace = extractStacktrace(issue.body || '');

    // Store error in database
    const error = await prisma.error.upsert({
      where: { sourceId },
      update: {
        title: issue.title,
        description: issue.body,
        stacktrace,
        status: 'RECEIVED',
        updatedAt: new Date(),
      },
      create: {
        source: 'GITHUB_ISSUE',
        sourceId,
        sourceUrl: issue.html_url,
        title: issue.title,
        description: issue.body,
        culprit: null,
        stacktrace,
        level: 'error',
        platform: 'github',
        repoOwner: repository.owner.login,
        repoName: repository.name,
        issueNumber: issue.number,
        defaultBranch: repository.default_branch,
        firstSeen: new Date(issue.created_at),
        status: 'RECEIVED',
      },
    });

    // Update status to queued
    await prisma.error.update({
      where: { id: error.id },
      data: { status: 'QUEUED' },
    });

    // Add to processing queue with GitHub-specific data
    await addFixJob({
      type: 'github-issue',
      errorId: error.id,
      repoOwner: repository.owner.login,
      repoName: repository.name,
      defaultBranch: repository.default_branch,
    });

    // Notify via Telegram
    if (config.telegramAllowedChatIds.length > 0) {
      for (const chatId of config.telegramAllowedChatIds) {
        await telegramService.sendNotification(
          chatId,
          `🔔 *New GitHub Issue Detected*\n\n` +
          `*Repo:* ${repository.full_name}\n` +
          `*Issue:* #${issue.number}\n` +
          `*Title:* ${escapeMarkdown(issue.title)}\n\n` +
          `Processing fix...\n\n` +
          `[View Issue](${issue.html_url})`,
          { parse_mode: 'Markdown' }
        );
      }
    }

    logger.info('GitHub issue queued for processing', {
      errorId: error.id,
      issueNumber: issue.number,
      repo: repository.full_name,
    });

    res.status(200).json({ status: 'queued', errorId: error.id });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    logger.error('Error processing GitHub webhook', { error: message });
    res.status(500).json({ error: message });
  }
});

// Extract stacktrace from issue body (common formats)
function extractStacktrace(body: string): string | null {
  if (!body) return null;

  // Look for code blocks that might contain stack traces
  const codeBlockRegex = /```(?:[\w]*\n)?([\s\S]*?)```/g;
  const matches: string[] = [];

  let match;
  while ((match = codeBlockRegex.exec(body)) !== null) {
    const content = match[1].trim();
    // Check if it looks like a stacktrace
    if (
      content.includes('at ') ||
      content.includes('Error:') ||
      content.includes('Exception') ||
      content.includes('Traceback') ||
      content.includes('File "')
    ) {
      matches.push(content);
    }
  }

  if (matches.length > 0) {
    return matches.join('\n\n');
  }

  // Look for inline stacktrace patterns
  const lines = body.split('\n');
  const stacktraceLines: string[] = [];
  let inStacktrace = false;

  for (const line of lines) {
    if (
      line.trim().startsWith('at ') ||
      line.includes('Error:') ||
      line.includes('Exception:') ||
      /^\s*File "/.test(line)
    ) {
      inStacktrace = true;
      stacktraceLines.push(line);
    } else if (inStacktrace && line.trim() === '') {
      inStacktrace = false;
    } else if (inStacktrace) {
      stacktraceLines.push(line);
    }
  }

  return stacktraceLines.length > 0 ? stacktraceLines.join('\n') : null;
}

function escapeMarkdown(text: string): string {
  return text.replace(/[_*[\]()~`>#+=|{}.!-]/g, '\\$&');
}

// Health check
router.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({ status: 'ok', service: 'github-webhook' });
});

export default router;
