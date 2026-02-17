import TelegramBot from 'node-telegram-bot-api';
import { config } from '../config.js';
import { createComponentLogger } from '../utils/logger.js';
import { prisma } from '../db/client.js';
import type { Fix, Approval } from '../models/types.js';

const logger = createComponentLogger('telegram');

// Initialize bot without polling (webhook mode)
const bot = new TelegramBot(config.telegramBotToken, { polling: false });

export function getBot(): TelegramBot {
  return bot;
}

export function isAllowedChat(chatId: number | string): boolean {
  if (config.telegramAllowedChatIds.length === 0) {
    logger.warn('No allowed chat IDs configured, allowing all');
    return true;
  }
  return config.telegramAllowedChatIds.includes(String(chatId));
}

export interface ApprovalRequestError {
  title: string;
  sourceUrl: string;
  source?: 'GITHUB_ISSUE';
  repoOwner?: string | null;
  repoName?: string | null;
}

export async function sendApprovalRequest(
  chatId: string,
  fix: Fix & { error: ApprovalRequestError }
): Promise<string> {
  const repoInfo = fix.error.repoOwner && fix.error.repoName
    ? `\n*Repo:* ${fix.error.repoOwner}/${fix.error.repoName}`
    : '';

  const message = `🔧 *New Fix Ready for Review*

*Issue:* ${escapeMarkdown(fix.error.title)}${repoInfo}

*Files Changed:*
${fix.filesChanged.map((f) => `• \`${f}\``).join('\n')}

*Explanation:*
${escapeMarkdown(JSON.parse(fix.claudeResponse).explanation)}

[View Issue](${fix.error.sourceUrl})`;

  const keyboard = {
    inline_keyboard: [
      [
        { text: '✅ Approve', callback_data: `approve:${fix.id}` },
        { text: '❌ Reject', callback_data: `reject:${fix.id}` },
      ],
      [
        { text: '👁️ View Diff', callback_data: `diff:${fix.id}` },
        { text: '💬 Discuss', callback_data: `discuss:${fix.id}` },
      ],
    ],
  };

  const sent = await bot.sendMessage(chatId, message, {
    parse_mode: 'Markdown',
    reply_markup: keyboard,
  });

  // Store approval request
  await prisma.approval.create({
    data: {
      fixId: fix.id,
      telegramChatId: chatId,
      telegramMessageId: String(sent.message_id),
      status: 'PENDING',
    },
  });

  logger.info('Approval request sent', { fixId: fix.id, messageId: sent.message_id });
  return String(sent.message_id);
}

export async function sendFixDiff(chatId: string, fix: Fix): Promise<void> {
  const message = `📄 *Diff for Fix ${fix.id.slice(0, 8)}*

\`\`\`diff
${fix.diff.slice(0, 3500)}${fix.diff.length > 3500 ? '\n...(truncated)' : ''}
\`\`\``;

  await bot.sendMessage(chatId, message, { parse_mode: 'Markdown' });
}

export async function updateApprovalMessage(
  approval: Approval,
  status: 'APPROVED' | 'REJECTED',
  decidedBy: string
): Promise<void> {
  const statusEmoji = status === 'APPROVED' ? '✅' : '❌';
  const statusText = status === 'APPROVED' ? 'Approved' : 'Rejected';

  const newText = `${statusEmoji} *Fix ${statusText}*

Decided by: ${decidedBy}
Time: ${new Date().toISOString()}`;

  try {
    await bot.editMessageText(newText, {
      chat_id: approval.telegramChatId,
      message_id: parseInt(approval.telegramMessageId),
      parse_mode: 'Markdown',
    });
  } catch (error) {
    logger.warn('Failed to update approval message', { error });
  }
}

export async function sendNotification(
  chatId: string,
  message: string,
  options?: { parse_mode?: 'Markdown' | 'HTML' }
): Promise<void> {
  await bot.sendMessage(chatId, message, options);
}

export async function sendPRCreatedNotification(
  chatId: string,
  prUrl: string,
  errorTitle: string
): Promise<void> {
  const message = `🎉 *Pull Request Created*

A fix has been created for:
${escapeMarkdown(errorTitle)}

[View Pull Request](${prUrl})`;

  await bot.sendMessage(chatId, message, { parse_mode: 'Markdown' });
}

export async function sendUnfixableNotification(
  chatId: string,
  errorTitle: string,
  reason: string
): Promise<void> {
  const message = `⚠️ *Cannot Auto-Fix Error*

*Error:* ${escapeMarkdown(errorTitle)}

*Reason:* ${escapeMarkdown(reason)}

Manual investigation required.`;

  await bot.sendMessage(chatId, message, { parse_mode: 'Markdown' });
}

// Session management for conversations
export async function getOrCreateSession(chatId: string) {
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes

  return prisma.session.upsert({
    where: { telegramChatId: chatId },
    update: { expiresAt },
    create: {
      telegramChatId: chatId,
      currentState: 'idle',
      conversationContext: [],
      expiresAt,
    },
  });
}

export async function updateSession(
  chatId: string,
  updates: {
    currentState?: string;
    activeErrorId?: string | null;
    activeFixId?: string | null;
    lastMessageId?: string;
  }
) {
  return prisma.session.update({
    where: { telegramChatId: chatId },
    data: {
      ...updates,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000),
    },
  });
}

function escapeMarkdown(text: string): string {
  return text.replace(/[_*[\]()~`>#+=|{}.!-]/g, '\\$&');
}

// Handle /errors command
export async function handleErrorsCommand(chatId: string): Promise<void> {
  const errors = await prisma.error.findMany({
    take: 10,
    orderBy: { createdAt: 'desc' },
    include: {
      fixes: {
        include: { approval: true },
      },
    },
  });

  if (errors.length === 0) {
    await sendNotification(chatId, 'No errors found.');
    return;
  }

  let message = '*Recent Errors*\n\n';
  for (const error of errors) {
    const statusEmoji = getStatusEmoji(error.status);
    message += `${statusEmoji} \`${error.id.slice(0, 8)}\` - ${escapeMarkdown(error.title.slice(0, 50))}\n`;
  }

  await sendNotification(chatId, message, { parse_mode: 'Markdown' });
}

// Handle /status command
export async function handleStatusCommand(chatId: string): Promise<void> {
  const { getQueueStats } = await import('./queue.service.js');
  const stats = await getQueueStats();

  const errorCounts = await prisma.error.groupBy({
    by: ['status'],
    _count: { status: true },
  });

  let message = '*System Status*\n\n';
  message += '*Queue:*\n';
  message += `• Waiting: ${stats.waiting}\n`;
  message += `• Active: ${stats.active}\n`;
  message += `• Completed: ${stats.completed}\n`;
  message += `• Failed: ${stats.failed}\n\n`;

  message += '*Errors:*\n';
  for (const count of errorCounts) {
    message += `• ${count.status}: ${count._count.status}\n`;
  }

  await sendNotification(chatId, message, { parse_mode: 'Markdown' });
}

function getStatusEmoji(status: string): string {
  const emojis: Record<string, string> = {
    RECEIVED: '📥',
    QUEUED: '⏳',
    ANALYZING: '🔍',
    FIX_READY: '✅',
    UNFIXABLE: '❌',
    RESOLVED: '🎉',
  };
  return emojis[status] || '❓';
}
