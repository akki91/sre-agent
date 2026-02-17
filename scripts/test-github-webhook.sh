#!/bin/bash

# Test script to simulate a GitHub Issues webhook locally
# Usage: ./scripts/test-github-webhook.sh [repo_owner] [repo_name]

REPO_OWNER=${1:-"your-org"}
REPO_NAME=${2:-"your-repo"}
WEBHOOK_URL=${3:-"http://localhost:3000/webhooks/github"}

# Generate a unique issue number
ISSUE_NUMBER=$((RANDOM % 1000 + 1))

echo "🧪 Simulating GitHub Issue webhook..."
echo "   Repo: ${REPO_OWNER}/${REPO_NAME}"
echo "   Issue: #${ISSUE_NUMBER}"
echo "   URL: ${WEBHOOK_URL}"
echo ""

# Simulate GitHub Issue webhook payload
PAYLOAD=$(cat <<EOF
{
  "action": "opened",
  "issue": {
    "id": ${RANDOM}${RANDOM},
    "number": ${ISSUE_NUMBER},
    "title": "Bug: TypeError when processing null values",
    "body": "## Description\nThe app crashes when a null value is passed to the processData function.\n\n## Steps to Reproduce\n1. Call processData(null)\n2. App crashes\n\n## Stack Trace\n\`\`\`\nTypeError: Cannot read property 'length' of null\n    at processData (src/utils/data.js:42:15)\n    at handleRequest (src/api/handler.js:28:10)\n\`\`\`\n\n## Expected Behavior\nShould handle null gracefully.\n\n## File Reference\nSee \`src/utils/data.js\` line 42",
    "html_url": "https://github.com/${REPO_OWNER}/${REPO_NAME}/issues/${ISSUE_NUMBER}",
    "state": "open",
    "user": {
      "id": 12345,
      "login": "testuser",
      "avatar_url": "https://avatars.githubusercontent.com/u/12345",
      "html_url": "https://github.com/testuser",
      "type": "User"
    },
    "labels": [
      {
        "id": 1,
        "name": "bug",
        "color": "d73a4a",
        "description": "Something isn't working"
      }
    ],
    "assignees": [],
    "created_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
    "updated_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
    "closed_at": null
  },
  "repository": {
    "id": 123456789,
    "name": "${REPO_NAME}",
    "full_name": "${REPO_OWNER}/${REPO_NAME}",
    "owner": {
      "id": 98765,
      "login": "${REPO_OWNER}",
      "avatar_url": "https://avatars.githubusercontent.com/u/98765",
      "html_url": "https://github.com/${REPO_OWNER}",
      "type": "Organization"
    },
    "html_url": "https://github.com/${REPO_OWNER}/${REPO_NAME}",
    "default_branch": "main",
    "private": false
  },
  "sender": {
    "id": 12345,
    "login": "testuser",
    "avatar_url": "https://avatars.githubusercontent.com/u/12345",
    "html_url": "https://github.com/testuser",
    "type": "User"
  }
}
EOF
)

# Send the webhook
RESPONSE=$(curl -s -w "\n%{http_code}" -X POST "${WEBHOOK_URL}" \
  -H "Content-Type: application/json" \
  -H "X-GitHub-Event: issues" \
  -H "X-GitHub-Delivery: test-$(date +%s)" \
  -d "${PAYLOAD}")

HTTP_CODE=$(echo "$RESPONSE" | tail -n1)
BODY=$(echo "$RESPONSE" | sed '$d')

echo "📬 Response:"
echo "   Status: ${HTTP_CODE}"
echo "   Body: ${BODY}"
echo ""

if [ "$HTTP_CODE" = "200" ]; then
  echo "✅ Webhook processed successfully!"
  echo ""
  echo "Next steps:"
  echo "1. Check the logs: docker-compose logs -f app"
  echo "2. Check the database: npm run db:studio"
  echo "3. Check your Telegram for approval request"
else
  echo "❌ Webhook failed with status ${HTTP_CODE}"
fi
