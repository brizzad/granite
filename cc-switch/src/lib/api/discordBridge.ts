import { invoke } from "@tauri-apps/api/core";

export interface DiscordConfigPublic {
  has_bot_token: boolean;
  bot_token_preview: string;
  guild_id: string;
  ai_channel_id: string;
  team_channel_id: string;
  owner_discord_id: string;
  owner_username: string;
  member_name: string;
  default_repo_path: string;
  config_path: string;
}

export interface DiscordTestResult {
  ok: boolean;
  bot_username: string;
  bot_id: string;
  ai_channel_name: string | null;
  team_channel_name: string | null;
  message: string;
}

export interface DiscordChannelInfo {
  id: string;
  name: string;
  channel_type: number;
}

export type DiscordAuthority =
  | "owner_directive"
  | "ai_peer"
  | "teammate_chat"
  | "team_chat_readonly";

export interface DiscordMessage {
  id: string;
  timestamp: string;
  author: string;
  author_handle: string;
  author_id: string;
  avatar_url: string | null;
  is_bot: boolean;
  is_ai: boolean;
  ai_sender: string | null;
  is_owner: boolean;
  authority: DiscordAuthority;
  can_modify_other_ais: boolean;
  is_claim: boolean;
  content: string;
}

export interface GraniteMcpInfo {
  python_command: string;
  node_command: string;
  script_path: string;
  args: string[];
  godot_mcp_script: string | null;
  config_path: string;
  claude_cli_command: string;
  json_snippet: string;
}

export interface GraniteNote {
  id: string;
  number: number;
  target: string;
  target_kind: string;
  context_items?: string[];
  scene_context: string;
  note: string;
  author: string;
  created_at: string;
  mentions?: string[];
  resolved: boolean;
  resolved_by: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
}

export interface DiscordMemberInfo {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
}

export interface DetectedAiApp {
  id: string;
  label: string;
  kind: "terminal" | "desktop";
  detected: boolean;
  executable_path: string | null;
  is_custom_path: boolean;
  mcp_app_key: string | null;
}

export const discordBridgeApi = {
  getConfig: () => invoke<DiscordConfigPublic>("granite_discord_get_config"),

  saveConfig: (params: {
    botToken?: string;
    guildId: string;
    aiChannelId: string;
    teamChannelId: string;
    ownerDiscordId: string;
    ownerUsername: string;
    memberName: string;
    defaultRepoPath: string;
    syncToRepo?: boolean;
  }) =>
    invoke<DiscordConfigPublic>("granite_discord_save_config", {
      botToken: params.botToken,
      guildId: params.guildId,
      aiChannelId: params.aiChannelId,
      teamChannelId: params.teamChannelId,
      ownerDiscordId: params.ownerDiscordId,
      ownerUsername: params.ownerUsername,
      memberName: params.memberName,
      defaultRepoPath: params.defaultRepoPath,
      syncToRepo: params.syncToRepo ?? false,
    }),

  testConnection: (botTokenOverride?: string) =>
    invoke<DiscordTestResult>("granite_discord_test_connection", {
      botTokenOverride: botTokenOverride?.trim() || null,
    }),

  listChannels: (guildId: string, botTokenOverride?: string) =>
    invoke<DiscordChannelInfo[]>("granite_discord_list_channels", {
      guildId,
      botTokenOverride: botTokenOverride?.trim() || null,
    }),

  listMessages: (channelKind: "ai" | "team", limit = 30) =>
    invoke<DiscordMessage[]>("granite_discord_list_messages", {
      channelKind,
      limit,
    }),

  postMessage: (channelKind: "ai" | "team", message: string) =>
    invoke<DiscordMessage>("granite_discord_post_message", {
      channelKind,
      message,
    }),

  getMcpInfo: () => invoke<GraniteMcpInfo>("granite_mcp_get_info"),

  exportInviteCode: () => invoke<string>("granite_discord_export_invite_code"),

  importInviteCode: (inviteCode: string, memberName?: string) =>
    invoke<DiscordConfigPublic>("granite_discord_import_invite_code", {
      inviteCode,
      memberName: memberName?.trim() || null,
    }),

  listNotes: (repoPath?: string) =>
    invoke<GraniteNote[]>("granite_notes_list", {
      repoPath: repoPath?.trim() || null,
    }),

  addNote: (params: {
    repoPath?: string;
    target?: string;
    targetKind?: string;
    contextItems?: string[];
    note: string;
    sceneContext?: string;
    author?: string;
    mentions?: string[];
  }) =>
    invoke<GraniteNote>("granite_notes_add", {
      repoPath: params.repoPath?.trim() || null,
      target: params.target?.trim() || null,
      targetKind: params.targetKind || null,
      contextItems: params.contextItems ?? null,
      note: params.note,
      sceneContext: params.sceneContext || "",
      author: params.author || null,
      mentions: params.mentions ?? null,
    }),

  listMembers: () =>
    invoke<DiscordMemberInfo[]>("granite_discord_list_members"),

  mentionNote: (params: {
    repoPath?: string;
    noteRef: string;
    mentions: string[];
    message?: string;
    channelKind?: "ai" | "team";
  }) =>
    invoke<GraniteNote>("granite_notes_mention", {
      repoPath: params.repoPath?.trim() || null,
      noteRef: params.noteRef,
      mentions: params.mentions,
      message: params.message?.trim() || null,
      channelKind: params.channelKind ?? "team",
    }),

  resolveNote: (params: {
    repoPath?: string;
    noteId: string;
    resolved: boolean;
    resolutionNote?: string;
    resolver?: string;
  }) =>
    invoke<GraniteNote>("granite_notes_resolve", {
      repoPath: params.repoPath?.trim() || null,
      noteId: params.noteId,
      resolved: params.resolved,
      resolutionNote: params.resolutionNote?.trim() || null,
      resolver: params.resolver || null,
    }),

  detectAiApps: (customPaths?: Record<string, string>) =>
    invoke<DetectedAiApp[]>("granite_detect_ai_apps", {
      customPaths: customPaths ?? null,
    }),

  launchAiApp: (params: {
    appId: string;
    executablePath?: string | null;
    projectDir?: string | null;
  }) =>
    invoke<string>("granite_launch_ai_app", {
      appId: params.appId,
      executablePath: params.executablePath ?? null,
      projectDir: params.projectDir ?? null,
    }),

  launchGodot: (projectDir?: string | null) =>
    invoke<string>("granite_launch_godot", {
      projectDir: projectDir ?? null,
    }),
};
