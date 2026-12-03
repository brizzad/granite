import { invoke } from "@tauri-apps/api/core";

export interface GithubAuthState {
  signed_in: boolean;
  login: string;
  name: string | null;
  email: string | null;
  avatar_url: string | null;
  is_admin: boolean;
  game_repo: string;
  accepted_invites: string[];
  cli_signed_in: boolean;
  project_path: string | null;
  project_status: string | null;
}

export interface GithubCollaborator {
  login: string;
  avatar_url: string | null;
  role: string;
  pending: boolean;
}

export interface GithubPullRequest {
  number: number;
  title: string;
  body: string;
  author: string;
  head_branch: string;
  base_branch: string;
  html_url: string;
  created_at: string;
  draft: boolean;
}

export interface TeamPolicy {
  admin_login: string;
  admin_only_paths: string[];
  member_allowed_paths: Record<string, string[]>;
}

export interface TeamWorkspaceConfig {
  game_idea: string;
  policy: TeamPolicy;
}

export interface AiChatMessage {
  id: number;
  author: string;
  body: string;
  created_at: string;
  is_ai: boolean;
}

export interface GithubCommitSummary {
  sha: string;
  message: string;
  author: string;
  date: string;
  html_url: string;
}

export interface GithubBranchSummary {
  name: string;
  sha: string;
  protected: boolean;
}

export interface GithubIssueSummary {
  number: number;
  title: string;
  author: string;
  labels: string[];
  html_url: string;
  updated_at: string;
}

export interface GithubRepoSummary {
  repo: string;
  html_url: string;
  default_branch: string;
  pushed_at: string;
  pull_requests: GithubPullRequest[];
  commits: GithubCommitSummary[];
  branches: GithubBranchSummary[];
  issues: GithubIssueSummary[];
}

export const githubTeamApi = {
  async getAuth(): Promise<GithubAuthState> {
    return invoke("granite_gh_get_auth");
  },

  async signIn(token: string, gameRepo?: string): Promise<GithubAuthState> {
    return invoke("granite_gh_sign_in", {
      token,
      gameRepo: gameRepo?.trim() || null,
    });
  },

  async signOut(): Promise<boolean> {
    return invoke("granite_gh_sign_out");
  },

  async cloneGameRepo(gameRepo: string, targetDir: string): Promise<string> {
    return invoke("granite_gh_clone_game_repo", { gameRepo, targetDir });
  },

  async listCollaborators(gameRepo: string): Promise<GithubCollaborator[]> {
    return invoke("granite_gh_list_collaborators", { gameRepo });
  },

  async addCollaborator(gameRepo: string, username: string): Promise<string> {
    return invoke("granite_gh_add_collaborator", { gameRepo, username });
  },

  async removeCollaborator(
    gameRepo: string,
    username: string,
  ): Promise<string> {
    return invoke("granite_gh_remove_collaborator", { gameRepo, username });
  },

  async listPrs(gameRepo: string): Promise<GithubPullRequest[]> {
    return invoke("granite_gh_list_prs", { gameRepo });
  },

  async createPr(
    gameRepo: string,
    title: string,
    body: string,
    head: string,
    base = "main",
  ): Promise<GithubPullRequest> {
    return invoke("granite_gh_create_pr", { gameRepo, title, body, head, base });
  },

  async mergePr(
    gameRepo: string,
    prNumber: number,
    mergeMethod = "squash",
  ): Promise<string> {
    return invoke("granite_gh_merge_pr", { gameRepo, prNumber, mergeMethod });
  },

  async closePr(gameRepo: string, prNumber: number): Promise<string> {
    return invoke("granite_gh_close_pr", { gameRepo, prNumber });
  },

  async repoSummary(gameRepo: string): Promise<GithubRepoSummary> {
    return invoke("granite_gh_repo_summary", { gameRepo });
  },

  async loadTeamPolicy(repoPath: string): Promise<TeamWorkspaceConfig> {
    return invoke("granite_team_policy_load", { repoPath });
  },

  async saveTeamPolicy(
    repoPath: string,
    gameRepo: string,
    gameIdea: string,
    policy: TeamPolicy,
    push: boolean,
  ): Promise<string> {
    return invoke("granite_team_policy_save", {
      repoPath,
      gameRepo,
      gameIdea,
      policy,
      push,
    });
  },

  async listAiChat(gameRepo: string, limit = 30): Promise<AiChatMessage[]> {
    return invoke("granite_ai_chat_list", { gameRepo, limit });
  },

  async postAiChat(
    gameRepo: string,
    message: string,
    asAi = false,
  ): Promise<AiChatMessage> {
    return invoke("granite_ai_chat_post", { gameRepo, message, asAi });
  },
};
