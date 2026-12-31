import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export interface WorktreeInfo {
  branch: string;
  quarantineBranch: string;
  worktreePath: string;
}

export function getDefaultBranch(repoRoot: string): string {
  try {
    return git(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  } catch {
    return 'main';
  }
}

export function createTaskWorktree(
  repoRoot: string,
  taskId: string,
  prefix = 'itiha',
  baseBranch?: string,
): WorktreeInfo {
  const base = baseBranch ?? getDefaultBranch(repoRoot);
  const branch = `${prefix}/${taskId}`;
  const quarantineBranch = `${prefix}/blocked/${taskId}`;
  const worktreesDir = join(repoRoot, '.worktrees');
  const worktreePath = join(worktreesDir, taskId);
  mkdirSync(worktreesDir, { recursive: true });

  if (existsSync(worktreePath)) {
    removeTaskWorktree(repoRoot, worktreePath);
  }

  let branchExists = false;
  try {
    git(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
    branchExists = true;
  } catch {
    branchExists = false;
  }

  if (branchExists) {
    git(repoRoot, ['worktree', 'add', worktreePath, branch]);
  } else {
    git(repoRoot, ['worktree', 'add', '-b', branch, worktreePath, base]);
  }

  return { branch, quarantineBranch, worktreePath };
}

export function removeTaskWorktree(repoRoot: string, worktreePath: string): void {
  try {
    git(repoRoot, ['worktree', 'remove', '--force', worktreePath]);
  } catch {
    // ignore if already removed
  }
}

export function getChangedFiles(worktreePath: string, baseBranch: string): string[] {
  const tracked = git(worktreePath, ['diff', '--name-only', `${baseBranch}...HEAD`])
    .split(/\r?\n/)
    .filter(Boolean);
  const staged = git(worktreePath, ['diff', '--name-only', '--cached'])
    .split(/\r?\n/)
    .filter(Boolean);
  const working = git(worktreePath, ['diff', '--name-only'])
    .split(/\r?\n/)
    .filter(Boolean);
  const untracked = git(worktreePath, ['ls-files', '--others', '--exclude-standard'])
    .split(/\r?\n/)
    .filter(Boolean);
  return Array.from(new Set([...tracked, ...staged, ...working, ...untracked]));
}

export function commitAllChanges(worktreePath: string, message: string): string | null {
  git(worktreePath, ['add', '-A']);
  try {
    git(worktreePath, ['diff', '--cached', '--quiet']);
    return null; // nothing to commit
  } catch {
    git(worktreePath, ['commit', '-m', message]);
    return git(worktreePath, ['rev-parse', 'HEAD']);
  }
}

export function quarantineTaskBranch(
  repoRoot: string,
  worktreePath: string,
  quarantineBranch: string,
  taskId: string,
): string | null {
  const sha = commitAllChanges(worktreePath, `chore(quarantine): ${taskId} failed after 3 attempts`);
  try {
    git(repoRoot, ['branch', '-f', quarantineBranch, sha ?? 'HEAD']);
  } catch {
    // ignore
  }
  return sha;
}

export interface MergeQueueResult {
  merged: boolean;
  commitSha?: string;
  reason?: string;
}

/**
 * Serial merge queue step:
 * 1. Rebase task branch onto baseBranch
 * 2. Re-run verify_cmd on the rebased worktree
 * 3. Merge fast-forward into baseBranch on repoRoot
 */
export function mergeTaskWorktree(
  repoRoot: string,
  worktreePath: string,
  branch: string,
  baseBranch: string,
  verifyCmd?: string,
  runVerify?: (cwd: string, cmd: string) => { exitCode: number; output: string },
): MergeQueueResult {
  try {
    git(worktreePath, ['rebase', baseBranch]);
  } catch (err) {
    try {
      git(worktreePath, ['rebase', '--abort']);
    } catch {
      // ignore
    }
    return {
      merged: false,
      reason: `Rebase conflict onto ${baseBranch}: ${(err as Error).message}`,
    };
  }

  if (verifyCmd && runVerify) {
    const post = runVerify(worktreePath, verifyCmd);
    if (post.exitCode !== 0) {
      return {
        merged: false,
        reason: `Post-rebase verify failed (exit ${post.exitCode})`,
      };
    }
  }

  try {
    git(repoRoot, ['merge', '--ff-only', branch]);
    const sha = git(repoRoot, ['rev-parse', 'HEAD']);
    return { merged: true, commitSha: sha };
  } catch (err) {
    return {
      merged: false,
      reason: `Fast-forward merge failed: ${(err as Error).message}`,
    };
  }
}

export function revertCommit(repoRoot: string, commitSha: string): { ok: boolean; revertSha?: string; error?: string } {
  try {
    git(repoRoot, ['revert', '--no-edit', commitSha]);
    return { ok: true, revertSha: git(repoRoot, ['rev-parse', 'HEAD']) };
  } catch (err) {
    try {
      git(repoRoot, ['revert', '--abort']);
    } catch {
      // ignore
    }
    return { ok: false, error: (err as Error).message };
  }
}
