import { useCallback, useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import {
  Activity,
  AtSign,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Crown,
  ExternalLink,
  FolderOpen,
  Gamepad2,
  GitBranch,
  GitCommit,
  GitPullRequest,
  Hash,
  Link2,
  Loader2,
  Lock,
  MessageSquare,
  Play,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  StickyNote,
  Terminal,
  Users,
  X,
} from "lucide-react";
import {
  discordBridgeApi,
  type DetectedAiApp,
  type DiscordChannelInfo,
  type DiscordConfigPublic,
  type DiscordMemberInfo,
  type DiscordMessage,
  type GraniteMcpInfo,
  type GraniteNote,
} from "@/lib/api/discordBridge";
import { useGraniteAccount } from "@/components/granite/GraniteAccountBadge";
import {
  githubTeamApi,
  type GithubRepoSummary,
} from "@/lib/api/githubTeam";
import { settingsApi } from "@/lib/api/settings";
import { mcpApi } from "@/lib/api/mcp";
import type { McpApps, McpServersMap } from "@/types";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { PageTabs } from "@/components/ui/page-tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

type HubTab = "chat" | "notes" | "github" | "mcp" | "setup";

const LAST_REPO_KEY = "granite:git:lastRepo";
const CUSTOM_AI_PATHS_KEY = "granite:ai:customPaths";

function loadCustomAiPaths(): Record<string, string> {
  try {
    const raw = localStorage.getItem(CUSTOM_AI_PATHS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function DiscordHubPanel() {
  const { account } = useGraniteAccount();
  const isOwner = Boolean(account?.is_owner);
  const [tab, setTab] = useState<HubTab>("mcp");

  // Detected AI apps + user-selected custom paths
  const [customAiPaths, setCustomAiPaths] = useState<Record<string, string>>(loadCustomAiPaths);
  const [detectedApps, setDetectedApps] = useState<DetectedAiApp[]>([]);
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [showManualMcp, setShowManualMcp] = useState(false);

  // Discord server members & inline note mentioning
  const [members, setMembers] = useState<DiscordMemberInfo[]>([]);
  const [mentioningNoteId, setMentioningNoteId] = useState<string | null>(null);
  const [mentionTargetInput, setMentionTargetInput] = useState("");
  const [mentionExtraMsg, setMentionExtraMsg] = useState("");
  const [mentionChannel, setMentionChannel] = useState<"team" | "ai">("team");

  // GitHub live summary (PRs, commits, branches, issues)
  const [ghSummary, setGhSummary] = useState<GithubRepoSummary | null>(null);
  const [loadingGh, setLoadingGh] = useState(false);
  const [config, setConfig] = useState<DiscordConfigPublic | null>(null);
  const [mcpInfo, setMcpInfo] = useState<GraniteMcpInfo | null>(null);
  const [mcpInstalled, setMcpInstalled] = useState(false);

  // Granite Notes state
  const [notes, setNotes] = useState<GraniteNote[]>([]);
  const [noteTarget, setNoteTarget] = useState("");
  const [noteText, setNoteText] = useState("");
  const [showResolvedNotes, setShowResolvedNotes] = useState(false);

  // Setup form
  const [botTokenInput, setBotTokenInput] = useState("");
  const [guildId, setGuildId] = useState("");
  const [aiChannelId, setAiChannelId] = useState("");
  const [teamChannelId, setTeamChannelId] = useState("");
  const [ownerDiscordId, setOwnerDiscordId] = useState("");
  const [ownerUsername, setOwnerUsername] = useState("");
  const [memberName, setMemberName] = useState("");
  const [defaultRepoPath, setDefaultRepoPath] = useState("");
  const [syncToRepo, setSyncToRepo] = useState(true);
  const [channels, setChannels] = useState<DiscordChannelInfo[]>([]);

  // Live chats
  const [aiMessages, setAiMessages] = useState<DiscordMessage[]>([]);
  const [teamMessages, setTeamMessages] = useState<DiscordMessage[]>([]);
  const [aiInput, setAiInput] = useState("");
  const [teamInput, setTeamInput] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [loadingChats, setLoadingChats] = useState(false);

  const [busy, setBusy] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [inviteCodeInput, setInviteCodeInput] = useState("");

  const isConnected = Boolean(
    config?.has_bot_token && config?.ai_channel_id?.trim(),
  );

  const loadAll = useCallback(async () => {
    const [cfg, info, servers] = await Promise.all([
      discordBridgeApi.getConfig().catch(() => null),
      discordBridgeApi.getMcpInfo().catch(() => null),
      mcpApi.getAllServers().catch(() => ({})),
    ]);
    if (cfg) {
      setConfig(cfg);
      setGuildId(cfg.guild_id);
      setAiChannelId(cfg.ai_channel_id);
      setTeamChannelId(cfg.team_channel_id);
      setOwnerDiscordId(cfg.owner_discord_id);
      setOwnerUsername(cfg.owner_username);
      setMemberName(cfg.member_name);
      setDefaultRepoPath(cfg.default_repo_path);
      if (!cfg.has_bot_token || !cfg.ai_channel_id) {
        setTab("setup");
      }
    }
    if (info) setMcpInfo(info);
    setMcpInstalled(Boolean(servers && "granite" in servers));
  }, []);

  const refreshMessages = useCallback(async () => {
    if (!config?.has_bot_token || !config?.ai_channel_id) return;
    setLoadingChats(true);
    try {
      const [ai, team] = await Promise.all([
        discordBridgeApi.listMessages("ai", 40).catch(() => []),
        config.team_channel_id
          ? discordBridgeApi.listMessages("team", 30).catch(() => [])
          : Promise.resolve([]),
      ]);
      setAiMessages(ai);
      setTeamMessages(team);
    } finally {
      setLoadingChats(false);
    }
  }, [config?.has_bot_token, config?.ai_channel_id, config?.team_channel_id]);

  const effectiveNotesRepo =
    defaultRepoPath.trim() || localStorage.getItem(LAST_REPO_KEY) || "";

  const refreshNotes = useCallback(async () => {
    const repo =
      defaultRepoPath.trim() || localStorage.getItem(LAST_REPO_KEY) || "";
    const list = await discordBridgeApi
      .listNotes(repo || undefined)
      .catch(() => []);
    setNotes(list);
  }, [defaultRepoPath]);

  const handleAddNote = async () => {
    if (!noteText.trim()) return;
    setBusy("Adding note & posting to Discord…");
    try {
      const ctxItems = noteTarget
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      await discordBridgeApi.addNote({
        repoPath: effectiveNotesRepo,
        target: ctxItems.length > 0 ? ctxItems.join(", ") : "General",
        targetKind: ctxItems.length > 0 ? "asset" : "general",
        contextItems: ctxItems,
        note: noteText.trim(),
        author: account?.login || memberName || undefined,
      });
      setNoteTarget("");
      setNoteText("");
      await refreshNotes();
      toast.success("Note added & shared with AIs and team!");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleToggleResolveNote = async (n: GraniteNote) => {
    setBusy(n.resolved ? "Reopening note…" : "Marking note resolved…");
    try {
      await discordBridgeApi.resolveNote({
        repoPath: effectiveNotesRepo,
        noteId: n.id,
        resolved: !n.resolved,
        resolutionNote: !n.resolved ? "Resolved in Granite" : undefined,
        resolver: account?.login || memberName || undefined,
      });
      await refreshNotes();
      toast.success(n.resolved ? "Note reopened." : "Note marked resolved!");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    void refreshNotes();
    if (tab !== "notes" && tab !== "mcp") return;
    const id = window.setInterval(() => {
      void refreshNotes();
    }, 5000);
    return () => window.clearInterval(id);
  }, [refreshNotes, tab]);

  useEffect(() => {
    if (isConnected) {
      void refreshMessages();
    }
  }, [isConnected, refreshMessages]);

  useEffect(() => {
    if (!isConnected || !autoRefresh || (tab !== "chat" && tab !== "mcp")) return;
    const id = window.setInterval(() => {
      void refreshMessages();
    }, 8000);
    return () => window.clearInterval(id);
  }, [isConnected, autoRefresh, tab, refreshMessages]);

  const handleSaveConfig = async () => {
    setBusy("Saving Discord configuration…");
    try {
      const saved = await discordBridgeApi.saveConfig({
        botToken: botTokenInput.trim() || undefined,
        guildId,
        aiChannelId,
        teamChannelId,
        ownerDiscordId,
        ownerUsername,
        memberName,
        defaultRepoPath,
        syncToRepo,
      });
      setConfig(saved);
      setBotTokenInput("");
      toast.success("Discord config saved.");
      if (saved.has_bot_token && saved.ai_channel_id) {
        setTab("chat");
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleTestConnection = async () => {
    setBusy("Testing Discord bot connection…");
    try {
      const res = await discordBridgeApi.testConnection(botTokenInput);
      const parts = [res.message];
      if (res.ai_channel_name) parts.push(`AI: ${res.ai_channel_name}`);
      if (res.team_channel_name) parts.push(`Team: ${res.team_channel_name}`);
      toast.success(parts.join(" · "));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleLoadChannels = async () => {
    if (!guildId.trim()) {
      toast.error("Enter your Discord Server (Guild) ID first.");
      return;
    }
    setBusy("Loading Discord channels…");
    try {
      const list = await discordBridgeApi.listChannels(guildId, botTokenInput);
      setChannels(list);
      toast.success(`Loaded ${list.length} text channel(s).`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const refreshMembers = useCallback(async () => {
    try {
      const list = await discordBridgeApi.listMembers();
      setMembers(list);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (isConnected) {
      void refreshMembers();
    }
  }, [isConnected, refreshMembers]);

  const resolveMentionToken = useCallback(
    (token: string): string => {
      const clean = token.trim().replace(/^@/, "");
      if (!clean) return "";
      if (/^\d{15,22}$/.test(clean) || /^<@!?\d+>$/.test(token.trim())) {
        return token.trim();
      }
      const lower = clean.toLowerCase();
      const hit = members.find(
        (m) =>
          m.username.toLowerCase() === lower ||
          m.display_name.toLowerCase() === lower ||
          m.username.toLowerCase().includes(lower) ||
          m.display_name.toLowerCase().includes(lower),
      );
      return hit ? hit.id : `@${clean}`;
    },
    [members],
  );

  const handleMentionNote = async (
    note: GraniteNote,
    rawMentions: string[],
    extraMessage?: string,
    channel: "team" | "ai" = mentionChannel,
  ) => {
    const resolved = rawMentions
      .map((m) => resolveMentionToken(m))
      .filter(Boolean);
    if (resolved.length === 0) {
      toast.error("Pick a teammate or type @name / Discord ID to mention.");
      return;
    }
    setBusy(`Pinging Note #${note.number} in Discord…`);
    try {
      await discordBridgeApi.mentionNote({
        repoPath: effectiveNotesRepo || undefined,
        noteRef: String(note.number || note.id),
        mentions: resolved,
        message: extraMessage,
        channelKind: channel,
      });
      toast.success(`Mentioned Note #${note.number} in Discord!`);
      setMentioningNoteId(null);
      setMentionTargetInput("");
      setMentionExtraMsg("");
      await Promise.all([refreshNotes(), refreshMessages()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const refreshGithub = useCallback(async () => {
    setLoadingGh(true);
    try {
      const repoName = account?.game_repo || "brizzad/our-game";
      const summary = await githubTeamApi.repoSummary(repoName);
      setGhSummary(summary);
    } catch {
      // ignore if not signed in
    } finally {
      setLoadingGh(false);
    }
  }, [account?.game_repo]);

  useEffect(() => {
    if (tab === "github" || tab === "mcp") {
      void refreshGithub();
    }
  }, [tab, refreshGithub]);

  const formatGithubForDiscord = (
    summary: GithubRepoSummary,
    kind: "prs" | "commits" | "branches" | "issues" | "github",
  ): string => {
    if (kind === "prs") {
      if (summary.pull_requests.length === 0) {
        return `**Open Pull Requests (\`${summary.repo}\`):** None right now.`;
      }
      return [
        `**Open Pull Requests (\`${summary.repo}\` — ${summary.pull_requests.length}):**`,
        ...summary.pull_requests
          .slice(0, 10)
          .map(
            (p) =>
              `- **#${p.number}**${p.draft ? " `[DRAFT]`" : ""} ${p.title} (\`${p.head_branch}\` by @${p.author}) — <${p.html_url}>`,
          ),
      ].join("\n");
    }
    if (kind === "commits") {
      return [
        `**Latest Commits on \`${summary.repo}\`:**`,
        ...summary.commits
          .slice(0, 8)
          .map((c) => `- \`${c.sha}\` ${c.message} — *@${c.author}*`),
      ].join("\n");
    }
    if (kind === "branches") {
      return `**Active Branches (\`${summary.repo}\` — ${summary.branches.length}):**\n${summary.branches.map((b) => `\`${b.name}\``).join(", ")}`;
    }
    if (kind === "issues") {
      if (summary.issues.length === 0) {
        return `**Open Issues (\`${summary.repo}\`):** None right now.`;
      }
      return [
        `**Open Issues (\`${summary.repo}\` — ${summary.issues.length}):**`,
        ...summary.issues
          .slice(0, 10)
          .map((i) => `- **#${i.number}** ${i.title} (by @${i.author}) — <${i.html_url}>`),
      ].join("\n");
    }
    return [
      `**GitHub Overview — \`${summary.repo}\`** (<${summary.html_url}>)`,
      `• **Open PRs:** ${summary.pull_requests.length} | **Open Issues:** ${summary.issues.length} | **Branches:** ${summary.branches.length}`,
      ...summary.pull_requests
        .slice(0, 4)
        .map((p) => `- PR **#${p.number}** ${p.title} (\`${p.head_branch}\` by @${p.author})`),
      ...summary.commits
        .slice(0, 4)
        .map((c) => `- \`${c.sha}\` ${c.message} (*@${c.author}*)`),
    ].join("\n");
  };

  const handleShareGithubToDiscord = async (
    kind: "prs" | "commits" | "branches" | "issues" | "github",
    channel: "team" | "ai" = "team",
  ) => {
    setBusy(`Posting GitHub ${kind} to Discord…`);
    try {
      const repoName = account?.game_repo || "brizzad/our-game";
      const summary = await githubTeamApi.repoSummary(repoName);
      setGhSummary(summary);
      const formatted = formatGithubForDiscord(summary, kind);
      await discordBridgeApi.postMessage(channel, formatted);
      toast.success(`Posted GitHub ${kind} to Discord!`);
      await refreshMessages();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleSendMessage = async (kind: "ai" | "team") => {
    const text = (kind === "ai" ? aiInput : teamInput).trim();
    if (!text) return;

    // Support `/prs`, `/commits`, `/branches`, `/issues`, `/github` directly in chat!
    const ghCmd = text.match(/^[!/](prs|pr|commits|branches|issues|github|gh)\b/i);
    if (ghCmd) {
      const raw = ghCmd[1].toLowerCase();
      const mapped: "prs" | "commits" | "branches" | "issues" | "github" =
        raw === "pr" ? "prs" : raw === "gh" ? "github" : (raw as any);
      if (kind === "ai") setAiInput("");
      else setTeamInput("");
      await handleShareGithubToDiscord(mapped, kind);
      return;
    }

    // Support `/note 5 @friend optional message` directly in chat!
    const noteCmd = text.match(/^\/note\s+#?(\d+)\s*(.*)$/i);
    if (noteCmd) {
      const noteNum = noteCmd[1];
      const rest = (noteCmd[2] ?? "").trim();
      const rawMentions: string[] = [];
      const extraWords: string[] = [];
      for (const tok of rest.split(/\s+/).filter(Boolean)) {
        if (tok.startsWith("@") || /^<@!?\d+>$/.test(tok)) {
          rawMentions.push(resolveMentionToken(tok));
        } else {
          extraWords.push(tok);
        }
      }
      setBusy(`Sharing Note #${noteNum} to Discord…`);
      try {
        await discordBridgeApi.mentionNote({
          repoPath: effectiveNotesRepo || undefined,
          noteRef: noteNum,
          mentions: rawMentions,
          message: extraWords.join(" ") || undefined,
          channelKind: kind,
        });
        if (kind === "ai") setAiInput("");
        else setTeamInput("");
        toast.success(`Posted Note #${noteNum} to Discord!`);
        await Promise.all([refreshNotes(), refreshMessages()]);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(null);
      }
      return;
    }

    setBusy(kind === "ai" ? "Posting to #ai-chat…" : "Posting to #team-chat…");
    try {
      await discordBridgeApi.postMessage(kind, text);
      if (kind === "ai") setAiInput("");
      else setTeamInput("");
      await refreshMessages();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleCopyTeamInviteCode = async () => {
    setBusy("Generating Team Invite Code…");
    try {
      const code = await discordBridgeApi.exportInviteCode();
      await navigator.clipboard.writeText(code);
      toast.success(
        "Copied Team Invite Code! Send this privately to teammates — 1 paste links Discord + all MCPs.",
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleImportTeamInviteCode = async () => {
    if (!inviteCodeInput.trim()) return;
    setBusy("Linking Discord team channels…");
    try {
      const saved = await discordBridgeApi.importInviteCode(
        inviteCodeInput.trim(),
        account?.login || memberName || undefined,
      );
      setConfig(saved);
      setGuildId(saved.guild_id);
      setAiChannelId(saved.ai_channel_id);
      setTeamChannelId(saved.team_channel_id);
      setOwnerDiscordId(saved.owner_discord_id);
      setOwnerUsername(saved.owner_username);
      setInviteCodeInput("");
      toast.success(
        "Discord linked! Click any AI app on the Launch AI tab to open it connected to Granite.",
      );
      setTab("mcp");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const refreshDetectedApps = useCallback(async (pathsOverride?: Record<string, string>) => {
    try {
      const list = await discordBridgeApi.detectAiApps(pathsOverride ?? customAiPaths);
      setDetectedApps(list);
    } catch {
      // ignore
    }
  }, [customAiPaths]);

  useEffect(() => {
    void refreshDetectedApps();
  }, [refreshDetectedApps]);

  const handlePickAiPath = async (app: DetectedAiApp) => {
    try {
      const picked = await openDialog({
        directory: false,
        multiple: false,
        title: `Select ${app.label} executable`,
      });
      if (typeof picked === "string" && picked.trim()) {
        const next = { ...customAiPaths, [app.id]: picked.trim() };
        setCustomAiPaths(next);
        localStorage.setItem(CUSTOM_AI_PATHS_KEY, JSON.stringify(next));
        toast.success(`Saved custom path for ${app.label}`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const handleClearAiPath = async (app: DetectedAiApp) => {
    const next = { ...customAiPaths };
    delete next[app.id];
    setCustomAiPaths(next);
    localStorage.setItem(CUSTOM_AI_PATHS_KEY, JSON.stringify(next));
    toast.info(`Reset ${app.label} to auto-detect`);
  };

  const handleLaunchAi = async (app: DetectedAiApp) => {
    if (!app.detected || !app.executable_path) {
      await handlePickAiPath(app);
      return;
    }
    setLaunchingId(app.id);
    try {
      // Connect Granite + Godot MCP ONLY for this specific AI (preserving any existing apps)
      if (mcpInfo && app.mcp_app_key) {
        const existingServers: McpServersMap = await mcpApi
          .getAllServers()
          .catch((): McpServersMap => ({}));
        const key = app.mcp_app_key as keyof McpApps;
        const baseApps = (existing?: McpApps): McpApps => ({
          claude: existing?.claude ?? false,
          "claude-desktop": existing?.["claude-desktop"] ?? false,
          codex: existing?.codex ?? false,
          gemini: existing?.gemini ?? false,
          opencode: existing?.opencode ?? false,
          openclaw: existing?.openclaw ?? false,
          hermes: existing?.hermes ?? false,
          agy: existing?.agy ?? false,
          [key]: true,
        });

        await mcpApi.upsertUnifiedServer({
          id: "granite",
          name: "Granite Team AI Mesh",
          description: "Discord #ai-chat, Godot Notes, area claims, and Git/LFS status.",
          tags: ["granite", "discord", "team"],
          apps: baseApps(existingServers.granite?.apps),
          server: {
            type: "stdio",
            command: mcpInfo.python_command,
            args: mcpInfo.args,
          },
        });

        if (mcpInfo.godot_mcp_script) {
          await mcpApi.upsertUnifiedServer({
            id: "godot",
            name: "Godot Engine MCP (Granite Edition)",
            description: "Granite-guarded Godot 4 MCP with Notes & LFS lock checks.",
            tags: ["godot", "granite", "gamedev"],
            apps: baseApps(existingServers.godot?.apps),
            server: {
              type: "stdio",
              command: "node",
              args: [mcpInfo.godot_mcp_script],
            },
          });
        }
        await mcpApi.resyncToApps().catch(() => undefined);
        setMcpInstalled(true);
      }

      const msg = await discordBridgeApi.launchAiApp({
        appId: app.id,
        executablePath: app.executable_path,
        projectDir: effectiveNotesRepo || undefined,
      });
      toast.success(msg);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setLaunchingId(null);
    }
  };

  const handleLaunchGodot = async () => {
    try {
      const msg = await discordBridgeApi.launchGodot(effectiveNotesRepo || undefined);
      toast.success(msg);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      toast.success("Copied to clipboard.");
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      toast.error("Could not copy to clipboard.");
    }
  };

  const pickRepoFolder = async () => {
    try {
      const dir = await openDialog({
        directory: true,
        multiple: false,
        title: "Select default project folder",
      });
      if (typeof dir === "string" && dir.trim()) {
        const clean = dir.trim();
        setDefaultRepoPath(clean);
        localStorage.setItem(LAST_REPO_KEY, clean);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <AppPageHeader
        icon={<Link2 className="h-5 w-5" strokeWidth={1.5} />}
        title="Discord & AI Link"
        subtitle="Shared Discord #ai-chat & #team-chat with Owner-Only AI Directives + Unified Granite MCP"
        actions={
          <div className="flex items-center gap-2">
            {isConnected ? (
              <Badge className="gap-1 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30">
                <CheckCircle2 className="h-3 w-3" />
                Discord Linked
              </Badge>
            ) : (
              <Badge variant="outline" className="text-amber-500 border-amber-500/40">
                Not Linked
              </Badge>
            )}
            {mcpInstalled && (
              <Badge className="gap-1 bg-primary/15 text-primary border border-primary/30">
                <Plug className="h-3 w-3" />
                MCP Ready
              </Badge>
            )}
          </div>
        }
      />

      <div className="shrink-0 border-b border-border px-6 pt-1">
        <PageTabs
          size="sm"
          aria-label="Discord Hub sections"
          idPrefix="granite-discord"
          controls="main-content"
          value={tab}
          onValueChange={(v) => setTab(v as HubTab)}
          items={[
            { value: "mcp", label: "Launch AI" },
            { value: "chat", label: "Live Activity & Chat" },
            {
              value: "notes",
              label: `Godot Notes (${notes.filter((n) => !n.resolved).length})`,
            },
            {
              value: "github",
              label: `GitHub${ghSummary ? ` (${ghSummary.pull_requests.length} PRs)` : ""}`,
            },
            {
              value: "setup",
              label: isOwner ? "Discord Config (Owner)" : "Team Discord",
            },
          ]}
        />
      </div>

      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable px-6 py-5"
      >
        {busy && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-border bg-subtle/60 px-3.5 py-2 text-xs text-fg-1">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
            <span>{busy}</span>
          </div>
        )}

        {/* ─── TAB 1: LIVE CHANNELS (AI CHAT + TEAM GROUP CHAT) ────────────── */}
        {tab === "chat" && (
          <div className="space-y-4 pb-8">
            {!isConnected ? (
              <div className="rounded-xl border border-dashed border-border p-10 text-center space-y-3">
                <MessageSquare className="mx-auto h-8 w-8 text-fg-3" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-fg-1">
                    Connect your Discord server to link everyone&apos;s AIs
                  </p>
                  <p className="text-xs text-fg-3 max-w-md mx-auto">
                    Add your Discord Bot Token, `#ai-chat` channel, `#team-chat` channel, and your Owner Discord User ID so only you can broadcast live plan changes to teammates&apos; AIs.
                  </p>
                </div>
                <Button size="sm" onClick={() => setTab("setup")}>
                  Open Discord Setup
                </Button>
              </div>
            ) : (
              <>
                {/* Owner Authorization Banner & Controls */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-4 py-3 text-xs">
                  <div className="flex items-center gap-2 text-fg-1">
                    <ShieldCheck className="h-4 w-4 text-amber-500 shrink-0" />
                    <span>
                      <strong>Owner-Only AI Control:</strong> Type directly in Discord{" "}
                      <span className="font-mono">#ai-chat</span> to redirect every teammate&apos;s AI.{" "}
                      {config?.owner_discord_id ? (
                        <span className="text-fg-3">
                          Authorized Owner ID:{" "}
                          <code className="font-mono text-fg-1">
                            {config.owner_discord_id}
                          </code>
                          {config.owner_username ? ` (@${config.owner_username})` : ""}
                        </span>
                      ) : (
                        <span className="text-amber-600 dark:text-amber-400">
                          Set your Owner Discord User ID in Setup to enable directives.
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-1.5 text-fg-2 cursor-pointer">
                      <Switch
                        checked={autoRefresh}
                        onCheckedChange={setAutoRefresh}
                      />
                      <span>Auto-sync</span>
                    </label>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={loadingChats}
                      onClick={() => void refreshMessages()}
                      className="h-7 gap-1 px-2.5 text-xs"
                    >
                      <RefreshCw
                        className={cn("h-3 w-3", loadingChats && "animate-spin")}
                      />
                      Refresh
                    </Button>
                  </div>
                </div>

                {/* Dual Channel Split View */}
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {/* AI Channel */}
                  <div className="flex flex-col rounded-xl border border-border bg-surface overflow-hidden">
                    <div className="flex items-center justify-between border-b border-border px-4 py-3">
                      <div className="flex items-center gap-2">
                        <Bot className="h-4 w-4 text-primary" />
                        <div>
                          <h3 className="text-sm font-semibold text-fg-1">
                            AI Channel (#ai-chat)
                          </h3>
                          <p className="text-[11px] text-fg-3">
                            AIs coordinate here · Owner messages override plans
                          </p>
                        </div>
                      </div>
                      <Badge variant="outline" className="text-[10px]">
                        {aiMessages.length} msgs
                      </Badge>
                    </div>

                    <div className="h-96 overflow-y-auto space-y-2 p-3 bg-subtle/20">
                      {aiMessages.length === 0 ? (
                        <p className="text-xs text-fg-3 text-center py-10">
                          No messages in #ai-chat yet.
                        </p>
                      ) : (
                        aiMessages.map((m) => (
                          <div
                            key={m.id}
                            className={cn(
                              "rounded-lg border px-3 py-2 text-xs space-y-1",
                              m.authority === "owner_directive"
                                ? "border-amber-500/40 bg-amber-500/10"
                                : m.is_claim
                                  ? "border-emerald-500/30 bg-emerald-500/[0.06]"
                                  : "border-border/70 bg-surface",
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {m.authority === "owner_directive" ? (
                                  <Badge className="gap-1 bg-amber-500/20 text-amber-600 dark:text-amber-400 border border-amber-500/40 text-[10px] px-1.5 py-0">
                                    <Crown className="h-2.5 w-2.5" />
                                    Owner Directive
                                  </Badge>
                                ) : m.is_ai ? (
                                  <Badge className="gap-1 bg-primary/15 text-primary border border-primary/30 text-[10px] px-1.5 py-0">
                                    <Bot className="h-2.5 w-2.5" />
                                    {m.is_claim ? "Claim" : "AI"}
                                  </Badge>
                                ) : (
                                  <Badge
                                    variant="outline"
                                    className="gap-1 text-[10px] px-1.5 py-0 text-fg-3"
                                  >
                                    <Lock className="h-2.5 w-2.5" />
                                    Read-Only
                                  </Badge>
                                )}
                                <span className="font-semibold text-fg-1">
                                  {m.ai_sender || m.author}
                                </span>
                              </div>
                              <span className="text-[10px] text-fg-3 shrink-0">
                                {new Date(m.timestamp).toLocaleTimeString()}
                              </span>
                            </div>
                            <p className="text-fg-2 whitespace-pre-wrap break-words">
                              {m.content}
                            </p>
                          </div>
                        ))
                      )}
                    </div>

                    <div className="flex gap-2 border-t border-border p-3">
                      <Input
                        placeholder="Post a coordination note to #ai-chat..."
                        value={aiInput}
                        onChange={(e) => setAiInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            void handleSendMessage("ai");
                          }
                        }}
                        className="text-xs"
                      />
                      <Button
                        type="button"
                        size="sm"
                        disabled={Boolean(busy) || !aiInput.trim()}
                        onClick={() => void handleSendMessage("ai")}
                        className="gap-1 shrink-0"
                      >
                        <Send className="h-3.5 w-3.5" />
                        Send
                      </Button>
                    </div>
                  </div>

                  {/* Team Group Chat */}
                  <div className="flex flex-col rounded-xl border border-border bg-surface overflow-hidden">
                    <div className="flex items-center justify-between border-b border-border px-4 py-3">
                      <div className="flex items-center gap-2">
                        <Users className="h-4 w-4 text-primary" />
                        <div>
                          <h3 className="text-sm font-semibold text-fg-1">
                            Team Group Chat (#team-chat)
                          </h3>
                          <p className="text-[11px] text-fg-3">
                            Human team chat alongside the AI channel
                          </p>
                        </div>
                      </div>
                      <Badge variant="outline" className="text-[10px]">
                        {teamMessages.length} msgs
                      </Badge>
                    </div>

                    {!config?.team_channel_id ? (
                      <div className="flex flex-1 flex-col items-center justify-center p-8 text-center space-y-2 h-96">
                        <Hash className="h-6 w-6 text-fg-3" />
                        <p className="text-xs text-fg-3 max-w-xs">
                          No #team-chat channel linked yet. Add your Team Channel ID in Discord Setup to see team chat here too.
                        </p>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setTab("setup")}
                        >
                          Configure Team Channel
                        </Button>
                      </div>
                    ) : (
                      <>
                        <div className="h-96 overflow-y-auto space-y-2 p-3 bg-subtle/20">
                          {teamMessages.length === 0 ? (
                            <p className="text-xs text-fg-3 text-center py-10">
                              No messages in #team-chat yet.
                            </p>
                          ) : (
                            teamMessages.map((m) => (
                              <div
                                key={m.id}
                                className="rounded-lg border border-border/70 bg-surface px-3 py-2 text-xs space-y-1"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-semibold text-fg-1">
                                    {m.author}
                                  </span>
                                  <span className="text-[10px] text-fg-3 shrink-0">
                                    {new Date(m.timestamp).toLocaleTimeString()}
                                  </span>
                                </div>
                                <p className="text-fg-2 whitespace-pre-wrap break-words">
                                  {m.content}
                                </p>
                              </div>
                            ))
                          )}
                        </div>

                        <div className="flex gap-2 border-t border-border p-3">
                          <Input
                            placeholder="Message your team in #team-chat..."
                            value={teamInput}
                            onChange={(e) => setTeamInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.shiftKey) {
                                e.preventDefault();
                                void handleSendMessage("team");
                              }
                            }}
                            className="text-xs"
                          />
                          <Button
                            type="button"
                            size="sm"
                            disabled={Boolean(busy) || !teamInput.trim()}
                            onClick={() => void handleSendMessage("team")}
                            className="gap-1 shrink-0"
                          >
                            <Send className="h-3.5 w-3.5" />
                            Send
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* ─── TAB 1.5: GODOT & GRANITE NOTES CHANNEL ─────────────────────── */}
        {tab === "notes" && (
          <div className="max-w-3xl space-y-5 pb-8">
            <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <StickyNote className="h-4 w-4 text-primary" />
                  <div>
                    <h3 className="text-sm font-semibold text-fg-1">
                      Godot &amp; Asset Notes Channel
                    </h3>
                    <p className="text-xs text-fg-3">
                      Right-click any model, scene, node, or script in Godot →{" "}
                      <strong>Send Note to Granite...</strong>. Both AIs and humans see these and can mark them resolved.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-1.5 text-xs text-fg-2 cursor-pointer">
                    <Switch
                      checked={showResolvedNotes}
                      onCheckedChange={setShowResolvedNotes}
                    />
                    <span>Show resolved</span>
                  </label>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void refreshNotes()}
                    className="h-7 gap-1 px-2.5 text-xs"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Refresh
                  </Button>
                </div>
              </div>

              {/* Quick Add Note (General or with comma-separated context objects) */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1.5fr_auto]">
                <Input
                  placeholder="Context objects (optional — blank = General Note)"
                  value={noteTarget}
                  onChange={(e) => setNoteTarget(e.target.value)}
                  className="text-xs font-mono"
                />
                <Input
                  placeholder="Note (e.g. Model is not yet rigged, or general todo)"
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleAddNote();
                  }}
                  className="text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={Boolean(busy) || !noteText.trim()}
                  onClick={() => void handleAddNote()}
                  className="gap-1 shrink-0"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Note
                </Button>
              </div>
            </div>

            {!effectiveNotesRepo ? (
              <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-fg-3">
                Set your Default Project Folder in Discord Setup (or open a project on Home) to view and resolve Godot notes.
              </div>
            ) : (
              <div className="space-y-2.5">
                {notes
                  .filter((n) => (showResolvedNotes ? true : !n.resolved))
                  .map((n) => (
                    <div
                      key={n.id}
                      className={cn(
                        "rounded-xl border p-4 text-xs space-y-2",
                        n.resolved
                          ? "border-border/60 bg-subtle/30 opacity-75"
                          : "border-border bg-surface",
                      )}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <Badge
                              variant="outline"
                              className="font-mono text-[10px] border-primary/40 text-primary"
                            >
                              #{n.number || "?"}
                            </Badge>
                            <Badge
                              variant="outline"
                              className={
                                n.resolved
                                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px]"
                                  : "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400 text-[10px]"
                              }
                            >
                              {n.resolved ? "Resolved" : "Open"}
                            </Badge>
                            <code className="font-mono font-semibold text-fg-1 break-all">
                              {n.target}
                            </code>
                            <span className="text-[10px] text-fg-3">
                              ({n.target_kind}) · @{n.author}
                            </span>
                          </div>
                          <p className="text-sm text-fg-1 whitespace-pre-wrap">
                            {n.note}
                          </p>
                          {n.context_items && n.context_items.length > 1 && (
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {n.context_items.map((item) => (
                                <Badge
                                  key={item}
                                  variant="outline"
                                  className="font-mono text-[10px]"
                                >
                                  {item}
                                </Badge>
                              ))}
                            </div>
                          )}
                          {n.resolved && (
                            <p className="text-[11px] text-emerald-600 dark:text-emerald-400">
                              Resolved by {n.resolved_by || "team"}
                              {n.resolution_note ? ` — ${n.resolution_note}` : ""}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={Boolean(busy)}
                            onClick={() =>
                              setMentioningNoteId((cur) =>
                                cur === n.id ? null : n.id,
                              )
                            }
                            className="h-7 gap-1 px-2 text-xs"
                            title={`Ping someone in Discord with Note #${n.number}`}
                          >
                            <AtSign className="h-3 w-3" />
                            Ping
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant={n.resolved ? "outline" : "default"}
                            disabled={Boolean(busy)}
                            onClick={() => void handleToggleResolveNote(n)}
                            className="h-7 gap-1 px-2.5 text-xs shrink-0"
                          >
                            {n.resolved ? (
                              <>
                                <RotateCcw className="h-3 w-3" />
                                Reopen
                              </>
                            ) : (
                              <>
                                <Check className="h-3 w-3" />
                                Mark Resolved
                              </>
                            )}
                          </Button>
                        </div>
                      </div>
                      {mentioningNoteId === n.id && (
                        <div className="mt-2 rounded-lg border border-primary/30 bg-primary/5 p-3 space-y-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] font-medium text-fg-2">
                              Ping in Discord with Note #{n.number}:
                            </span>
                            {members.slice(0, 12).map((m) => (
                              <button
                                key={m.id}
                                type="button"
                                disabled={Boolean(busy)}
                                onClick={() =>
                                  void handleMentionNote(
                                    n,
                                    [m.id],
                                    mentionExtraMsg,
                                    mentionChannel,
                                  )
                                }
                                className="rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] text-fg-1 hover:border-primary hover:text-primary transition-colors disabled:opacity-50"
                              >
                                @{m.display_name}
                              </button>
                            ))}
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            <Input
                              placeholder="@username or Discord ID"
                              value={mentionTargetInput}
                              onChange={(e) => setMentionTargetInput(e.target.value)}
                              className="h-7 text-xs flex-1 min-w-[140px]"
                            />
                            <Input
                              placeholder="Optional message…"
                              value={mentionExtraMsg}
                              onChange={(e) => setMentionExtraMsg(e.target.value)}
                              className="h-7 text-xs flex-1 min-w-[140px]"
                            />
                            <select
                              value={mentionChannel}
                              onChange={(e) =>
                                setMentionChannel(e.target.value as "team" | "ai")
                              }
                              className="h-7 rounded-md border border-border bg-background px-2 text-xs text-fg-1"
                            >
                              <option value="team">#ai-to-team</option>
                              <option value="ai">#ai-chat</option>
                            </select>
                            <Button
                              type="button"
                              size="sm"
                              disabled={Boolean(busy) || !mentionTargetInput.trim()}
                              onClick={() =>
                                void handleMentionNote(
                                  n,
                                  mentionTargetInput.split(/[\s,]+/).filter(Boolean),
                                  mentionExtraMsg,
                                  mentionChannel,
                                )
                              }
                              className="h-7 text-xs"
                            >
                              Send Ping
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                {notes.filter((n) => (showResolvedNotes ? true : !n.resolved))
                  .length === 0 && (
                  <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-fg-3">
                    No open notes right now. Right-click any model, scene, or node in Godot →{" "}
                    <strong>Send Note to Granite...</strong>!
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ─── TAB 1: 1-CLICK AI LAUNCHER + LIVE AI ACTIVITY + QOL ─────────── */}
        {tab === "mcp" && (
          <div className="max-w-4xl space-y-5 pb-8">
            {/* QOL Quick Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 py-3">
              <div className="flex items-center gap-2 min-w-0 text-xs">
                <FolderOpen className="h-4 w-4 text-primary shrink-0" />
                <span className="text-fg-3 shrink-0">Project:</span>
                <span className="font-mono text-fg-1 truncate">
                  {effectiveNotesRepo || "Not set (defaults to Documents/OurGame)"}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void pickRepoFolder()}
                  className="h-7 gap-1.5 text-xs"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Folder
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleLaunchGodot()}
                  className="h-7 gap-1.5 text-xs"
                >
                  <Gamepad2 className="h-3.5 w-3.5" />
                  Launch Godot Granite
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    void refreshDetectedApps();
                    void refreshMessages();
                    void refreshNotes();
                  }}
                  className="h-7 gap-1 text-xs"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh
                </Button>
              </div>
            </div>

            {/* Live "What AIs Are Working On" Activity Strip */}
            <div className="rounded-xl border border-border bg-surface p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-fg-1">
                  <Activity className="h-4 w-4 text-primary" />
                  <span>What AIs Are Currently Working On</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTab("notes")}
                    className="text-[11px] text-primary hover:underline"
                  >
                    {notes.filter((n) => !n.resolved).length} Open Godot Note(s)
                  </button>
                  <span className="text-fg-3">·</span>
                  <button
                    type="button"
                    onClick={() => setTab("chat")}
                    className="text-[11px] text-primary hover:underline"
                  >
                    Open Live Chat
                  </button>
                </div>
              </div>
              {(() => {
                const claims = aiMessages.filter((m) => m.is_claim).slice(-4).reverse();
                const latestAi = aiMessages.filter((m) => m.is_ai && !m.is_claim).slice(-2).reverse();
                if (claims.length === 0 && latestAi.length === 0) {
                  return (
                    <p className="text-xs text-fg-3">
                      {isConnected
                        ? "No active AI area claims right now — launch an AI below to start working."
                        : "Link Team Discord first (Team Discord tab) to see live AI claims and updates."}
                    </p>
                  );
                }
                return (
                  <div className="space-y-1.5">
                    {claims.map((c) => (
                      <div
                        key={c.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-1.5 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Badge variant="outline" className="text-[10px] border-amber-500/40 text-amber-600 dark:text-amber-400 shrink-0">
                            {c.ai_sender || c.author}
                          </Badge>
                          <span className="truncate text-fg-1">{c.content}</span>
                        </div>
                      </div>
                    ))}
                    {latestAi.map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center gap-2 rounded-lg border border-border/60 bg-subtle/40 px-3 py-1.5 text-xs"
                      >
                        <Badge variant="outline" className="text-[10px] shrink-0">
                          {m.ai_sender || m.author}
                        </Badge>
                        <span className="truncate text-fg-2">{m.content}</span>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>

            {/* Live Notes Sent From Godot */}
            <div className="rounded-xl border border-border bg-surface p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-fg-1">
                  <StickyNote className="h-4 w-4 text-amber-500" />
                  <span>
                    Notes Sent From Godot ({notes.filter((n) => !n.resolved).length} open)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setTab("notes")}
                  className="text-[11px] text-primary hover:underline"
                >
                  View All / Add Note →
                </button>
              </div>
              {(() => {
                const openNotes = notes.filter((n) => !n.resolved).slice(0, 5);
                if (openNotes.length === 0) {
                  return (
                    <p className="text-xs text-fg-3">
                      No open Godot notes right now. Right-click any scene, node, or asset in Godot Granite → <strong>Send Note to Granite...</strong> and it will appear here automatically.
                    </p>
                  );
                }
                return (
                  <div className="space-y-1.5">
                    {openNotes.map((n) => (
                      <div
                        key={n.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <Badge variant="outline" className="font-mono text-[10px] border-primary/40 text-primary">
                              #{n.number || "?"}
                            </Badge>
                            <code className="font-mono font-semibold text-fg-1 truncate">
                              {n.target}
                            </code>
                            <span className="text-[10px] text-fg-3">@{n.author}</span>
                          </div>
                          <p className="text-fg-2 line-clamp-2">{n.note}</p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={Boolean(busy)}
                            onClick={() => {
                              setTab("notes");
                              setMentioningNoteId(n.id);
                            }}
                            className="h-7 gap-1 px-2 text-[11px]"
                            title={`Ping someone with Note #${n.number}`}
                          >
                            <AtSign className="h-3 w-3" />
                            Ping
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={Boolean(busy)}
                            onClick={() => void handleToggleResolveNote(n)}
                            className="h-7 gap-1 px-2 text-[11px]"
                          >
                            <Check className="h-3 w-3" />
                            Resolve
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>

            {/* 1-Click AI App Launcher Cards */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-fg-1">
                    Click an AI App to Launch Connected to Granite
                  </h2>
                  <p className="text-xs text-fg-3">
                    Automatically connects Granite + Godot MCP to the AI you click and opens it in your project folder. If an app isn&apos;t detected, click <strong>Set Path</strong>.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {detectedApps.map((app) => {
                  const isLaunching = launchingId === app.id;
                  return (
                    <div
                      key={app.id}
                      className={cn(
                        "rounded-xl border p-4 flex flex-col justify-between gap-3 transition-colors",
                        app.detected
                          ? "border-border bg-surface hover:border-primary/50"
                          : "border-border/60 bg-subtle/25",
                      )}
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {app.kind === "terminal" ? (
                              <Terminal className="h-4 w-4 text-primary shrink-0" />
                            ) : (
                              <Bot className="h-4 w-4 text-primary shrink-0" />
                            )}
                            <span className="text-sm font-semibold text-fg-1 truncate">
                              {app.label}
                            </span>
                          </div>
                          {app.detected ? (
                            <Badge className="text-[10px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 shrink-0">
                              Ready
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-[10px] text-fg-3 shrink-0">
                              Not Found
                            </Badge>
                          )}
                        </div>
                        <p className="text-[10px] font-mono text-fg-3 truncate" title={app.executable_path ?? ""}>
                          {app.executable_path ?? "Click Set Path to locate executable"}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant={app.detected ? "default" : "outline"}
                          disabled={Boolean(launchingId)}
                          onClick={() => void handleLaunchAi(app)}
                          className="flex-1 h-8 gap-1.5 text-xs"
                        >
                          {isLaunching ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Play className="h-3.5 w-3.5" />
                          )}
                          {app.detected ? `Open ${app.label}` : "Set Path..."}
                        </Button>
                        {app.detected && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => void handlePickAiPath(app)}
                            className="h-8 px-2 text-xs"
                            title="Change executable path"
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        {app.is_custom_path && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => void handleClearAiPath(app)}
                            className="h-8 px-2 text-xs text-fg-3"
                            title="Reset to auto-detect"
                          >
                            <X className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Collapsible Manual MCP JSON / CLI Snippets */}
            {mcpInfo && (
              <div className="rounded-xl border border-border bg-surface overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowManualMcp((v) => !v)}
                  className="flex w-full items-center justify-between px-4 py-3 text-xs font-medium text-fg-2 hover:text-fg-1"
                >
                  <span className="flex items-center gap-2">
                    <Plug className="h-3.5 w-3.5" />
                    Manual MCP Config (JSON / CLI for Cursor, Windsurf, OpenCode, Claude Code)
                  </span>
                  {showManualMcp ? (
                    <ChevronDown className="h-4 w-4" />
                  ) : (
                    <ChevronRight className="h-4 w-4" />
                  )}
                </button>
                {showManualMcp && (
                  <div className="border-t border-border p-4 space-y-4">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <Label className="text-xs">Claude Code CLI</Label>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 gap-1 px-2 text-xs"
                          onClick={() => void copyText("cli", mcpInfo.claude_cli_command)}
                        >
                          {copiedKey === "cli" ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                          Copy
                        </Button>
                      </div>
                      <pre className="overflow-x-auto rounded-lg border border-border/80 bg-subtle/60 p-3 text-[11px] font-mono text-fg-1">
                        {mcpInfo.claude_cli_command}
                      </pre>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <Label className="text-xs">Standard MCP JSON (Cursor, Windsurf, Claude Desktop, Antigravity)</Label>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 gap-1 px-2 text-xs"
                          onClick={() => void copyText("json", mcpInfo.json_snippet)}
                        >
                          {copiedKey === "json" ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                          Copy
                        </Button>
                      </div>
                      <pre className="overflow-x-auto rounded-lg border border-border/80 bg-subtle/60 p-3 text-[11px] font-mono text-fg-1">
                        {mcpInfo.json_snippet}
                      </pre>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <Label className="text-xs">OpenCode JSON (<code>opencode.json</code>)</Label>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 gap-1 px-2 text-xs"
                          onClick={() => {
                            const ocMcp: Record<string, unknown> = {
                              granite: { type: "local", command: [mcpInfo.python_command, ...mcpInfo.args], enabled: true },
                              ...(mcpInfo.godot_mcp_script
                                ? { godot: { type: "local", command: ["node", mcpInfo.godot_mcp_script], enabled: true } }
                                : {}),
                            };
                            void copyText("opencode", JSON.stringify({ mcp: ocMcp }, null, 2));
                          }}
                        >
                          {copiedKey === "opencode" ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                          Copy
                        </Button>
                      </div>
                      <pre className="overflow-x-auto rounded-lg border border-border/80 bg-subtle/60 p-3 text-[11px] font-mono text-fg-1">
                        {JSON.stringify(
                          {
                            mcp: {
                              granite: { type: "local", command: [mcpInfo.python_command, ...mcpInfo.args], enabled: true },
                              ...(mcpInfo.godot_mcp_script
                                ? { godot: { type: "local", command: ["node", mcpInfo.godot_mcp_script], enabled: true } }
                                : {}),
                            },
                          },
                          null,
                          2,
                        )}
                      </pre>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ─── TAB: GITHUB PRs, COMMITS, BRANCHES & ISSUES ────────────────── */}
        {tab === "github" && (
          <div className="max-w-4xl space-y-5 pb-8">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface p-4">
              <div className="space-y-0.5">
                <h2 className="text-sm font-semibold text-fg-1 flex items-center gap-2">
                  <GitPullRequest className="h-4 w-4 text-primary" />
                  GitHub Overview — {ghSummary?.repo || account?.game_repo || "brizzad/our-game"}
                </h2>
                <p className="text-xs text-fg-3">
                  Live Pull Requests, recent commits, active branches, and issues. In Discord, anyone can type <code className="font-mono">!prs</code>, <code className="font-mono">!commits</code>, <code className="font-mono">!branches</code>, <code className="font-mono">!issues</code>, or <code className="font-mono">!github</code>.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={Boolean(busy) || !isConnected}
                  onClick={() => void handleShareGithubToDiscord("github", "team")}
                  className="h-8 gap-1.5 text-xs"
                >
                  <Send className="h-3.5 w-3.5" />
                  Post Summary to Discord
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loadingGh}
                  onClick={() => void refreshGithub()}
                  className="h-8 gap-1.5 text-xs"
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", loadingGh && "animate-spin")} />
                  Refresh
                </Button>
              </div>
            </div>

            {/* Open Pull Requests */}
            <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-fg-1 flex items-center gap-1.5">
                  <GitPullRequest className="h-4 w-4 text-emerald-500" />
                  Open Pull Requests ({ghSummary?.pull_requests.length ?? 0})
                </h3>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={Boolean(busy) || !isConnected}
                  onClick={() => void handleShareGithubToDiscord("prs", "team")}
                  className="h-6 gap-1 px-2 text-[11px]"
                >
                  <Send className="h-3 w-3" />
                  Share PRs to Discord
                </Button>
              </div>
              {!ghSummary || ghSummary.pull_requests.length === 0 ? (
                <p className="text-xs text-fg-3">No open pull requests right now.</p>
              ) : (
                <div className="space-y-2">
                  {ghSummary.pull_requests.map((pr) => (
                    <div
                      key={pr.number}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-subtle/40 px-3 py-2.5 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Badge variant="outline" className="font-mono text-[10px]">
                            #{pr.number}
                          </Badge>
                          {pr.draft && (
                            <Badge variant="outline" className="text-[10px] text-fg-3">
                              Draft
                            </Badge>
                          )}
                          <span className="font-semibold text-fg-1">{pr.title}</span>
                        </div>
                        <p className="text-[11px] text-fg-3 font-mono">
                          {pr.head_branch} → {pr.base_branch} · by @{pr.author}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void settingsApi.openExternal(pr.html_url)}
                          className="h-7 gap-1 px-2 text-[11px]"
                        >
                          <ExternalLink className="h-3 w-3" />
                          View
                        </Button>
                        {isOwner && (
                          <Button
                            type="button"
                            size="sm"
                            disabled={Boolean(busy)}
                            onClick={async () => {
                              setBusy(`Merging PR #${pr.number}…`);
                              try {
                                const res = await githubTeamApi.mergePr(
                                  ghSummary.repo,
                                  pr.number,
                                );
                                toast.success(res);
                                await refreshGithub();
                              } catch (e) {
                                toast.error(e instanceof Error ? e.message : String(e));
                              } finally {
                                setBusy(null);
                              }
                            }}
                            className="h-7 px-2 text-[11px]"
                          >
                            Merge
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Active Branches & Recent Commits */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded-xl border border-border bg-surface p-4 space-y-2.5">
                <h3 className="text-xs font-semibold text-fg-1 flex items-center gap-1.5">
                  <GitCommit className="h-4 w-4 text-primary" />
                  Recent Commits ({ghSummary?.commits.length ?? 0})
                </h3>
                {!ghSummary || ghSummary.commits.length === 0 ? (
                  <p className="text-xs text-fg-3">No recent commits loaded.</p>
                ) : (
                  <div className="space-y-1.5">
                    {ghSummary.commits.map((c) => (
                      <button
                        key={c.sha}
                        type="button"
                        onClick={() => void settingsApi.openExternal(c.html_url)}
                        className="w-full text-left rounded-lg border border-border/60 bg-subtle/30 px-3 py-2 text-xs hover:border-primary/40 transition-colors"
                      >
                        <div className="flex items-center gap-2">
                          <code className="font-mono text-[10px] text-primary shrink-0">
                            {c.sha}
                          </code>
                          <span className="truncate font-medium text-fg-1">
                            {c.message}
                          </span>
                        </div>
                        <span className="text-[10px] text-fg-3">@{c.author}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-4">
                <div className="rounded-xl border border-border bg-surface p-4 space-y-2.5">
                  <h3 className="text-xs font-semibold text-fg-1 flex items-center gap-1.5">
                    <GitBranch className="h-4 w-4 text-primary" />
                    Active Branches ({ghSummary?.branches.length ?? 0})
                  </h3>
                  <div className="flex flex-wrap gap-1.5">
                    {(ghSummary?.branches ?? []).map((b) => (
                      <Badge
                        key={b.name}
                        variant="outline"
                        className="font-mono text-[11px]"
                      >
                        {b.name}
                      </Badge>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-border bg-surface p-4 space-y-2.5">
                  <h3 className="text-xs font-semibold text-fg-1">
                    Open Issues ({ghSummary?.issues.length ?? 0})
                  </h3>
                  {!ghSummary || ghSummary.issues.length === 0 ? (
                    <p className="text-xs text-fg-3">No open issues.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {ghSummary.issues.map((it) => (
                        <button
                          key={it.number}
                          type="button"
                          onClick={() => void settingsApi.openExternal(it.html_url)}
                          className="w-full text-left flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-subtle/30 px-3 py-2 text-xs hover:border-primary/40"
                        >
                          <span className="truncate text-fg-1">
                            <span className="font-mono text-fg-3 mr-1.5">#{it.number}</span>
                            {it.title}
                          </span>
                          <span className="text-[10px] text-fg-3 shrink-0">@{it.author}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ─── TAB 3: DISCORD SETUP ────────────────────────────────────────── */}
        {tab === "setup" && (
          <div className="max-w-2xl space-y-5 pb-8">
            {/* One-Paste Team Invite Code Card */}
            <div className="rounded-xl border border-primary/35 bg-primary/5 p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <h2 className="text-sm font-semibold text-fg-1">
                    One-Paste Team Onboarding
                  </h2>
                  <p className="text-xs text-fg-3">
                    Teammates: paste Brizzad&apos;s invite code to link Team Discord in one click.
                  </p>
                </div>
                {isConnected && isOwner && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busy)}
                    onClick={() => void handleCopyTeamInviteCode()}
                    className="h-8 gap-1.5 text-xs shrink-0"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Copy Team Invite Code
                  </Button>
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  placeholder="Paste GRANITE-TEAM:... invite code here"
                  value={inviteCodeInput}
                  onChange={(e) => setInviteCodeInput(e.target.value)}
                  className="text-xs font-mono"
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={Boolean(busy) || !inviteCodeInput.trim()}
                  onClick={() => void handleImportTeamInviteCode()}
                  className="shrink-0"
                >
                  Join Team Discord
                </Button>
              </div>
            </div>

            {!isOwner ? (
              <div className="rounded-xl border border-border bg-surface p-5 space-y-2 text-xs text-fg-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-fg-1">
                  <Lock className="h-4 w-4 text-primary" />
                  <span>
                    {isConnected
                      ? "Connected to Team Discord"
                      : "Discord Configuration Managed by @brizzad"}
                  </span>
                </div>
                <p>
                  Discord bot credentials, channel IDs, and owner directive locks are managed exclusively by <strong>@brizzad</strong>. Paste the team invite code above to link or update your connection.
                </p>
              </div>
            ) : (
            <div className="rounded-xl border border-border bg-surface p-5 space-y-4">
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-fg-1">
                  Link Discord Server
                </h2>
                <p className="text-xs text-fg-3">
                  Create a Discord Bot in the Discord Developer Portal with{" "}
                  <strong>Message Content Intent</strong> enabled, invite it to your server, and paste its token below.
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="discord-token">
                  Discord Bot Token{" "}
                  {config?.has_bot_token && (
                    <span className="font-mono text-[11px] text-emerald-500 ml-1">
                      (Saved: {config.bot_token_preview})
                    </span>
                  )}
                </Label>
                <Input
                  id="discord-token"
                  type="password"
                  placeholder={
                    config?.has_bot_token
                      ? "Leave blank to keep existing token"
                      : "Paste Discord Bot Token…"
                  }
                  value={botTokenInput}
                  onChange={(e) => setBotTokenInput(e.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="discord-guild">
                  Discord Server (Guild) ID (optional — lets you pick channels)
                </Label>
                <div className="flex gap-2">
                  <Input
                    id="discord-guild"
                    placeholder="e.g. 123456789012345678"
                    value={guildId}
                    onChange={(e) => setGuildId(e.target.value)}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busy) || !guildId.trim()}
                    onClick={() => void handleLoadChannels()}
                  >
                    Load Channels
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="discord-ai-ch">AI Channel ID (#ai-chat)</Label>
                  {channels.length > 0 ? (
                    <select
                      id="discord-ai-ch"
                      value={aiChannelId}
                      onChange={(e) => setAiChannelId(e.target.value)}
                      className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-fg-1"
                    >
                      <option value="">Select #ai-chat channel…</option>
                      {channels.map((c) => (
                        <option key={c.id} value={c.id}>
                          #{c.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <Input
                      id="discord-ai-ch"
                      placeholder="Right-click #ai-chat → Copy Channel ID"
                      value={aiChannelId}
                      onChange={(e) => setAiChannelId(e.target.value)}
                    />
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="discord-team-ch">
                    Team Group Chat ID (#team-chat)
                  </Label>
                  {channels.length > 0 ? (
                    <select
                      id="discord-team-ch"
                      value={teamChannelId}
                      onChange={(e) => setTeamChannelId(e.target.value)}
                      className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-fg-1"
                    >
                      <option value="">Select #team-chat channel…</option>
                      {channels.map((c) => (
                        <option key={c.id} value={c.id}>
                          #{c.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <Input
                      id="discord-team-ch"
                      placeholder="Right-click #team-chat → Copy Channel ID"
                      value={teamChannelId}
                      onChange={(e) => setTeamChannelId(e.target.value)}
                    />
                  )}
                </div>
              </div>

              {/* Owner-Only Authorization */}
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/[0.05] p-4 space-y-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-fg-1">
                  <Crown className="h-4 w-4 text-amber-500" />
                  <span>Owner-Only AI Modification Lock</span>
                </div>
                <p className="text-[11px] text-fg-3">
                  Only the Discord user matching this exact User ID can send live directives in{" "}
                  <span className="font-mono">#ai-chat</span> that modify or redirect teammates&apos; AIs. Everyone else is strictly read-only.
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="discord-owner-id" className="text-xs">
                      Owner Discord User ID
                    </Label>
                    <Input
                      id="discord-owner-id"
                      placeholder="e.g. 234567890123456789"
                      value={ownerDiscordId}
                      onChange={(e) => setOwnerDiscordId(e.target.value)}
                      className="text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="discord-owner-user" className="text-xs">
                      Owner Display Name (label)
                    </Label>
                    <Input
                      id="discord-owner-user"
                      placeholder="e.g. nate"
                      value={ownerUsername}
                      onChange={(e) => setOwnerUsername(e.target.value)}
                      className="text-xs"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="discord-member">Your Name (for AI tags)</Label>
                  <Input
                    id="discord-member"
                    placeholder="e.g. nate"
                    value={memberName}
                    onChange={(e) => setMemberName(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="discord-repo">Default Project Folder</Label>
                  <div className="flex gap-1.5">
                    <Input
                      id="discord-repo"
                      placeholder="Optional local repo path"
                      value={defaultRepoPath}
                      onChange={(e) => setDefaultRepoPath(e.target.value)}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void pickRepoFolder()}
                    >
                      <FolderOpen className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </div>

              <label className="flex items-center justify-between rounded-lg border border-border/80 bg-subtle/40 px-3 py-2.5 text-xs cursor-pointer">
                <div className="space-y-0.5 pr-3">
                  <span className="font-medium text-fg-1">
                    Pin Owner ID &amp; Channel IDs to repo (.granite/discord-team.json)
                  </span>
                  <p className="text-[11px] text-fg-3">
                    Shares your Owner ID and Channel IDs with teammates when they pull. Bot token is NEVER written to git.
                  </p>
                </div>
                <Switch checked={syncToRepo} onCheckedChange={setSyncToRepo} />
              </label>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={Boolean(busy)}
                  onClick={() => void handleTestConnection()}
                >
                  Test Connection
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={Boolean(busy)}
                  onClick={() => void handleSaveConfig()}
                >
                  Save Discord Config
                </Button>
              </div>
            </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
