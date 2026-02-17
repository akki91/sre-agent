import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const configSchema = z.object({
  // Server
  port: z.coerce.number().default(3000),
  nodeEnv: z.enum(['development', 'production', 'test']).default('development'),

  // Database
  databaseUrl: z.string().url(),

  // Redis
  redisUrl: z.string().url(),

  // Anthropic
  anthropicApiKey: z.string().min(1),

  // GitHub
  githubToken: z.string().min(1),
  githubOwner: z.string().min(1),
  githubRepo: z.string().min(1),
  githubDefaultBranch: z.string().default('main'),
  githubWebhookSecret: z.string().optional(),

  // Telegram
  telegramBotToken: z.string().min(1),
  telegramWebhookSecret: z.string().optional(),
  telegramAllowedChatIds: z.string().transform((val) =>
    val ? val.split(',').map((id) => id.trim()) : []
  ),

  // Logging
  logLevel: z.enum(['error', 'warn', 'info', 'debug']).default('info'),
});

function loadConfig() {
  const result = configSchema.safeParse({
    port: process.env.PORT,
    nodeEnv: process.env.NODE_ENV,
    databaseUrl: process.env.DATABASE_URL,
    redisUrl: process.env.REDIS_URL,
    anthropicApiKey: process.env.ANTHROPIC_API_KEY,
    githubToken: process.env.GITHUB_TOKEN,
    githubOwner: process.env.GITHUB_OWNER,
    githubRepo: process.env.GITHUB_REPO,
    githubDefaultBranch: process.env.GITHUB_DEFAULT_BRANCH,
    githubWebhookSecret: process.env.GITHUB_WEBHOOK_SECRET,
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN,
    telegramWebhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET,
    telegramAllowedChatIds: process.env.TELEGRAM_ALLOWED_CHAT_IDS,
    logLevel: process.env.LOG_LEVEL,
  });

  if (!result.success) {
    console.error('Configuration validation failed:');
    console.error(result.error.format());
    process.exit(1);
  }

  return result.data;
}

export const config = loadConfig();

export type Config = z.infer<typeof configSchema>;
