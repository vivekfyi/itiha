import {
  buildGlobalPulse,
  loadWorkspaceRegistry,
  registerWorkspaceRepo,
  removeWorkspaceRepo,
} from '@itiha/core';

export function runWorkspaceAdd(repoPath = process.cwd()) {
  return registerWorkspaceRepo(repoPath);
}

export function runWorkspaceList() {
  return loadWorkspaceRegistry();
}

export function runWorkspaceRemove(keyOrPath: string) {
  return removeWorkspaceRepo(keyOrPath);
}

export function runWorkspacePulse() {
  return buildGlobalPulse();
}
