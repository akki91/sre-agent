import simpleGit, { SimpleGit, CloneOptions } from 'simple-git';
import { promises as fs } from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { createComponentLogger } from './logger.js';
import { config } from '../config.js';

const logger = createComponentLogger('git');

const REPOS_DIR = process.env.REPOS_DIR || '/app/repos';

export interface RepoContext {
  repoPath: string;
  git: SimpleGit;
  cleanup: () => Promise<void>;
}

export async function cloneRepo(
  owner: string = config.githubOwner,
  repo: string = config.githubRepo
): Promise<RepoContext> {
  const repoId = uuidv4();
  const repoPath = path.join(REPOS_DIR, `${repo}-${repoId}`);

  await fs.mkdir(REPOS_DIR, { recursive: true });

  const repoUrl = `https://${config.githubToken}@github.com/${owner}/${repo}.git`;

  const cloneOptions: CloneOptions = {
    '--depth': 1,
    '--single-branch': null,
    '--branch': config.githubDefaultBranch,
  };

  logger.info('Cloning repository', { owner, repo, repoPath });

  const git = simpleGit();
  await git.clone(repoUrl, repoPath, cloneOptions);

  const repoGit = simpleGit(repoPath);

  // Configure git user for commits
  await repoGit.addConfig('user.email', 'sre-agent@example.com');
  await repoGit.addConfig('user.name', 'SRE Agent');

  const cleanup = async () => {
    try {
      await fs.rm(repoPath, { recursive: true, force: true });
      logger.debug('Cleaned up repo', { repoPath });
    } catch (error) {
      logger.warn('Failed to cleanup repo', { repoPath, error });
    }
  };

  return { repoPath, git: repoGit, cleanup };
}

export async function createBranch(
  git: SimpleGit,
  branchName: string
): Promise<void> {
  logger.debug('Creating branch', { branchName });
  await git.checkoutLocalBranch(branchName);
}

export async function commitChanges(
  git: SimpleGit,
  message: string,
  files: string[]
): Promise<string> {
  logger.debug('Committing changes', { files, message });
  await git.add(files);
  const result = await git.commit(message);
  return result.commit;
}

export async function pushBranch(
  git: SimpleGit,
  branchName: string
): Promise<void> {
  logger.debug('Pushing branch', { branchName });
  await git.push('origin', branchName, ['--set-upstream']);
}

export async function readFile(repoPath: string, filePath: string): Promise<string> {
  const fullPath = path.join(repoPath, filePath);
  return fs.readFile(fullPath, 'utf-8');
}

export async function writeFile(
  repoPath: string,
  filePath: string,
  content: string
): Promise<void> {
  const fullPath = path.join(repoPath, filePath);
  const dir = path.dirname(fullPath);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(fullPath, content, 'utf-8');
}

export async function fileExists(repoPath: string, filePath: string): Promise<boolean> {
  const fullPath = path.join(repoPath, filePath);
  try {
    await fs.access(fullPath);
    return true;
  } catch {
    return false;
  }
}

export async function listFiles(
  repoPath: string,
  dir: string = '.'
): Promise<string[]> {
  const fullPath = path.join(repoPath, dir);

  try {
    const entries = await fs.readdir(fullPath, { withFileTypes: true });
    const files: string[] = [];

    for (const entry of entries) {
      const entryPath = path.join(dir, entry.name);
      if (entry.isFile()) {
        files.push(entryPath);
      } else if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
        // Recursively list subdirectories (skip hidden and node_modules)
        const subFiles = await listFiles(repoPath, entryPath);
        files.push(...subFiles);
      }
    }

    return files;
  } catch (error) {
    logger.warn('Failed to list files', { dir, error });
    return [];
  }
}
