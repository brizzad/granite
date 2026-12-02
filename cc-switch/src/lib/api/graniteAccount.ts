import { invoke } from "@tauri-apps/api/core";

export interface GranitePermissions {
  can_post_ai_chat: boolean;
  can_direct_other_ais: boolean;
  can_edit_protected_files: boolean;
  can_push_to_main: boolean;
  can_merge_prs: boolean;
  can_manage_collaborators: boolean;
  can_edit_game_idea: boolean;
  can_lock_lfs_assets: boolean;
  can_run_orchestrator: boolean;
  can_manage_mcps: boolean;
  can_manage_permissions: boolean;
  allowed_paths: string[];
}

export interface GraniteMemberPermissions {
  login: string;
  display_name: string | null;
  avatar_url: string | null;
  role: string;
  permissions: GranitePermissions;
}

export interface TeamPermissionsFile {
  owner_login: string;
  default_member_permissions: GranitePermissions;
  members: Record<string, GraniteMemberPermissions>;
}

export interface GraniteAccount {
  id: string;
  login: string;
  display_name: string;
  email: string | null;
  avatar_url: string | null;
  is_owner: boolean;
  role: string;
  game_repo: string;
  created_at: string;
  last_login_at: string;
  permissions: GranitePermissions;
}

export const graniteAccountApi = {
  getAccount: (repoPath?: string) =>
    invoke<GraniteAccount | null>("granite_account_get", {
      repoPath: repoPath?.trim() || null,
    }),

  loadPermissions: (repoPath: string, gameRepo?: string) =>
    invoke<TeamPermissionsFile>("granite_permissions_load", {
      repoPath,
      gameRepo: gameRepo?.trim() || null,
    }),

  savePermissions: (
    repoPath: string,
    config: TeamPermissionsFile,
    pushToGithub = false,
  ) =>
    invoke<string>("granite_permissions_save", {
      repoPath,
      config,
      pushToGithub,
    }),

  lookupGithubUser: (username: string) =>
    invoke<GraniteMemberPermissions>("granite_lookup_github_user", {
      username,
    }),
};
