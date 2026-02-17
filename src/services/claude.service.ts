import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';
import { createComponentLogger } from '../utils/logger.js';
import * as git from '../utils/git.js';
import type { ClaudeFixRequest, ClaudeFixResponse, FileChange } from '../models/types.js';

const logger = createComponentLogger('claude');

const client = new Anthropic({
  apiKey: config.anthropicApiKey,
});

const SYSTEM_PROMPT = `You are an expert software engineer tasked with fixing bugs and errors in production code.

You will receive GitHub issues describing bugs or problems.

When analyzing an error or issue:
1. Carefully read the error message, stacktrace, and/or issue description
2. Examine the relevant source files
3. Identify the root cause
4. Propose a minimal, focused fix that addresses the issue

Guidelines:
- Make the smallest change necessary to fix the bug
- Preserve existing code style and conventions
- Don't introduce new dependencies unless absolutely necessary
- Consider edge cases that might have caused the error
- Add defensive checks if appropriate
- Don't over-engineer or refactor unrelated code
- For GitHub issues, focus on what the user is reporting and try to understand the expected vs actual behavior

When you cannot fix an error:
- Explain why the fix is not possible (e.g., requires human decision, external system issue, unclear root cause, need more information)
- Suggest what additional information would be needed

Respond with your analysis and proposed changes in a structured format.`;

const tools: Anthropic.Tool[] = [
  {
    name: 'read_file',
    description: 'Read the contents of a file from the repository',
    input_schema: {
      type: 'object' as const,
      properties: {
        path: {
          type: 'string',
          description: 'The path to the file relative to the repository root',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'list_files',
    description: 'List files in a directory',
    input_schema: {
      type: 'object' as const,
      properties: {
        directory: {
          type: 'string',
          description: 'The directory path relative to the repository root',
        },
      },
      required: ['directory'],
    },
  },
  {
    name: 'propose_fix',
    description: 'Propose a fix for the error by specifying file changes',
    input_schema: {
      type: 'object' as const,
      properties: {
        explanation: {
          type: 'string',
          description: 'A clear explanation of the bug and how the fix addresses it',
        },
        changes: {
          type: 'array',
          description: 'List of file changes to apply',
          items: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'The file path relative to repository root',
              },
              content: {
                type: 'string',
                description: 'The new content for the file',
              },
              action: {
                type: 'string',
                enum: ['create', 'modify', 'delete'],
                description: 'The type of change',
              },
            },
            required: ['path', 'content', 'action'],
          },
        },
        test_suggestions: {
          type: 'array',
          description: 'Suggested test cases to verify the fix',
          items: { type: 'string' },
        },
      },
      required: ['explanation', 'changes'],
    },
  },
  {
    name: 'cannot_fix',
    description: 'Indicate that the error cannot be automatically fixed',
    input_schema: {
      type: 'object' as const,
      properties: {
        reason: {
          type: 'string',
          description: 'Explanation of why the error cannot be fixed automatically',
        },
        suggestions: {
          type: 'array',
          description: 'Suggestions for manual investigation or fixes',
          items: { type: 'string' },
        },
      },
      required: ['reason'],
    },
  },
];

async function handleToolCall(
  toolName: string,
  toolInput: Record<string, unknown>,
  repoPath: string
): Promise<string> {
  logger.debug('Handling tool call', { toolName, toolInput, repoPath });

  switch (toolName) {
    case 'read_file': {
      const filePath = toolInput.path as string;
      try {
        const content = await git.readFile(repoPath, filePath);
        logger.debug('Read file success', { filePath, contentLength: content.length });
        return content;
      } catch (error) {
        logger.warn('Read file failed', { filePath, error });
        return `Error: File not found or cannot be read: ${filePath}`;
      }
    }
    case 'list_files': {
      const directory = (toolInput.directory as string) || '.';
      try {
        const files = await git.listFiles(repoPath, directory);
        logger.debug('List files success', { directory, fileCount: files.length, files: files.slice(0, 20) });
        return files.length > 0 ? files.join('\n') : 'No files found in directory';
      } catch (error) {
        logger.warn('List files failed', { directory, error });
        return `Error: Cannot list directory: ${directory}`;
      }
    }
    default:
      return `Unknown tool: ${toolName}`;
  }
}

