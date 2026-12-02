import { useCallback, useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import {
  Activity,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Crown,
  FolderOpen,
  Gamepad2,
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
  type DiscordMessage,
  type GraniteMcpInfo,
  type GraniteNote,
} from "@/lib/api/discordBridge";
import { useGraniteAccount } from "@/components/granite/GraniteAccountBadge";
import { mcpApi } from "@/lib/api/mcp";
import type { McpApps, McpServer } from "@/types";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { PageTabs } from "@/components/ui/page-tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

type HubTab = "chat" | "notes" | "mcp" | "setup";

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

const MCP_TARGET_APPS: { id: keyof McpApps; label: string }[] = [
  { id: "claude", label: "Claude Code" },
  { id: "opencode", label: "OpenCode" },
  { id: "codex", label: "Codex" },
  { id: "gemini", label: "Gemini CLI" },
  { id: "claude-desktop", label: "Claude Desktop" },
  { id: "agy", label: "Antigravity" },
];

export function DiscordHubPanel() {
  const { account } = useGraniteAccount();
  const isOwner = Boolean(account?.is_owner);
  const [tab, setTab] = useState<HubTab>("mcp");

  // Detected AI apps + user-selected custom paths
  const [customAiPaths, setCustomAiPaths] = useState<Record<string, string>>(loadCustomAiPaths);
  const [detectedApps, setDetectedApps] = useState<DetectedAiApp[]>([]);
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [showManualMcp, setShowManualMcp] = useState(false);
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

  // MCP install targets — all OFF by default so Granite never modifies AI apps you don't have installed
  const [targetApps, setTargetApps] = useState<Record<string, boolean>>({
    claude: false,
    opencode: false,
    codex: false,
    gemini: false,
    "claude-desktop": false,
    agy: false,
  });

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
    if (!repo) return;
    const list = await discordBridgeApi.listNotes(repo).catch(() => []);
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
  }, [refreshNotes]);

  useEffect(() => {
    if (isConnected) {
      void refreshMessages();
    }
  }, [isConnected, refreshMessages]);

  useEffect(() => {
    if (!isConnected || !autoRefresh || tab !== "chat") return;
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

  const handleSendMessage = async (kind: "ai" | "team") => {
    const text = (kind === "ai" ? aiInput : teamInput).trim();
    if (!text) return;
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

  const handleInstallMcp = async (silentToast = false) => {
    if (!mcpInfo) return;
    const anySelected = Object.values(targetApps).some(Boolean);
    if (!anySelected) {
      if (!silentToast) {
        toast.error(
          "Toggle ON at least one AI app you have installed, or copy the JSON / CLI snippet below.",
        );
      }
      return;
    }
    setBusy("Installing Granite MCP & Godot MCP (Granite Edition) to selected AI app(s)…");
    try {
      const apps: McpApps = {
        claude: Boolean(targetApps.claude),
        "claude-desktop": Boolean(targetApps["claude-desktop"]),
        codex: Boolean(targetApps.codex),
        gemini: Boolean(targetApps.gemini),
        opencode: Boolean(targetApps.opencode),
        openclaw: false,
        hermes: false,
        agy: Boolean(targetApps.agy),
      };
      const graniteServer: McpServer = {
        id: "granite",
        name: "Granite Team AI Mesh",
        description:
          "Links terminal & desktop AIs to Discord #ai-chat with owner-only directive enforcement, Godot Notes, area claims, and repo context.",
        tags: ["granite", "discord", "team", "ai-mesh"],
        apps,
        server: {
          type: "stdio",
          command: mcpInfo.python_command,
          args: mcpInfo.args,
        },
      };
      await mcpApi.upsertUnifiedServer(graniteServer);

      if (mcpInfo.godot_mcp_script) {
        const godotServer: McpServer = {
          id: "godot",
          name: "Godot Engine MCP (Granite Edition)",
          description:
            "Granite-guarded Godot 4 MCP: auto-detects godot-granite, enforces Granite permissions & Git LFS locks, and injects open Godot Notes inline.",
          tags: ["godot", "granite", "gamedev"],
          apps,
          server: {
            type: "stdio",
            command: "node",
            args: [mcpInfo.godot_mcp_script],
          },
        };
        await mcpApi.upsertUnifiedServer(godotServer);
      }

      await mcpApi.resyncToApps().catch(() => undefined);
      setMcpInstalled(true);
      if (!silentToast) {
        toast.success(
          mcpInfo.godot_mcp_script
            ? "Granite MCP + Godot MCP (Granite Edition) installed to all selected AI apps!"
            : "Granite MCP installed! Restart your terminal or desktop AI app to connect.",
        );
      }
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
        "Discord linked! Now pick your AI app on the Connect Any AI (MCP) tab (or copy the MCP JSON).",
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
    const picked = await openDialog({
      directory: false,
      multiple: false,
      title: `Select ${app.label} executable`,
    });
    if (typeof picked === "string" && picked.trim()) {
      const next = { ...customAiPaths, [app.id]: picked.trim() };
      setCustomAiPaths(next);
      localStorage.setItem(CUSTOM_AI_PATHS_KEY, JSON.stringify(next));
      await refreshDetectedApps(next);
      toast.success(`Saved custom path for ${app.label}`);
    }
  };

  const handleClearAiPath = async (app: DetectedAiApp) => {
    const next = { ...customAiPaths };
    delete next[app.id];
    setCustomAiPaths(next);
    localStorage.setItem(CUSTOM_AI_PATHS_KEY, JSON.stringify(next));
    await refreshDetectedApps(next);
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
        const existingServers = await mcpApi.getAllServers().catch(() => ({}));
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
    const dir = await openDialog({
      directory: true,
      multiple: false,
      title: "Select default project folder",
    });
    if (typeof dir === "string" && dir.trim()) {
      setDefaultRepoPath(dir.trim());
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
                  disabled={
                    Boolean(busy) ||
                    !noteText.trim() ||
                    !effectiveNotesRepo
                  }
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
                    Teammates: paste Brizzad&apos;s invite code to auto-link Discord, Granite MCP, and Godot MCP in one click.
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
