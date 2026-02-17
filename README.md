# SRE Auto-Fix Agent

An intelligent SRE agent that monitors GitHub issues, uses Claude AI to generate fixes, gets approval via Telegram, and creates GitHub PRs automatically.

## Features

- **GitHub Issues Integration**: Automatically processes new bug issues from any repository
- **AI-Powered Fixes**: Uses Claude to analyze issues and generate fixes
- **Telegram Bot**: Interactive approval workflow via Telegram
- **GitHub PR Creation**: Automatically creates PRs for approved fixes (links to issues when applicable)
- **Queue Processing**: Background job processing with BullMQ
- **Multi-Repo Support**: Can fix issues in any repository you have access to

## Architecture

```
┌─────────────┐     ┌─────────────┐     ┌─────────────┐
│   GitHub    │────▶│  SRE Agent  │────▶│   GitHub    │
│   Issues    │     │  (Node.js)  │     │   PR API    │
└─────────────┘     └──────┬──────┘     └─────────────┘
                           │
              ┌────────────┼────────────┐
              │            │            │
        ┌─────▼─────┐ ┌────▼────┐ ┌─────▼─────┐
        │  Claude   │ │  Redis  │ │ Telegram  │
        │    API    │ │  Queue  │ │    Bot    │
        └───────────┘ └─────────┘ └───────────┘
```

## Prerequisites

- Node.js 20+
- Docker & Docker Compose
- PostgreSQL 15
- Redis 7
- Cloudflared (for local webhook development)

## Quick Start

### Local Development

1. **Clone and setup**:
   ```bash
   git clone <repo-url>
   cd sre-agent
   cp .env.example .env
   ```

2. **Configure environment**:
   Edit `.env` with your API keys:
   ```bash
   ANTHROPIC_API_KEY=sk-ant-xxxxx
   GITHUB_TOKEN=github_pat_xxxxx
   GITHUB_OWNER=your-org
   GITHUB_REPO=your-repo
   GITHUB_WEBHOOK_SECRET=<run: openssl rand -hex 32>
   TELEGRAM_BOT_TOKEN=123456:ABC...
   TELEGRAM_ALLOWED_CHAT_IDS=your-chat-id
   ```

3. **Start services**:
   ```bash
   # Start PostgreSQL and Redis
   docker-compose up -d db redis

   # Run database migrations
   docker-compose run --rm app npx prisma migrate deploy

   # Start the app
   docker-compose up
   ```

4. **Start Cloudflare Tunnel** (in another terminal):
   ```bash
   # Install cloudflared (macOS)
   brew install cloudflared

   # Start tunnel
   cloudflared tunnel --url http://localhost:3000
   ```

   This will output a URL like `https://random-words.trycloudflare.com`

5. **Configure webhooks**:

   **GitHub Webhook**:
   - Go to your repo → Settings → Webhooks → Add webhook
   - Payload URL: `https://<your-cloudflare-url>/webhooks/github`
   - Content type: `application/json`
   - Secret: Your `GITHUB_WEBHOOK_SECRET` value
   - Events: Select "Issues"

   **Telegram Webhook**:
   ```bash
   curl "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook?url=https://<your-cloudflare-url>/webhooks/telegram"
   ```

### Persistent Cloudflare Tunnel (Optional)

For a stable URL that doesn't change on restart:

```bash
# One-time setup
cloudflared tunnel login
cloudflared tunnel create sre-agent
cloudflared tunnel route dns sre-agent sre-agent.yourdomain.com

# Run with persistent URL
cloudflared tunnel run sre-agent
```

### Setting up GitHub Token

1. Go to: https://github.com/settings/tokens?type=beta
2. Click "Generate new token"
3. Select your target repository
4. Set permissions:
   - **Contents**: Read and write
   - **Issues**: Read and write
   - **Pull requests**: Read and write
   - **Metadata**: Read-only

### Setting up Telegram Bot

