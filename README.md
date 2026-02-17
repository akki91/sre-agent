# SRE Auto-Fix Agent

An intelligent SRE agent that monitors GitHub issues, uses Claude AI to generate fixes, gets approval via Telegram, and creates GitHub PRs automatically.

## How to Trigger the Agent

> **To trigger the SRE Agent on any GitHub issue, add the `sre-agent` label to the issue.**

```
┌─────────────────────────────────────────────────────────────┐
│                     GITHUB ISSUE                            │
│                                                             │
│  Title: Fix login bug                                       │
│  Body: The login fails when email contains...               │
│                                                             │
│  Labels: [ sre-agent ]  ← ADD THIS LABEL                   │
│                                                             │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│  1. Agent receives webhook                                  │
│  2. Claude AI analyzes the issue                           │
│  3. Fix sent to Telegram for approval                      │
│  4. PR created automatically                               │
└─────────────────────────────────────────────────────────────┘
```

### Trigger Methods

| Method | How |
|--------|-----|
| **Add Label** (Recommended) | Add `sre-agent` label to any issue |
| **Create with Label** | Create new issue with `sre-agent` label already attached |
| **Other Labels** | `bug`, `fix`, or `auto-fix` labels also work |
| **Keywords** | Issues with `error`, `crash`, `broken`, `stack trace` in title/body |

---

## Features

- **GitHub Issues Integration**: Automatically processes issues labeled with `sre-agent`
- **AI-Powered Fixes**: Uses Claude to analyze issues and generate fixes
- **Telegram Bot**: Interactive approval workflow via Telegram
- **GitHub PR Creation**: Automatically creates PRs for approved fixes
- **Queue Processing**: Background job processing with BullMQ
- **Multi-Repo Support**: Can fix issues in any repository you have access to

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                                                                 │
│   GitHub Issue                                                  │
│   + sre-agent label                                            │
│         │                                                       │
│         ▼                                                       │
│   ┌───────────┐     ┌───────────┐     ┌───────────────────┐   │
│   │  Webhook  │────▶│ SRE Agent │────▶│ Claude AI         │   │
│   └───────────┘     │           │     │ (analyzes issue)  │   │
│                     │           │     └─────────┬─────────┘   │
│                     │           │               │              │
│                     │           │◀──────────────┘              │
│                     │           │                              │
│                     │           │     ┌───────────────────┐   │
│                     │           │────▶│ Telegram          │   │
│                     │           │     │ (approval request)│   │
│                     │           │     └─────────┬─────────┘   │
│                     │           │               │              │
│                     │           │◀──────────────┘ (approved)   │
│                     │           │                              │
│                     │           │     ┌───────────────────┐   │
│                     │           │────▶│ GitHub PR         │   │
│                     └───────────┘     │ (auto-created)    │   │
│                                       └───────────────────┘   │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

## Prerequisites

- Node.js 20+
- Docker & Docker Compose
- PostgreSQL 15
- Redis 7
- Cloudflared (for local webhook development)

## Quick Start

### 1. Clone and Setup

```bash
git clone <repo-url>
cd sre-agent
cp .env.example .env
```

### 2. Configure Environment

Edit `.env` with your API keys:

```bash
# Required
ANTHROPIC_API_KEY=sk-ant-xxxxx
GITHUB_TOKEN=github_pat_xxxxx
GITHUB_OWNER=your-org
GITHUB_REPO=your-repo
GITHUB_WEBHOOK_SECRET=<run: openssl rand -hex 32>
TELEGRAM_BOT_TOKEN=123456:ABC...
TELEGRAM_ALLOWED_CHAT_IDS=your-chat-id
```

### 3. Start Services

```bash
# Start PostgreSQL and Redis
docker-compose up -d db redis

# Run database migrations
docker-compose run --rm app npx prisma migrate deploy

# Start the app
docker-compose up
```

### 4. Start Cloudflare Tunnel

In another terminal:

```bash
# Install cloudflared (macOS)
brew install cloudflared

# Start tunnel
cloudflared tunnel --url http://localhost:3000
```

This will output a URL like `https://random-words.trycloudflare.com`

### 5. Configure GitHub Webhook

1. Go to your repo → **Settings** → **Webhooks** → **Add webhook**
2. Configure:
   - **Payload URL**: `https://<your-cloudflare-url>/webhooks/github`
   - **Content type**: `application/json`
   - **Secret**: Your `GITHUB_WEBHOOK_SECRET` value
   - **Events**: Select "Issues"

### 6. Configure Telegram Webhook

```bash
curl "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook?url=https://<your-cloudflare-url>/webhooks/telegram"
```

### 7. Create the `sre-agent` Label

In your GitHub repository:
1. Go to **Issues** → **Labels**
2. Click **New label**
3. Name: `sre-agent`
4. Color: Choose any (suggested: `#7057ff`)
5. Description: "Trigger SRE Agent to auto-fix this issue"

