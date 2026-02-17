import type { Job } from 'bullmq';
import { createFixWorker } from '../services/queue.service.js';
import { createComponentLogger } from '../utils/logger.js';
import { prisma } from '../db/client.js';
import * as claudeService from '../services/claude.service.js';
import * as githubService from '../services/github.service.js';
import * as telegramService from '../services/telegram.service.js';
import * as gitUtils from '../utils/git.js';
import { config } from '../config.js';
import type {
  FixJobData,
  FixJobResult,
  FileContent,
} from '../models/types.js';

const logger = createComponentLogger('fix-worker');

async function processFixJob(job: Job<FixJobData, FixJobResult, string>): Promise<FixJobResult> {
  const jobData = job.data;
  const { errorId } = jobData;
  logger.info('Processing fix job', { jobId: job.id, errorId, type: jobData.type });

  try {
    // Get error from database
    const error = await prisma.error.findUnique({
      where: { id: errorId },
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
      throw new Error(`Error not found: ${errorId}`);
    }

    // Update status to analyzing
    await prisma.error.update({
      where: { id: errorId },
      data: { status: 'ANALYZING' },
    });
    await job.updateProgress(10);

    // Get repo info from job data
    const repoOwner = jobData.repoOwner;
    const repoName = jobData.repoName;
    const defaultBranch = jobData.defaultBranch;

    // Clone repository
    logger.info('Cloning repository', { errorId, repo: `${repoOwner}/${repoName}` });
    const { repoPath, cleanup } = await gitUtils.cloneRepo(repoOwner, repoName);

    try {
      await job.updateProgress(20);

      // Extract relevant files based on source
      let relevantFiles: FileContent[] = [];

      if (error.stacktrace) {
        // Extract files from stacktrace
        const stacktraceFiles = extractFilesFromStacktrace(error.stacktrace);
        logger.debug('Files from stacktrace', { files: stacktraceFiles });

        for (const filePath of stacktraceFiles) {
          try {
            const exists = await gitUtils.fileExists(repoPath, filePath);
            if (exists) {
              const content = await gitUtils.readFile(repoPath, filePath);
              relevantFiles.push({ path: filePath, content });
            }
          } catch (err) {
            logger.warn('Could not read file', { filePath, error: err });
          }
        }
      }

      // For GitHub issues, also try to extract files mentioned in description
      if (error.source === 'GITHUB_ISSUE' && error.description) {
        const mentionedFiles = extractFilesFromDescription(error.description);
        logger.debug('Files mentioned in issue', { files: mentionedFiles });

        for (const filePath of mentionedFiles) {
          // Avoid duplicates
          if (relevantFiles.some((f) => f.path === filePath)) continue;

          try {
            const exists = await gitUtils.fileExists(repoPath, filePath);
            if (exists) {
              const content = await gitUtils.readFile(repoPath, filePath);
              relevantFiles.push({ path: filePath, content });
            }
          } catch (err) {
            logger.warn('Could not read file', { filePath, error: err });
          }
        }
      }

      await job.updateProgress(40);

      // Build context for Claude
      const issueContext = error.source === 'GITHUB_ISSUE'
        ? error.description || ''
        : '';

      // Log what we're sending to Claude
      logger.info('Generating fix with Claude', {
        errorId,
        source: error.source,
        title: error.title,
        hasDescription: !!issueContext,
        descriptionLength: issueContext.length,
        descriptionPreview: issueContext.substring(0, 300),
        hasStacktrace: !!error.stacktrace,
        relevantFilesCount: relevantFiles.length,
        relevantFilePaths: relevantFiles.map(f => f.path),
      });
      const fixResponse = await claudeService.generateFix({
        errorTitle: error.title,
        stacktrace: error.stacktrace || '',
        issueDescription: issueContext,
        relevantFiles,
        repoPath,
      });

      await job.updateProgress(70);

      // Store fix in database
      const fix = await claudeService.storeFix(errorId, fixResponse);

      // Treat empty changes as unfixable
      const hasNoChanges = !fixResponse.changes || fixResponse.changes.length === 0;
      if (!fixResponse.canFix || hasNoChanges) {
        const explanation = hasNoChanges && fixResponse.canFix
          ? 'Analysis completed but no concrete file changes were generated. Manual review required.'
          : fixResponse.explanation;

        // Mark error as unfixable
        await prisma.error.update({
          where: { id: errorId },
          data: { status: 'UNFIXABLE' },
        });

        // Notify via Telegram
        if (config.telegramAllowedChatIds.length > 0) {
          for (const chatId of config.telegramAllowedChatIds) {
            await telegramService.sendUnfixableNotification(
              chatId,
              error.title,
              explanation
            );
          }
        }

        // For GitHub issues, also comment on the issue
        if (error.source === 'GITHUB_ISSUE' && error.repoOwner && error.repoName && error.issueNumber) {
          await githubService.commentOnIssue(
            error.repoOwner,
            error.repoName,
            error.issueNumber,
            `🤖 **SRE Agent Analysis**\n\nI analyzed this issue but couldn't generate an automatic fix.\n\n**Reason:** ${explanation}\n\n${fixResponse.testSuggestions && fixResponse.testSuggestions.length > 0 ? `**Suggestions:**\n${fixResponse.testSuggestions.map((s) => `- ${s}`).join('\n')}` : ''}`
          );
        }

        logger.info('Error marked as unfixable', { errorId, reason: explanation });
        return { success: true, fixId: fix.id };
      }

      // Update error status
      await prisma.error.update({
        where: { id: errorId },
        data: { status: 'FIX_READY' },
      });
      await job.updateProgress(80);

      // Send approval request via Telegram
      if (config.telegramAllowedChatIds.length > 0) {
        for (const chatId of config.telegramAllowedChatIds) {
          await telegramService.sendApprovalRequest(chatId, {
            ...fix,
            error: {
              title: error.title,
              sourceUrl: error.sourceUrl,
              source: error.source,
              repoOwner: error.repoOwner,
              repoName: error.repoName,
            },
          });
        }
      }

      await job.updateProgress(100);
      logger.info('Fix job completed', { errorId, fixId: fix.id });

      return { success: true, fixId: fix.id };
    } finally {
      await cleanup();
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logger.error('Fix job failed', { errorId, error: errorMessage });

    // Update error status
    await prisma.error.update({
      where: { id: errorId },
      data: { status: 'UNFIXABLE' },
    });

    return { success: false, error: errorMessage };
  }
}

function extractFilesFromStacktrace(stacktrace: string): string[] {
  const files = new Set<string>();

  // Match common file path patterns in stacktraces
  const patterns = [
    // Node.js style: at function (file:line:col)
    /at\s+\S+\s+\(([^:)]+):\d+:\d+\)/g,
    // Python style: File "path", line N
    /File\s+"([^"]+)",\s+line\s+\d+/g,
    // Generic path patterns
    /(?:^|\s)((?:src|lib|app|packages?)\/[^\s:]+\.[tj]sx?)/gm,
    // Go style
    /([^\s]+\.go):\d+/g,
    // Rust style
    /([^\s]+\.rs):\d+/g,
  ];

  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(stacktrace)) !== null) {
      const filePath = match[1];
      // Filter out node_modules and normalize path
      if (!filePath.includes('node_modules') && !filePath.startsWith('internal/')) {
        const normalized = filePath.replace(/^\.\//, '').replace(/^\//, '');
        files.add(normalized);
      }
    }
  }

  return Array.from(files);
}