1. Open Telegram and search for `@BotFather`
2. Send `/newbot` and follow the prompts
3. Copy the bot token to `TELEGRAM_BOT_TOKEN`
4. Send a message to your bot
5. Get your chat ID:
   ```bash
   curl "https://api.telegram.org/bot<TOKEN>/getUpdates" | jq '.result[0].message.chat.id'
   ```
6. Add the chat ID to `TELEGRAM_ALLOWED_CHAT_IDS`

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/health` | GET | Health check |
| `/webhooks/github` | POST | GitHub Issues webhook receiver |
| `/webhooks/telegram` | POST | Telegram bot webhook |
| `/api/errors` | GET | List issues |
| `/api/errors/:id` | GET | Get issue details |
| `/api/fixes/:id` | GET | Get fix details |
| `/api/stats` | GET | System statistics |

## Telegram Commands

| Command | Description |
|---------|-------------|
| `/help` | Show help message |
| `/errors` | List recent issues |
| `/status` | Show system status |

## Workflow

1. **Issue Created**: GitHub sends webhook when new issue is opened
2. **Filtering**: Agent checks if issue matches auto-fix criteria (labels or keywords)
3. **Queueing**: Issue is stored and queued for processing
4. **Analysis**: Worker clones the issue's repo, extracts files mentioned in issue, sends to Claude
5. **Fix Generation**: Claude analyzes issue and proposes fix
6. **Approval**: Fix is sent to Telegram for human approval
7. **PR Creation**: Upon approval, creates GitHub PR that closes the issue
8. **Issue Comment**: Agent comments on the issue with the PR link

### Auto-Fix Criteria

The agent will automatically process new issues that:
- Have labels: `bug`, `fix`, `auto-fix`, or `sre-agent`
- OR contain bug-related keywords in title/body: `error`, `crash`, `broken`, `stack trace`, `exception`

## Configuration

| Variable | Description |
|----------|-------------|
| `DATABASE_URL` | PostgreSQL connection string |
| `REDIS_URL` | Redis connection string |
| `ANTHROPIC_API_KEY` | Claude API key |
| `GITHUB_TOKEN` | GitHub personal access token (needs repo access) |
| `GITHUB_OWNER` | Default GitHub repository owner |
| `GITHUB_REPO` | Default GitHub repository name |
| `GITHUB_WEBHOOK_SECRET` | Secret for GitHub webhook verification |
| `TELEGRAM_BOT_TOKEN` | Telegram bot token |
| `TELEGRAM_ALLOWED_CHAT_IDS` | Comma-separated allowed chat IDs |

## Development

```bash
# Run with hot reload
npm run dev

# Run database migrations
npm run db:migrate

# Open Prisma Studio
npm run db:studio

# Build for production
npm run build

# View logs
docker-compose logs -f app

# Clear job queue
docker-compose exec redis redis-cli FLUSHALL
```

## Troubleshooting

### Webhook returns 404
- Ensure the app is running: `curl http://localhost:3000/health`
- Check cloudflared tunnel is active
- Verify the webhook URL path is correct

### Claude not suggesting file changes
- Enable debug logging: `LOG_LEVEL=debug` in `.env`
- Check if issue description is specific enough
- Verify repo is cloned correctly in logs

### Telegram approve button not working
- Verify Telegram webhook is set:
  ```bash
  curl "https://api.telegram.org/bot<TOKEN>/getWebhookInfo"
  ```
- Check cloudflared tunnel URL matches webhook URL

### PR creation fails
- Verify `GITHUB_TOKEN` has write access to the repo
- Check if Claude generated actual file changes (not empty)

## How It Works

When a new issue is created:

1. The agent receives the webhook and checks if it should be processed
2. It clones the repository where the issue was created
3. It extracts any file paths or stacktraces from the issue body
4. Claude analyzes the issue and attempts to generate a fix
5. If fixable, the fix is sent to Telegram for approval
6. Upon approval:
   - A PR is created with the fix
   - The PR automatically closes the issue when merged
   - A comment is added to the issue linking to the PR

If the issue cannot be fixed automatically, Claude provides an explanation that is:
- Sent to Telegram
- Posted as a comment on the GitHub issue

## License

MIT