### 8. Test It!

1. Create a new issue in your repo
2. Add the `sre-agent` label
3. Watch the agent process it in the logs
4. Approve the fix in Telegram
5. PR is created automatically!

---

## Usage

### Triggering the Agent

Add the `sre-agent` label to any GitHub issue:

```markdown
**Issue Title:** Fix null pointer in user authentication

**Issue Body:**
The login function crashes when the email field is undefined.

Stack trace:
```
TypeError: Cannot read property 'toLowerCase' of undefined
    at validateEmail (src/auth/validate.ts:15:23)
    at login (src/auth/login.ts:42:5)
```

**Expected:** Should return a validation error
**Actual:** Application crashes
```

**Labels:** `sre-agent`
```

### Best Practices for Issues

For best results, include in your issue:

| Element | Why |
|---------|-----|
| **Clear title** | Helps Claude understand the problem |
| **Stack trace** | Pinpoints the exact location |
| **File paths** | Helps Claude find relevant files |
| **Expected vs Actual** | Clarifies what needs to change |
| **Steps to reproduce** | Context for the bug |

---

## Workflow

```
1. ADD LABEL           2. AGENT PROCESSES       3. TELEGRAM           4. PR CREATED
   ─────────────────────────────────────────────────────────────────────────────────

   ┌──────────────┐    ┌──────────────────┐    ┌──────────────┐    ┌──────────────┐
   │ GitHub Issue │    │ Clone repo       │    │ Review fix   │    │ Auto-created │
   │              │───▶│ Analyze with AI  │───▶│ Approve ✅   │───▶│ PR #123      │
   │ + sre-agent  │    │ Generate fix     │    │ Reject ❌    │    │ Closes issue │
   └──────────────┘    └──────────────────┘    └──────────────┘    └──────────────┘
```

---

## Configuration

| Variable | Description |
|----------|-------------|
| `ANTHROPIC_API_KEY` | Claude API key |
| `GITHUB_TOKEN` | GitHub personal access token |
| `GITHUB_OWNER` | Default GitHub repository owner |
| `GITHUB_REPO` | Default GitHub repository name |
| `GITHUB_WEBHOOK_SECRET` | Secret for webhook verification |
| `TELEGRAM_BOT_TOKEN` | Telegram bot token |
| `TELEGRAM_ALLOWED_CHAT_IDS` | Comma-separated allowed chat IDs |
| `DATABASE_URL` | PostgreSQL connection string |
| `REDIS_URL` | Redis connection string |
| `LOG_LEVEL` | Logging level (debug, info, warn, error) |

---

## Setting up GitHub Token

1. Go to: https://github.com/settings/tokens?type=beta
2. Click "Generate new token"
3. Select your target repository
4. Set permissions:
   - **Contents**: Read and write
   - **Issues**: Read and write
   - **Pull requests**: Read and write
   - **Metadata**: Read-only

---

## Setting up Telegram Bot

1. Open Telegram and search for `@BotFather`
2. Send `/newbot` and follow the prompts
3. Copy the bot token to `TELEGRAM_BOT_TOKEN`
4. Send a message to your bot
5. Get your chat ID:
   ```bash
   curl "https://api.telegram.org/bot<TOKEN>/getUpdates" | jq '.result[0].message.chat.id'
   ```
6. Add the chat ID to `TELEGRAM_ALLOWED_CHAT_IDS`

---

## Telegram Commands

| Command | Description |
|---------|-------------|
| `/help` | Show help message |
| `/errors` | List recent issues |
| `/status` | Show system status |

---

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/health` | GET | Health check |
| `/webhooks/github` | POST | GitHub Issues webhook |
| `/webhooks/telegram` | POST | Telegram bot webhook |
| `/api/errors` | GET | List issues |
| `/api/errors/:id` | GET | Get issue details |
| `/api/fixes/:id` | GET | Get fix details |
| `/api/stats` | GET | System statistics |

---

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

---

## Troubleshooting

### Issue not being processed
- Verify the `sre-agent` label exists in the repo
- Check that the label was added (not just issue created)
- Look at logs: `docker-compose logs -f app`

### Webhook returns 404
- Ensure the app is running: `curl http://localhost:3000/health`
- Check cloudflared tunnel is active
- Verify the webhook URL path is correct

### Claude not suggesting file changes
- Enable debug logging: `LOG_LEVEL=debug` in `.env`
- Make issue description more specific (include file paths, stack traces)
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

---

## Persistent Cloudflare Tunnel (Optional)

For a stable URL that doesn't change on restart:

```bash
# One-time setup
cloudflared tunnel login
cloudflared tunnel create sre-agent
cloudflared tunnel route dns sre-agent sre-agent.yourdomain.com

# Run with persistent URL
cloudflared tunnel run sre-agent
```

---

## License

MIT
