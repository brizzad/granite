import { invoke } from "@tauri-apps/api/core";

export interface GitFileChange {
  status: string;
  path: string;
}

export interface GitLfsLock {
  id: string;
  path: string;
  owner: string;
}

export interface GraniteGitStatus {
  is_git_repo: boolean;
  branch: string;
  upstream: string | null;
  remote_url: string | null;
  ahead: number;
  behind: number;
  lfs_installed: boolean;
  lfs_configured: boolean;
  has_conflicts: boolean;
  changes: GitFileChange[];
  lfs_locks: GitLfsLock[];
}

export const gitWorkflowApi = {
  async status(repoPath: string): Promise<GraniteGitStatus> {
    return invoke("granite_git_status", { repoPath });
  },

  async initGodotLfs(repoPath: string, remoteUrl?: string): Promise<string> {
    return invoke("granite_git_init_godot_lfs", {
      repoPath,
      remoteUrl: remoteUrl?.trim() || null,
    });
  },

  async clone(url: string, targetDir: string): Promise<string> {
    return invoke("granite_git_clone", { url, targetDir });
  },

  async sync(repoPath: string): Promise<string> {
    return invoke("granite_git_sync", { repoPath });
  },

  async branches(repoPath: string): Promise<string[]> {
    return invoke("granite_git_branches", { repoPath });
  },

  async checkout(
    repoPath: string,
    branch: string,
    create = false,
  ): Promise<string> {
    return invoke("granite_git_checkout", { repoPath, branch, create });
  },

  async commitAndPush(
    repoPath: string,
    message: string,
    push: boolean,
  ): Promise<string> {
    return invoke("granite_git_commit_push", { repoPath, message, push });
  },

  async lfsLock(
    repoPath: string,
    filePath: string,
    unlock = false,
  ): Promise<string> {
    return invoke("granite_git_lfs_lock", { repoPath, filePath, unlock });
  },
};