function extractFilesFromDescription(description: string): string[] {
  const files = new Set<string>();

  // Match file paths in code blocks or inline code
  const patterns = [
    // Backtick-wrapped paths
    /`([^`]+\.[a-zA-Z]{1,10})`/g,
    // File references like "in file.ts" or "see file.ts"
    /(?:in|see|file|at)\s+([^\s]+\.[a-zA-Z]{1,10})/gi,
    // Path-like patterns
    /(?:^|\s)((?:src|lib|app|packages?|components?)\/[^\s]+\.[a-zA-Z]{1,10})/gm,
  ];

  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(description)) !== null) {
      const filePath = match[1];
      if (
        !filePath.includes('node_modules') &&
        !filePath.startsWith('http') &&
        !filePath.includes('@')
      ) {
        const normalized = filePath.replace(/^\.\//, '').replace(/^\//, '');
        files.add(normalized);
      }
    }
  }

  return Array.from(files);
}

export function startFixWorker() {
  const worker = createFixWorker(processFixJob);
  logger.info('Fix worker started');
  return worker;
}

// Process approved fixes
export async function processApprovedFix(fixId: string): Promise<void> {
  logger.info('Processing approved fix', { fixId });

  const fix = await prisma.fix.findUnique({
    where: { id: fixId },
    include: {
      error: true,
      approval: true,
    },
  });

  if (!fix) {
    throw new Error(`Fix not found: ${fixId}`);
  }

  // Parse the Claude response to get changes
  const claudeResponse = JSON.parse(fix.claudeResponse);

  // Determine repo to use
  const repoOwner = fix.error.repoOwner || config.githubOwner;
  const repoName = fix.error.repoName || config.githubRepo;

  // Create PR
  const prResult = await githubService.createPullRequest({
    errorId: fix.error.id,
    errorTitle: fix.error.title,
    fixExplanation: claudeResponse.explanation,
    changes: claudeResponse.changes,
    repoOwner,
    repoName,
    issueNumber: fix.error.issueNumber || undefined,
  });

  // Store PR in database
  await githubService.storePullRequest(fixId, prResult);

  // Update error status
  await prisma.error.update({
    where: { id: fix.error.id },
    data: { status: 'RESOLVED' },
  });

  // Update fix status
  await prisma.fix.update({
    where: { id: fixId },
    data: { status: 'APPROVED' },
  });

  // Notify via Telegram
  if (config.telegramAllowedChatIds.length > 0) {
    for (const chatId of config.telegramAllowedChatIds) {
      await telegramService.sendPRCreatedNotification(
        chatId,
        prResult.url,
        fix.error.title
      );
    }
  }

  logger.info('Approved fix processed', { fixId, prUrl: prResult.url });
}
