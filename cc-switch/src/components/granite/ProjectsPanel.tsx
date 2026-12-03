import { useCallback, useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import {
  ArrowRight,
  Bot,
  CheckCircle2,
  ExternalLink,
  FolderGit2,
  FolderOpen,
  Gamepad2,
  GitBranch,
  KeyRound,
  Link2,
  Loader2,
  Megaphone,
  MessageSquare,
  Plug,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Unplug,
} from "lucide-react";
import {
  GRANITE_GAME_ORCH_MODEL,
  GRANITE_NVIDIA_PROVIDER_ID,
  setupGodotGameTeam,
} from "@/config/granitePresets";
import { discordBridgeApi, type DiscordConfigPublic } from "@/lib/api/discordBridge";
import { mcpApi } from "@/lib/api/mcp";
import { providersApi } from "@/lib/api/providers";
import { settingsApi } from "@/lib/api/settings";
import {
  githubTeamApi,
  type AiChatMessage,
  type GithubAuthState,
  type TeamWorkspaceConfig,
} from "@/lib/api/githubTeam";
import { gitWorkflowApi, type GraniteGitStatus } from "@/lib/api/gitWorkflow";
import { leafOrchApi } from "@/lib/api/leaf";
import type { GlobalPage } from "@/lib/navigation";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export interface GraniteProjectCard {
  id: string;
  name: string;
  description: string;
  githubRepo: string;
  localPath: string;
  engine: string;
  isDefaultTeamGame?: boolean;
}

const PROJECTS_STORAGE_KEY = "granite:projects:list";
const LAST_REPO_KEY = "granite:git:lastRepo";
const OPENCODE_CONNECTED_KEY = "granite:opencode:connected";

function loadSavedProjects(): GraniteProjectCard[] {
  const defaultGame: GraniteProjectCard = {
    id: "our-game",
    name: "OurGame (3D Godot C#)",
    description:
      "Shared 4-person 3D Godot 4.4 C# (.NET 8) game with OpenCode GLM-5.3-Flash, Git LFS, and live AI Team Group Chat.",
    githubRepo: "brizzad/our-game",
    localPath: localStorage.getItem(LAST_REPO_KEY) ?? "",
    engine: "Godot 4.4 C# · 3D",
    isDefaultTeamGame: true,
  };

  try {
    const raw = localStorage.getItem(PROJECTS_STORAGE_KEY);
    if (!raw) return [defaultGame];
    const parsed = JSON.parse(raw) as GraniteProjectCard[];
    if (!Array.isArray(parsed) || parsed.length === 0) return [defaultGame];
    const hasDefault = parsed.some((p) => p.id === "our-game");
    return hasDefault ? parsed : [defaultGame, ...parsed];
  } catch {
    return [defaultGame];
  }
}

interface ProjectsPanelProps {
  onNavigate: (page: GlobalPage) => void;
}

export function ProjectsPanel({ onNavigate }: ProjectsPanelProps) {
  const [projects, setProjects] = useState<GraniteProjectCard[]>(loadSavedProjects);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [auth, setAuth] = useState<GithubAuthState | null>(null);
  const [gitStatus, setGitStatus] = useState<GraniteGitStatus | null>(null);
  const [teamCfg, setTeamCfg] = useState<TeamWorkspaceConfig | null>(null);
  const [recentChat, setRecentChat] = useState<AiChatMessage[]>([]);

  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [discordCfg, setDiscordCfg] = useState<DiscordConfigPublic | null>(null);
  const [graniteMcpReady, setGraniteMcpReady] = useState(false);

  // OpenCode AI connection (disconnected by default until user explicitly connects)
  const [opencodeConnected, setOpencodeConnected] = useState(false);
  const [opencodeCliInstalled, setOpencodeCliInstalled] = useState<boolean | null>(null);
  const [nvidiaKeyInput, setNvidiaKeyInput] = useState("");
  const [connectingOpencode, setConnectingOpencode] = useState(false);

  // Add project modal
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newRepo, setNewRepo] = useState("");
  const [newPath, setNewPath] = useState("");

  const selected = projects.find((p) => p.id === selectedId) ?? null;

  useEffect(() => {
    localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projects));
  }, [projects]);

  const checkOpencodeStatus = useCallback(async () => {
    const userConnected = localStorage.getItem(OPENCODE_CONNECTED_KEY) === "1";
    const [providers, doctor] = await Promise.all([
      providersApi.getAll("opencode").catch(() => ({})),
      leafOrchApi.doctor(false).catch(() => null),
    ]);
    const hasProvider = Boolean(
      providers &&
        (providers as Record<string, unknown>)[GRANITE_NVIDIA_PROVIDER_ID],
    );
    const cliRow = Array.isArray(doctor)
      ? doctor.find((a) => a.agent === "opencode")
      : undefined;
    const cliInstalled = cliRow ? Boolean(cliRow.installed) : null;
    setOpencodeCliInstalled(cliInstalled);
    const ready = userConnected && hasProvider && cliInstalled !== false;
    setOpencodeConnected(ready);
    if (!hasProvider && userConnected) {
      localStorage.removeItem(OPENCODE_CONNECTED_KEY);
    }
    return ready;
  }, []);

  const handleConnectOpencode = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = nvidiaKeyInput.trim();
    if (!key) {
      toast.error("Paste your free NVIDIA API key (nvapi-...) to connect OpenCode.");
      return;
    }
    setConnectingOpencode(true);
    try {
      const res = await setupGodotGameTeam({ nvidiaApiKey: key });
      if (res.errors.length > 0 && !res.providerConfigured) {
        toast.error(`Failed to connect OpenCode: ${res.errors[0]}`);
        return;
      }
      localStorage.setItem(OPENCODE_CONNECTED_KEY, "1");
      setNvidiaKeyInput("");
      const ready = await checkOpencodeStatus();
      if (ready) {
        toast.success("OpenCode connected (NVIDIA GLM-5.3-Flash)! You can now prompt the AI.");
      } else {
        toast.warning("NVIDIA key saved, but OpenCode CLI was not detected on PATH yet. Run `npm install -g opencode-ai` or relaunch via Launch Granite.bat.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setConnectingOpencode(false);
    }
  };

  const handleDisconnectOpencode = () => {
    localStorage.removeItem(OPENCODE_CONNECTED_KEY);
    setOpencodeConnected(false);
    toast.info("OpenCode disconnected. Paste a key anytime to reconnect.");
  };

  const loadContext = useCallback(async (proj: GraniteProjectCard | null) => {
    const [gh, dCfg, mcps] = await Promise.all([
      githubTeamApi.getAuth().catch(() => null),
      discordBridgeApi.getConfig().catch(() => null),
      mcpApi.getAllServers().catch(() => ({})),
      checkOpencodeStatus(),
    ]);
    setAuth(gh);
    setDiscordCfg(dCfg);
    setGraniteMcpReady(Boolean(mcps && "granite" in mcps));
    if (!proj) return;

    if (gh?.signed_in && proj.githubRepo) {
      const chat = await githubTeamApi
        .listAiChat(proj.githubRepo, 8)
        .catch(() => []);
      setRecentChat(chat);
    } else {
      setRecentChat([]);
    }

    if (proj.localPath.trim()) {
      const [st, cfg] = await Promise.all([
        gitWorkflowApi.status(proj.localPath.trim()).catch(() => null),
        githubTeamApi.loadTeamPolicy(proj.localPath.trim()).catch(() => null),
      ]);
      setGitStatus(st);
      setTeamCfg(cfg);
    } else {
      setGitStatus(null);
      setTeamCfg(null);
    }
  }, []);

  useEffect(() => {
    void loadContext(selected);
  }, [selected, loadContext]);

  useEffect(() => {
    const onAuthChanged = () => {
      setProjects(loadSavedProjects());
      void loadContext(selected);
    };
    window.addEventListener("granite:github-auth-changed", onAuthChanged);
    return () =>
      window.removeEventListener("granite:github-auth-changed", onAuthChanged);
  }, [selected, loadContext]);

  const updateProjectPath = (id: string, localPath: string) => {
    setProjects((prev) =>
      prev.map((p) => (p.id === id ? { ...p, localPath } : p)),
    );
    if (id === "our-game") {
      localStorage.setItem(LAST_REPO_KEY, localPath);
    }
  };

  const handleLinkExistingFolder = async (proj: GraniteProjectCard) => {
    const dir = await openDialog({
      directory: true,
      multiple: false,
      title: `Select local folder for ${proj.name}`,
    });
    if (typeof dir === "string" && dir.trim()) {
      updateProjectPath(proj.id, dir.trim());
      toast.success(`Linked ${proj.name} to ${dir.trim()}`);
    }
  };

  const handleAutoCloneAndSetup = async (proj: GraniteProjectCard) => {
    const parent = await openDialog({
      directory: true,
      multiple: false,
      title: `Pick where to save ${proj.name}`,
    });
    if (typeof parent !== "string" || !parent.trim()) return;
    const repoName = proj.githubRepo.split("/").pop() || "our-game";
    const sep = parent.includes("\\") ? "\\" : "/";
    const target = `${parent.replace(/[\\/]+$/, "")}${sep}${repoName}`;

    setBusy(`Cloning ${proj.githubRepo}…`);
    try {
      if (auth?.signed_in) {
        await githubTeamApi.cloneGameRepo(proj.githubRepo, target);
      } else {
        await gitWorkflowApi.clone(
          `https://github.com/${proj.githubRepo}.git`,
          target,
        );
      }
      updateProjectPath(proj.id, target);
      toast.success(`${proj.name} cloned! Use AI Link -> Launch AI to open your AI in this folder.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleStartPrompt = async () => {
    if (!selected) return;
    const rawGoal = prompt.trim();
    if (!rawGoal) {
      toast.error("Describe what you want to build in the game.");
      return;
    }
    if (!selected.localPath.trim()) {
      toast.error("Click 'Join & Clone Game' or 'Link Folder' first.");
      return;
    }
    if (!opencodeConnected) {
      toast.error("OpenCode is disconnected. Connect OpenCode above before prompting.");
      return;
    }

    setBusy("Launching OpenCode GLM-5.3-Flash on OurGame…");
    try {
      // Build context-rich prompt with Admin Game Idea, AI File Scope, and Live AI Group Chat
      const parts: string[] = [
        `Target Project: ${selected.name} (${selected.engine})`,
        rawGoal,
      ];
      if (teamCfg?.game_idea.trim()) {
        parts.push(`## Admin Game Idea & Direction\n${teamCfg.game_idea.trim()}`);
      }
      if (teamCfg && !auth?.is_admin) {
        const protectedPaths = teamCfg.policy.admin_only_paths ?? [];
        if (protectedPaths.length > 0) {
          parts.push(
            `## Protected Admin-Only Files (DO NOT MODIFY)\n${protectedPaths.map((p) => `- ${p}`).join("\n")}`,
          );
        }
        const loginKey = auth?.login?.toLowerCase() ?? "";
        const allowed = loginKey
          ? teamCfg.policy.member_allowed_paths?.[loginKey] ?? []
          : [];
        if (allowed.length > 0) {
          parts.push(
            `## Your Allowed AI Edit Scope (@${auth?.login})\nOnly edit files matching: ${allowed.join(", ")}`,
          );
        }
      }
      if (recentChat.length > 0) {
        const chatLines = recentChat
          .map((m) => `- [${m.is_ai ? "AI" : "Team"} @${m.author}]: ${m.body}`)
          .join("\n");
        parts.push(`## Shared Team AI Group Chat\n${chatLines}`);
      }

      const created = await leafOrchApi.start({
        repo: selected.localPath.trim(),
        goal: parts.join("\n\n---\n"),
        leader: GRANITE_GAME_ORCH_MODEL,
        autonomy: "semi",
        permissions: "workspace-edit",
        allowDirty: true,
      });

      setPrompt("");
      toast.success(`Started "${created.title}" on ${selected.name}!`);
      onNavigate("orchestrator");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleAddProject = () => {
    if (!newName.trim()) {
      toast.error("Enter a project name.");
      return;
    }
    const id = newName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-");
    const card: GraniteProjectCard = {
      id: `${id}-${Date.now()}`,
      name: newName.trim(),
      description: "Custom Granite project",
      githubRepo: newRepo.trim(),
      localPath: newPath.trim(),
      engine: "Godot 4 C#",
    };
    setProjects((prev) => [...prev, card]);
    setNewName("");
    setNewRepo("");
    setNewPath("");
    setAddOpen(false);
    setSelectedId(card.id);
  };

  return (
    <>
      <AppPageHeader
        icon={<Gamepad2 className="h-5 w-5" strokeWidth={1.5} />}
        title={selected ? selected.name : "Granite"}
        subtitle={
          selected
            ? selected.engine
            : "Discord AI Mesh & Team Workspace"
        }
        actions={
          <div className="flex items-center gap-2">
            {selected ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setSelectedId(null)}
                className="h-8"
              >
                All Projects
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                onClick={() => setAddOpen(true)}
                className="h-8 gap-1.5"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Project</span>
              </Button>
            )}
          </div>
        }
      />

      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
        {!selected ? (
          <div className="max-w-4xl space-y-5">
            {/* Clean Discord & Unified MCP Status Bar */}
            <div className="rounded-xl border border-border bg-surface p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Link2 className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold text-fg-1">
                      Discord AI Mesh &amp; MCP
                    </span>
                    <Badge
                      variant="outline"
                      className={
                        discordCfg?.has_bot_token && discordCfg?.ai_channel_id
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px]"
                          : "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400 text-[10px]"
                      }
                    >
                      {discordCfg?.has_bot_token && discordCfg?.ai_channel_id
                        ? "Discord Linked"
                        : "Discord Not Linked"}
                    </Badge>
                    <Badge
                      variant="outline"
                      className={
                        graniteMcpReady
                          ? "border-primary/30 bg-primary/10 text-primary text-[10px] gap-1"
                          : "text-[10px] text-fg-3 gap-1"
                      }
                    >
                      <Plug className="h-2.5 w-2.5" />
                      {graniteMcpReady ? "Granite MCP Installed" : "MCP Not Installed"}
                    </Badge>
                  </div>
                  <p className="text-xs text-fg-3 mt-0.5">
                    Run your AI normally in any terminal or desktop app — Granite links everyone via Discord #ai-chat with owner-only directives.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                onClick={() => onNavigate("discordHub")}
                className="h-8 gap-1.5 shrink-0"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                Open Discord &amp; AI Link
              </Button>
            </div>

            {/* Projects Grid */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {projects.map((proj) => {
              const ready = Boolean(proj.localPath.trim());
              return (
                <button
                  key={proj.id}
                  type="button"
                  onClick={() => setSelectedId(proj.id)}
                  className="group text-left rounded-xl border border-border bg-surface p-5 transition-all hover:border-primary/60 hover:bg-subtle/50 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
                        <Gamepad2 className="h-5 w-5" />
                      </div>
                      <div>
                        <h3 className="text-sm font-semibold text-fg-1 group-hover:text-primary transition-colors">
                          {proj.name}
                        </h3>
                        <p className="text-xs text-fg-3">{proj.engine}</p>
                      </div>
                    </div>
                    <Badge
                      variant="outline"
                      className={
                        ready
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px]"
                          : "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400 text-[10px]"
                      }
                    >
                      {ready ? "Ready to Prompt" : "Click to Join"}
                    </Badge>
                  </div>

                  <p className="text-xs text-fg-2 leading-relaxed">
                    {proj.description}
                  </p>

                  <div className="flex items-center justify-between pt-2 border-t border-border/60 text-xs text-fg-3">
                    <span className="font-mono truncate">
                      {proj.githubRepo || proj.localPath || "Local project"}
                    </span>
                    <span className="inline-flex items-center gap-1 text-primary font-medium shrink-0">
                      Open
                      <ArrowRight className="h-3.5 w-3.5" />
                    </span>
                  </div>
                </button>
              );
            })}
            </div>
          </div>
        ) : (
          /* Focused Game Prompting Workspace */
          <div className="max-w-3xl mx-auto space-y-4">
            {/* Project Status & Auto-Setup Bar */}
            <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {selected.localPath ? (
                    <Badge className="gap-1 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30">
                      <CheckCircle2 className="h-3 w-3" />
                      Repo Linked
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-amber-500 border-amber-500/40">
                      Not Cloned Yet
                    </Badge>
                  )}
                  {gitStatus?.is_git_repo && (
                    <Badge variant="outline" className="gap-1 font-mono">
                      <GitBranch className="h-3 w-3" />
                      {gitStatus.branch}
                    </Badge>
                  )}
                  {opencodeConnected ? (
                    <Badge className="gap-1 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30">
                      <Bot className="h-3 w-3" />
                      OpenCode Connected · GLM-5.3-Flash
                    </Badge>
                  ) : (
                    <Badge
                      variant="outline"
                      className="gap-1 text-amber-500 border-amber-500/40 bg-amber-500/10"
                    >
                      <Unplug className="h-3 w-3" />
                      OpenCode Disconnected
                    </Badge>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!selected.localPath && selected.githubRepo && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={Boolean(busy)}
                      onClick={() => void handleAutoCloneAndSetup(selected)}
                      className="h-8 gap-1.5 text-xs"
                    >
                      {busy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      Join & Clone Game
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void handleLinkExistingFolder(selected)}
                    className="h-8 gap-1.5 text-xs"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    {selected.localPath ? "Change Folder" : "Link Folder"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onNavigate("gitWorkflow")}
                    className="h-8 gap-1.5 text-xs"
                  >
                    <FolderGit2 className="h-3.5 w-3.5" />
                    Team Git & Chat
                  </Button>
                </div>
              </div>

              {selected.localPath && (
                <p className="text-[11px] font-mono text-fg-3 truncate">
                  {selected.localPath}
                </p>
              )}
            </div>

            {/* Recommended Workflow: Use Any External AI via MCP (No Built-In AI Required) */}
            <div className="rounded-xl border border-primary/30 bg-primary/5 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Plug className="h-4 w-4 text-primary shrink-0" />
                  <div>
                    <h3 className="text-xs font-semibold text-fg-1">
                      Recommended: Use Any AI You Want via Granite MCP
                    </h3>
                    <p className="text-[11px] text-fg-3">
                      You don&apos;t have to prompt inside Granite. Open your favorite AI (Cursor, Claude Code, Codex, OpenCode, Windsurf, Antigravity) in this project folder with Granite MCP connected.
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => onNavigate("discordHub")}
                  className="h-8 gap-1.5 text-xs shrink-0"
                >
                  <Plug className="h-3.5 w-3.5" />
                  Connect Any AI (MCP)
                </Button>
              </div>
            </div>

            {/* Simple OpenCode Connect / Disconnect Card */}
            {!opencodeConnected ? (
              <form
                onSubmit={handleConnectOpencode}
                className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Plug className="h-4 w-4 text-amber-500" />
                    <div>
                      <h3 className="text-xs font-semibold text-fg-1">
                        Connect OpenCode AI to Start Prompting
                      </h3>
                      <p className="text-[11px] text-fg-3">
                        OpenCode is disconnected by default. Paste your free NVIDIA API key once to connect GLM-5.3-Flash + Godot MCPs.
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1 text-xs"
                    onClick={() =>
                      void settingsApi.openExternal(
                        "https://build.nvidia.com/settings/api-keys",
                      )
                    }
                  >
                    <KeyRound className="h-3 w-3" />
                    Get Free NVIDIA Key
                    <ExternalLink className="h-3 w-3 opacity-70" />
                  </Button>
                </div>

                {opencodeCliInstalled === false && (
                  <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11px] text-destructive">
                    OpenCode CLI was not detected on PATH. Run{" "}
                    <code className="font-mono font-semibold">
                      npm install -g opencode-ai
                    </code>{" "}
                    in a terminal (or launch via <code className="font-mono">Launch Granite.bat</code>), then click Connect below.
                  </div>
                )}

                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    type="password"
                    value={nvidiaKeyInput}
                    onChange={(e) => setNvidiaKeyInput(e.target.value)}
                    placeholder="Paste NVIDIA API key (nvapi-...)"
                    disabled={connectingOpencode}
                    className="flex-1 h-9 text-xs"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={connectingOpencode || !nvidiaKeyInput.trim()}
                    className="h-9 gap-1.5 shrink-0"
                  >
                    {connectingOpencode ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Plug className="h-3.5 w-3.5" />
                    )}
                    {connectingOpencode ? "Connecting..." : "Connect OpenCode"}
                  </Button>
                </div>
              </form>
            ) : (
              <div className="flex items-center justify-between rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-4 py-2.5 text-xs">
                <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    OpenCode AI is connected (NVIDIA GLM-5.3-Flash). Ready to prompt.
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={handleDisconnectOpencode}
                  className="h-7 gap-1 text-[11px] text-fg-3 hover:text-fg-1"
                >
                  <Unplug className="h-3 w-3" />
                  Disconnect
                </Button>
              </div>
            )}

            {/* Admin Game Idea Preview */}
            {teamCfg?.game_idea.trim() && (
              <div className="rounded-xl border border-primary/25 bg-primary/5 p-4 space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-fg-1">
                  <Megaphone className="h-3.5 w-3.5 text-primary" />
                  <span>Game Idea (Auto-Loaded into Your AI)</span>
                </div>
                <p className="text-xs text-fg-2 whitespace-pre-wrap line-clamp-4">
                  {teamCfg.game_idea}
                </p>
              </div>
            )}

            {/* Main Prompt Box */}
            <div className="rounded-xl border border-border bg-surface p-5 space-y-4">
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-fg-1">
                  Prompt Towards {selected.name}
                </h2>
                <p className="text-xs text-fg-3">
                  Everything is auto-configured: Godot 4 C# rules, Godot MCP, Admin Game Idea, your AI file scope, and the live AI Team Group Chat.
                </p>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: "New C# Feature", prefix: "/godot " },
                  { label: "3D Blender Asset", prefix: "/asset " },
                  { label: "Fix a Bug", prefix: "/fix " },
                ].map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() =>
                      setPrompt((prev) =>
                        prev.startsWith(chip.prefix)
                          ? prev
                          : `${chip.prefix}${prev}`,
                      )
                    }
                    className="rounded-full border border-border bg-subtle/60 px-2.5 py-1 text-[11px] text-fg-2 hover:border-primary/50 hover:text-fg-1"
                  >
                    + {chip.label}
                  </button>
                ))}
              </div>

              <Textarea
                rows={5}
                placeholder="e.g. /godot Add a stamina bar and sprint mechanic to PlayerController.cs with a C# signal when stamina hits 0"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                className="text-sm"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs text-fg-3">
                  <MessageSquare className="h-3.5 w-3.5" />
                  <span>
                    {recentChat.length} AI Group Chat message(s) synced
                  </span>
                  <button
                    type="button"
                    onClick={() => void loadContext(selected)}
                    className="hover:text-fg-1"
                    title="Refresh context"
                  >
                    <RefreshCw className="h-3 w-3" />
                  </button>
                </div>

                <Button
                  type="button"
                  disabled={
                    Boolean(busy) ||
                    !prompt.trim() ||
                    !selected.localPath ||
                    !opencodeConnected
                  }
                  onClick={() => void handleStartPrompt()}
                  className="gap-1.5"
                >
                  {busy ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  <span>Start Vibecoding</span>
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Add Project Dialog */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add Project</DialogTitle>
            <DialogDescription>
              Add another Godot or coding project to your Projects menu.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="new-proj-name">Project Name</Label>
              <Input
                id="new-proj-name"
                placeholder="My Cool Game"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-proj-repo">GitHub Repo (optional)</Label>
              <Input
                id="new-proj-repo"
                placeholder="brizzad/my-cool-game"
                value={newRepo}
                onChange={(e) => setNewRepo(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-proj-path">Local Folder (optional)</Label>
              <Input
                id="new-proj-path"
                placeholder="C:\Games\my-cool-game"
                value={newPath}
                onChange={(e) => setNewPath(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setAddOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!newName.trim()}
              onClick={handleAddProject}
            >
              Add Project
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