export async function generateFix(request: ClaudeFixRequest): Promise<ClaudeFixResponse> {
  logger.info('Generating fix with Claude', { errorTitle: request.errorTitle });
  logger.debug('Claude request details', {
    errorTitle: request.errorTitle,
    hasStacktrace: !!request.stacktrace,
    stacktraceLength: request.stacktrace?.length || 0,
    hasIssueDescription: !!request.issueDescription,
    issueDescriptionLength: request.issueDescription?.length || 0,
    relevantFilesCount: request.relevantFiles?.length || 0,
    relevantFiles: request.relevantFiles?.map(f => f.path) || [],
    repoPath: request.repoPath,
  });

  // Build initial context message
  let contextMessage = `## Issue/Error Information

**Title:** ${request.errorTitle}
`;

  // Add issue description if present (GitHub issues)
  if (request.issueDescription) {
    contextMessage += `
**Issue Description:**
${request.issueDescription}
`;
  }

  // Add stacktrace if present
  if (request.stacktrace) {
    contextMessage += `
**Stacktrace:**
\`\`\`
${request.stacktrace}
\`\`\`
`;
  }

  contextMessage += `
## Relevant Files

`;

  for (const file of request.relevantFiles) {
    contextMessage += `### ${file.path}
\`\`\`
${file.content}
\`\`\`

`;
  }

  if (request.relevantFiles.length === 0) {
    contextMessage += `*No relevant files were pre-loaded. Use \`list_files\` and \`read_file\` to explore the codebase.*

`;
  }

  contextMessage += `
Please analyze this ${request.issueDescription ? 'issue' : 'error'} and either:
1. Use the \`propose_fix\` tool to suggest a fix with the necessary file changes
2. Use the \`cannot_fix\` tool if the ${request.issueDescription ? 'issue' : 'error'} cannot be automatically fixed

You may use \`read_file\` or \`list_files\` to explore additional files if needed.`;

  // Log the full context message for debugging
  logger.debug('Full context message to Claude:', { contextMessage });
  logger.info('Context message summary', {
    messageLength: contextMessage.length,
    firstChars: contextMessage.substring(0, 500),
  });

  const messages: Anthropic.MessageParam[] = [
    { role: 'user', content: contextMessage },
  ];

  let response: ClaudeFixResponse | null = null;
  let iterations = 0;
  const maxIterations = 10;

  while (!response && iterations < maxIterations) {
    iterations++;
    logger.debug('Claude iteration', { iteration: iterations });

    const result = await client.messages.create({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 8192,
      system: SYSTEM_PROMPT,
      tools,
      messages,
    });

    logger.debug('Claude response', {
      stopReason: result.stop_reason,
      contentTypes: result.content.map(c => c.type),
      usage: result.usage,
    });

    // Process the response
    const assistantContent: (Anthropic.Messages.TextBlockParam | Anthropic.Messages.ToolUseBlockParam)[] = [];
    const toolResults: Anthropic.Messages.ToolResultBlockParam[] = [];

    for (const block of result.content) {
      if (block.type === 'text') {
        assistantContent.push({ type: 'text', text: block.text });
      } else if (block.type === 'tool_use') {
        assistantContent.push({
          type: 'tool_use',
          id: block.id,
          name: block.name,
          input: block.input as Record<string, unknown>,
        });

        // Handle terminal tools
        if (block.name === 'propose_fix') {
          const input = block.input as {
            explanation: string;
            changes?: FileChange[];
            test_suggestions?: string[];
          };
          logger.info('Claude proposed fix', {
            explanation: input.explanation?.substring(0, 200),
            changesCount: input.changes?.length || 0,
            changes: input.changes?.map(c => ({ path: c.path, action: c.action })) || [],
          });
          response = {
            canFix: true,
            explanation: input.explanation || 'Fix proposed',
            changes: input.changes || [],
            testSuggestions: input.test_suggestions,
          };
          break;
        } else if (block.name === 'cannot_fix') {
          const input = block.input as { reason: string; suggestions?: string[] };
          logger.info('Claude cannot fix', {
            reason: input.reason?.substring(0, 200),
            suggestions: input.suggestions,
          });
          response = {
            canFix: false,
            explanation: input.reason,
            changes: [],
            testSuggestions: input.suggestions,
          };
          break;
        } else {
          // Handle exploration tools
          logger.info('Claude tool call', { tool: block.name, input: block.input });
          const toolResult = await handleToolCall(
            block.name,
            block.input as Record<string, unknown>,
            request.repoPath
          );
          logger.debug('Tool result', {
            tool: block.name,
            resultLength: toolResult.length,
            resultPreview: toolResult.substring(0, 200)
          });
          toolResults.push({
            type: 'tool_result',
            tool_use_id: block.id,
            content: toolResult,
          });
        }
      }
    }

    // Add assistant message
    messages.push({ role: 'assistant', content: assistantContent });

    // If we have tool results, add them and continue
    if (toolResults.length > 0 && !response) {
      messages.push({ role: 'user', content: toolResults });
    }

    // If stop reason is end_turn without a response, something went wrong
    if (result.stop_reason === 'end_turn' && !response) {
      logger.warn('Claude ended without providing a fix or explanation');
      response = {
        canFix: false,
        explanation: 'The AI analysis ended without a clear conclusion. Manual review required.',
        changes: [],
      };
    }
  }

  if (!response) {
    logger.error('Max iterations reached without response');
    response = {
      canFix: false,
      explanation: 'Analysis exceeded maximum iterations. Manual review required.',
      changes: [],
    };
  }

  logger.info('Fix generation complete', {
    canFix: response.canFix,
    changesCount: response.changes.length,
  });

  return response;
}

export async function storeFix(
  errorId: string,
  claudeResponse: ClaudeFixResponse
) {
  const { prisma } = await import('../db/client.js');

  const changes = claudeResponse.changes || [];

  const fix = await prisma.fix.create({
    data: {
      errorId,
      diff: generateDiff(changes),
      filesChanged: changes.map((c) => c.path),
      claudeResponse: JSON.stringify(claudeResponse),
      status: claudeResponse.canFix ? 'PENDING' : 'REJECTED',
    },
  });

  logger.info('Fix stored', { fixId: fix.id, errorId });
  return fix;
}

function generateDiff(changes: FileChange[]): string {
  const diffLines: string[] = [];

  for (const change of changes) {
    diffLines.push(`--- a/${change.path}`);
    diffLines.push(`+++ b/${change.path}`);

    if (change.action === 'create') {
      diffLines.push('@@ -0,0 +1 @@');
      diffLines.push(`+${change.content.replace(/\n/g, '\n+')}`);
    } else if (change.action === 'delete') {
      diffLines.push('@@ -1 +0,0 @@');
      diffLines.push(`-[file deleted]`);
    } else {
      diffLines.push('@@ -1 +1 @@');
      diffLines.push(`+${change.content.replace(/\n/g, '\n+')}`);
    }
    diffLines.push('');
  }

  return diffLines.join('\n');
}
