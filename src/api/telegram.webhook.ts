import { Router, Request, Response } from 'express';
import { createComponentLogger } from '../utils/logger.js';
import * as telegramService from '../services/telegram.service.js';
import { prisma } from '../db/client.js';
import { processApprovedFix } from '../workers/fix.worker.js';
import type { TelegramUpdate } from '../models/types.js';

const logger = createComponentLogger('telegram-webhook');
const router = Router();

router.post('/', async (req: Request, res: Response) => {
  try {
    const update = req.body as TelegramUpdate;
    logger.debug('Received Telegram update', { updateId: update.update_id });

    // Handle callback queries (button clicks)
    if (update.callback_query) {
      await handleCallbackQuery(update.callback_query);
      res.status(200).json({ ok: true });
      return;
    }

    // Handle messages
    if (update.message) {
      await handleMessage(update.message);
      res.status(200).json({ ok: true });
      return;
    }

    res.status(200).json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    logger.error('Error processing Telegram webhook', { error: message });
    // Always return 200 to Telegram to prevent retries
    res.status(200).json({ ok: false, error: message });
  }
});

async function handleCallbackQuery(query: TelegramUpdate['callback_query']) {
  if (!query || !query.data) return;

  const chatId = String(query.message?.chat.id);
  const userId = query.from.username || query.from.first_name;

  // Check if user is allowed
  if (!telegramService.isAllowedChat(chatId)) {
    logger.warn('Unauthorized callback from chat', { chatId });
    return;
  }

  const [action, fixId] = query.data.split(':');
  logger.info('Processing callback', { action, fixId, userId });

  const bot = telegramService.getBot();

  try {
    switch (action) {
      case 'approve': {
        await handleApproval(fixId, chatId, userId, true);
        await bot.answerCallbackQuery(query.id, { text: '✅ Fix approved!' });
        break;
      }

      case 'reject': {
        await handleApproval(fixId, chatId, userId, false);
        await bot.answerCallbackQuery(query.id, { text: '❌ Fix rejected' });
        break;
      }

      case 'diff': {
        const fix = await prisma.fix.findUnique({ where: { id: fixId } });
        if (fix) {
          await telegramService.sendFixDiff(chatId, fix);
        }
        await bot.answerCallbackQuery(query.id);
        break;
      }

      case 'discuss': {
        await telegramService.updateSession(chatId, {
          currentState: 'discussing',
          activeFixId: fixId,
        });
        await telegramService.sendNotification(
          chatId,
          'You can now ask questions about this fix. Type your questions below.'
        );
        await bot.answerCallbackQuery(query.id);
        break;
      }

      default:
        await bot.answerCallbackQuery(query.id, { text: 'Unknown action' });
    }
  } catch (error) {
    logger.error('Error handling callback', { action, fixId, error });
    await bot.answerCallbackQuery(query.id, { text: 'Error processing request' });
  }
}

async function handleApproval(
  fixId: string,
  chatId: string,
  userId: string,
  approved: boolean
) {
  // Update approval status
  const approval = await prisma.approval.update({
    where: { fixId },
    data: {
      status: approved ? 'APPROVED' : 'REJECTED',
      decidedBy: userId,
      decidedAt: new Date(),
    },
  });

  // Update the approval message
  await telegramService.updateApprovalMessage(
    approval,
    approved ? 'APPROVED' : 'REJECTED',
    userId
  );

  // If approved, process the fix
  if (approved) {
    try {
      await processApprovedFix(fixId);
    } catch (error) {
      logger.error('Error processing approved fix', { fixId, error });
      await telegramService.sendNotification(
        chatId,
        `⚠️ Error creating PR: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  } else {
    // Update fix status to rejected
    await prisma.fix.update({
      where: { id: fixId },
      data: { status: 'REJECTED' },
    });
  }
}

async function handleMessage(message: TelegramUpdate['message']) {
  if (!message || !message.text) return;

  const chatId = String(message.chat.id);
  const text = message.text.trim();

  // Check if user is allowed
  if (!telegramService.isAllowedChat(chatId)) {
    logger.warn('Unauthorized message from chat', { chatId });
    return;
  }

  // Handle commands
  if (text.startsWith('/')) {
    await handleCommand(chatId, text);
    return;
  }

  // Handle conversation context
  const session = await telegramService.getOrCreateSession(chatId);

  if (session.currentState === 'discussing' && session.activeFixId) {
    // Could integrate with Claude for Q&A about the fix
    await telegramService.sendNotification(
      chatId,
      'Q&A feature coming soon. Use /errors to see recent errors or /status for system status.'
    );
  }
}

async function handleCommand(chatId: string, command: string) {
  const [cmd] = command.split(' ');

  switch (cmd) {
    case '/start':
    case '/help':
      await sendHelpMessage(chatId);
      break;

    case '/errors':
      await telegramService.handleErrorsCommand(chatId);
      break;

    case '/status':
      await telegramService.handleStatusCommand(chatId);
      break;

    default:
      await telegramService.sendNotification(
        chatId,
        `Unknown command: ${cmd}\n\nUse /help to see available commands.`
      );
  }
}

async function sendHelpMessage(chatId: string) {
  const helpText = `🤖 *SRE Agent Bot*

I help you manage and approve auto-generated fixes for GitHub issues.

*Commands:*
/errors - List recent issues
/status - Show system status
/help - Show this help message

*How it works:*
1. When a new issue is created on GitHub, I analyze it
2. I generate a fix using AI and notify you
3. You can approve or reject the fix
4. If approved, I create a GitHub PR

*Buttons:*
✅ Approve - Create a PR with the fix
❌ Reject - Discard the fix
👁️ View Diff - See the proposed changes
💬 Discuss - Ask questions about the fix`;

  await telegramService.sendNotification(chatId, helpText, { parse_mode: 'Markdown' });
}

// Health check
router.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({ status: 'ok', service: 'telegram-webhook' });
});

export default router;
