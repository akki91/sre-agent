import type {
  Error as PrismaError,
  Fix,
  Approval,
  PullRequest,
  Session,
  ErrorStatus,
  FixStatus,
  ApprovalStatus,
  PRStatus,
} from '@prisma/client';

// Re-export Prisma types
export type {
  PrismaError as ErrorRecord,
  Fix,
  Approval,
  PullRequest,
  Session,
  ErrorStatus,
  FixStatus,
  ApprovalStatus,
  PRStatus,
};

// Claude Service Types
export interface ClaudeFixRequest {
  errorTitle: string;
  stacktrace: string;
  issueDescription?: string;
  relevantFiles: FileContent[];
  repoPath: string;
}

export interface FileContent {
  path: string;
  content: string;
}

export interface ClaudeFixResponse {
  canFix: boolean;
  explanation: string;
  changes: FileChange[];
  testSuggestions?: string[];
}

export interface FileChange {
  path: string;
  content: string;
  action: 'create' | 'modify' | 'delete';
}

// Telegram Types
export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: TelegramChat;
  date: number;
  text?: string;
  entities?: TelegramMessageEntity[];
}

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: string;
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  chat_instance: string;
  data?: string;
}

export interface TelegramMessageEntity {
  offset: number;
  length: number;
  type: string;
}

// GitHub Types
export interface GitHubPRResponse {
  id: number;
  number: number;
  html_url: string;
  state: string;
  title: string;
  body: string;
  head: {
    ref: string;
  };
  base: {
    ref: string;
  };
}

// GitHub Issue Webhook Types
export interface GitHubIssueWebhookPayload {
  action: 'opened' | 'edited' | 'deleted' | 'transferred' | 'pinned' | 'unpinned' | 'closed' | 'reopened' | 'assigned' | 'unassigned' | 'labeled' | 'unlabeled' | 'locked' | 'unlocked' | 'milestoned' | 'demilestoned';
  issue: GitHubIssue;
  repository: GitHubRepository;
  sender: GitHubUser;
  installation?: {
    id: number;
  };
}

export interface GitHubIssue {
  id: number;
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state: 'open' | 'closed';
  user: GitHubUser;
  labels: GitHubLabel[];
  assignees: GitHubUser[];
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

export interface GitHubRepository {
  id: number;
  name: string;
  full_name: string;
  owner: GitHubUser;
  html_url: string;
  default_branch: string;
  private: boolean;
}

export interface GitHubUser {
  id: number;
  login: string;
  avatar_url: string;
  html_url: string;
  type: 'User' | 'Organization' | 'Bot';
}

export interface GitHubLabel {
  id: number;
  name: string;
  color: string;
  description: string | null;
}

// Queue Job Types
export interface FixJobData {
  type: 'github-issue';
  errorId: string;
  repoOwner: string;
  repoName: string;
  defaultBranch: string;
}

export interface FixJobResult {
  success: boolean;
  fixId?: string;
  error?: string;
}
