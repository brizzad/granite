import { useCallback, useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import {
  Activity,
  ArrowLeft,
  ArrowRightLeft,
  BookMarked,
  CheckCircle2,
  Compass,
  Crown,
  Download,
  FolderOpen,
  Gamepad2,
  GitMerge,
  KeyRound,
  Loader2,
  MessageSquare,
  Mic,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCog,
  Wrench,
  XCircle,
} from "lucide-react";
import {
  GRANITE_STACK_PRESETS,
  applyGranitePreset,
  setupGodotGameTeam,
  type GraniteStackPreset,
} from "@/config/granitePresets";
import { AiTeamBoard } from "@/components/settings/sections/AiSetupSection";
import { mcpApi } from "@/lib/api/mcp";
import { githubTeamApi } from "@/lib/api/githubTeam";
import { skillsApi } from "@/lib/api/skills";
import type { GlobalPage } from "@/lib/navigation";
import {
  LEAF_VOICE_MODELS,
  ORCH_AGENTS,
  ORCH_AUTONOMY,
  ORCH_PERMISSIONS,
  ago,
  candidateLabel,
  joinDictation,
  leafOrchApi,
  left,
  orchTone,
  taskSummary,
  type LeafVoiceModel,
  type LeafVoiceStatus,
  type OrchAgentHealth,
  type OrchConfig,
  type OrchDoctorRow,
  type OrchProject,
  type OrchProjectStatus,
  type OrchTask,
  type OrchTone,
} from "@/lib/api/leaf";
import { useVoice } from "@/contexts/VoiceContext";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { VoiceControl } from "@/components/leaf/VoiceControl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { PageTabs } from "@/components/ui/page-tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { cn } from "@/lib/utils";

type OrchTab = "projects" | "agents" | "settings";

function toneBadgeClass(t: OrchTone): string {
  switch (t) {
    case "good":
      return "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400";
    case "warn":
      return "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400";
    case "bad":
      return "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400";
    default:
      return "border-border bg-subtle text-fg-2";
  }
}

function StatusBadge({ status }: { status: string }) {
  return (
    <Badge
      variant="outline"
      className={cn(
        "h-5 px-2 text-[11px] font-medium capitalize",
        toneBadgeClass(orchTone(status)),
      )}
    >
      {status.replace(/_/g, " ")}
    </Badge>
  );
}

interface OrchestratorPanelProps {
  onNavigate?: (page: GlobalPage) => void;
  openNewProjectNonce?: number;
  initialGoal?: string;
}

export function OrchestratorPanel({
  onNavigate,
  openNewProjectNonce = 0,
  initialGoal = "",
}: OrchestratorPanelProps = {}) {
  const voice = useVoice();

  const [tab, setTab] = useState<OrchTab>("projects");
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projects, setProjects] = useState<OrchProject[] | null>(null);
  const [health, setHealth] = useState<OrchAgentHealth[]>([]);
  const [status, setStatus] = useState<OrchProjectStatus | null>(null);
  const [doctor, setDoctor] = useState<OrchDoctorRow[] | null>(null);
  const [config, setConfig] = useState<OrchConfig | null>(null);
  const [voiceStatus, setVoiceStatus] = useState<LeafVoiceStatus | null>(null);
  const [installedMcps, setInstalledMcps] = useState<string[]>([]);
  const [installedSkills, setInstalledSkills] = useState<string[]>([]);
  const [applyingPresetId, setApplyingPresetId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Dialog states
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [dirtyConfirm, setDirtyConfirm] = useState<{
    message: string;
    payload: Parameters<typeof leafOrchApi.start>[0];
  } | null>(null);
  const [agentModal, setAgentModal] = useState<{
    kind: "handoff" | "promote" | "resolve" | "reassign";
    title: string;
    allowAuto: boolean;
    autoLabel?: string;
    task?: OrchTask;
  } | null>(null);
  const [pickedAgent, setPickedAgent] = useState<string>("");
  const [messageOpen, setMessageOpen] = useState(false);
  const [messageTo, setMessageTo] = useState("leader");
  const [messageBody, setMessageBody] = useState("");
  const [integrateOpen, setIntegrateOpen] = useState(false);
  const [integrateApply, setIntegrateApply] = useState(false);
  const [integrateTestCmd, setIntegrateTestCmd] = useState("");
  const [confirmAction, setConfirmAction] = useState<
    "cleanup" | "cancel" | null
  >(null);

  // New Project form state
  const [gameSetupOpen, setGameSetupOpen] = useState(false);
  const [nvidiaKey, setNvidiaKey] = useState("");
  const [includeBlender, setIncludeBlender] = useState(false);
  const [gameSetupBusy, setGameSetupBusy] = useState(false);
  const [npGoal, setNpGoal] = useState("");
  const [npRepo, setNpRepo] = useState("");
  const [npTitle, setNpTitle] = useState("");
  const [npLeader, setNpLeader] = useState("");
  const [npAutonomy, setNpAutonomy] = useState<string>("semi");
  const [npPermissions, setNpPermissions] = useState<string>("workspace-edit");
  const [npConcurrency, setNpConcurrency] = useState("");
  const [npTestCmd, setNpTestCmd] = useState("");

  // Settings form state
  const [cfgRepo, setCfgRepo] = useState("");
  const [cfgPriority, setCfgPriority] = useState("");
  const [cfgWorkerPool, setCfgWorkerPool] = useState("");
  const [cfgAutonomy, setCfgAutonomy] = useState("semi");
  const [cfgPermissions, setCfgPermissions] = useState("workspace-edit");
  const [cfgConcurrency, setCfgConcurrency] = useState("3");
  const [cfgTestCmd, setCfgTestCmd] = useState("");
  const [cfgCooldown, setCfgCooldown] = useState("300");
  const [cfgTurnTimeout, setCfgTurnTimeout] = useState("900");
  const [cfgRestoreLeader, setCfgRestoreLeader] = useState(true);
  const [cfgAutoIntegrate, setCfgAutoIntegrate] = useState(false);
  const [cfgApplyToBase, setCfgApplyToBase] = useState(false);

  const act = useCallback(
    async <T,>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
      setBusy(label);
      setError(null);
      try {
        return await fn();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        toast.error(msg);
        return undefined;
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  const loadProjects = useCallback(async () => {
    try {
      const r = await leafOrchApi.list();
      setProjects(r.projects ?? []);
      setHealth(r.health ?? []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setProjects((prev) => prev ?? []);
    }
  }, []);

  const loadStatus = useCallback(async (id: string) => {
    try {
      const next = await leafOrchApi.status(id);
      setStatus(next);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const loadDoctor = useCallback(
    (live = false) =>
      act(
        live
          ? "Checking every agent's sign-in (this can take a minute)…"
          : "Checking agents…",
        async () => {
          const rows = await leafOrchApi.doctor(live);
          setDoctor(rows);
          const r = await leafOrchApi.list();
          setHealth(r.health ?? []);
        },
      ),
    [act],
  );

  const hydrateConfigForm = useCallback((c: OrchConfig) => {
    setConfig(c);
    setCfgPriority(c.priority.map(candidateLabel).join(", "));
    setCfgWorkerPool(c.worker_pool.join(", "));
    setCfgAutonomy(c.autonomy);
    setCfgPermissions(c.permissions);
    setCfgConcurrency(String(c.max_concurrency));
    setCfgTestCmd(c.test_cmd ?? "");
    setCfgCooldown(String(c.default_cooldown_sec));
    setCfgTurnTimeout(String(c.turn_timeout_sec));
    setCfgRestoreLeader(c.restore_original_leader);
    setCfgAutoIntegrate(c.auto_integrate);
    setCfgApplyToBase(c.apply_to_base_branch);
  }, []);

  const loadConfig = useCallback(
    (repo?: string) =>
      act("Loading orchestrator settings…", async () => {
        const c = await leafOrchApi.config(repo?.trim() || undefined);
        hydrateConfigForm(c);
      }),
    [act, hydrateConfigForm],
  );

  const loadVoiceStatus = useCallback(async () => {
    const s = await voice.checkStatus();
    if (s) setVoiceStatus(s);
  }, [voice]);

  const loadEcosystem = useCallback(async () => {
    const [mcps, skills] = await Promise.all([
      mcpApi.getAllServers().catch(() => ({})),
      skillsApi.getInstalled().catch(() => []),
    ]);
    setInstalledMcps(Object.keys(mcps ?? {}));
    setInstalledSkills((skills ?? []).map((s) => s.name));
  }, []);

  useEffect(() => {
    void loadEcosystem();
  }, [loadEcosystem]);

  useEffect(() => {
    if (openNewProjectNonce > 0) {
      setProjectId(null);
      setTab("projects");
      setNpAutonomy(config?.autonomy ?? "semi");
      setNpPermissions(config?.permissions ?? "workspace-edit");
      setNpGoal(initialGoal);
      setNewProjectOpen(true);
    }
  }, [openNewProjectNonce, initialGoal]);

  const handleApplyPreset = async (preset: GraniteStackPreset) => {
    setApplyingPresetId(preset.id);
    const toastId = toast.loading(`Applying “${preset.name}”…`);
    try {
      const res = await applyGranitePreset(preset);
      await loadEcosystem();
      if (res.orchUpdated) {
        await loadConfig(cfgRepo);
      }
      const summary = [
        res.mcpsInstalled.length ? `${res.mcpsInstalled.length} MCP(s)` : "",
        res.reposAdded.length ? `${res.reposAdded.length} skill repo(s)` : "",
        res.orchUpdated ? "orchestrator tuned" : "",
      ]
        .filter(Boolean)
        .join(", ");
      toast.success(
        `${preset.name} ready${summary ? ` (${summary})` : " (already installed)"}`,
        { id: toastId },
      );
    } catch (e) {
      toast.error(
        `Failed to apply preset: ${e instanceof Error ? e.message : String(e)}`,
        { id: toastId },
      );
    } finally {
      setApplyingPresetId(null);
    }
  };

  const handleSyncAllToAgents = async () => {
    await act("Syncing MCPs & Claude Skills to all agents…", async () => {
      await Promise.all([
        mcpApi.resyncToApps().catch(() => []),
        skillsApi.resyncToApps().catch(() => []),
      ]);
      await loadEcosystem();
      toast.success("Synced all MCP servers and skills across your agents.");
    });
  };

  // Initial & tab-change loading
  useEffect(() => {
    if (projectId) {
      void loadStatus(projectId);
    } else if (tab === "projects") {
      void loadProjects();
    } else if (tab === "agents") {
      if (!doctor) void loadDoctor(false);
    } else if (tab === "settings") {
      if (!config) void loadConfig(cfgRepo);
      void loadVoiceStatus();
    }
  }, [tab, projectId]);

  // Reload voice status when model changes
  useEffect(() => {
    if (tab === "settings") {
      void loadVoiceStatus();
    }
  }, [voice.model, tab, loadVoiceStatus]);

  // Live 2s polling while viewing projects list or a project detail (matches Leaf)
  useEffect(() => {
    let polling = false;
    const timer = window.setInterval(() => {
      if (busy || polling) return;
      if (!projectId && tab !== "projects") return;
      polling = true;
      const p = projectId ? loadStatus(projectId) : loadProjects();
      void p.finally(() => {
        polling = false;
      });
    }, 2000);
    return () => window.clearInterval(timer);
  }, [busy, projectId, tab, loadStatus, loadProjects]);

  const refresh = () => {
    if (projectId) void loadStatus(projectId);
    else if (tab === "projects") void loadProjects();
    else if (tab === "agents") void loadDoctor(false);
    else {
      void loadConfig(cfgRepo);
      void loadVoiceStatus();
    }
  };

  // ─── New Project ──────────────────────────────────────────────────────────

  const pickRepoFolder = async (setter: (p: string) => void) => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: "Select Git Repository Folder",
      });
      if (typeof selected === "string" && selected.trim()) {
        setter(selected.trim());
      }
    } catch {
      // cancelled
    }
  };

  const openNewProjectDialog = () => {
    setNpAutonomy(config?.autonomy ?? "semi");
    setNpPermissions(config?.permissions ?? "workspace-edit");
    setNpGoal("");
    setNpTitle("");
    setNpLeader("");
    setNpConcurrency("");
    setNpTestCmd("");
    setNewProjectOpen(true);
  };

  const handleRunGameTeamSetup = async () => {
    setGameSetupBusy(true);
    const toastId = toast.loading(
      "Configuring OpenCode + NVIDIA GLM-5.3-Flash + Godot MCP stack…",
    );
    try {
      const res = await setupGodotGameTeam({
        nvidiaApiKey: nvidiaKey,
        includeBlender,
      });
      await Promise.all([loadEcosystem(), refresh()]);
      if (res.errors.length > 0) {
        toast.warning(
          `Setup finished with ${res.errors.length} warning(s): ${res.errors[0]}`,
          { id: toastId },
        );
      } else {
        toast.success(
          "Ready to vibecode! OpenCode (NVIDIA GLM-5.3-Flash) + Godot MCPs configured.",
          { id: toastId },
        );
        setNvidiaKey("");
        setGameSetupOpen(false);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e), { id: toastId });
    } finally {
      setGameSetupBusy(false);
    }
  };

  const submitNewProject = async (allowDirty = false, overridePayload?: Parameters<typeof leafOrchApi.start>[0]) => {
    const rawGoal = overridePayload ? overridePayload.goal : npGoal.trim();
    const expandedGoal = /^\/godot\b/i.test(rawGoal)
      ? `Implement this Godot 4 C# (.NET 8) game feature cleanly using modular scenes and typed C# signals. Use connected Godot MCP and Context7 Godot 4 docs when helpful, verify with \`dotnet build\`, and keep diffs clean for team Git collaboration.\n\nFeature: ${rawGoal.replace(/^\/godot\s*/i, "").trim()}`
      : /^\/asset\b/i.test(rawGoal)
        ? `Create or update this 3D/2D game asset (using Blender MCP if 3D, exporting clean .glb/.gltf with proper scale and origin) and wire it into the Godot 4 scene cleanly.\n\nAsset request: ${rawGoal.replace(/^\/asset\s*/i, "").trim()}`
        : /^\/fix\b/i.test(rawGoal)
          ? `Diagnose and fix this Godot 4 C# bug cleanly. Inspect relevant scenes, C# scripts, signals, and project settings, apply a minimal verified fix, run \`dotnet build\`, and summarize the root cause.\n\nBug: ${rawGoal.replace(/^\/fix\s*/i, "").trim()}`
          : rawGoal;

    const targetRepo = overridePayload ? overridePayload.repo : npRepo.trim();

    // Automatically inject Admin's shared Game Idea & AI File Restrictions from `.granite/`
    let finalGoal = expandedGoal;
    if (targetRepo) {
      try {
        const [teamCfg, ghAuth] = await Promise.all([
          githubTeamApi.loadTeamPolicy(targetRepo).catch(() => null),
          githubTeamApi.getAuth().catch(() => null),
        ]);
        const contextParts: string[] = [];
        if (teamCfg?.game_idea.trim()) {
          contextParts.push(
            `## Admin Game Idea & Direction\n${teamCfg.game_idea.trim()}`,
          );
        }
        if (teamCfg && !ghAuth?.is_admin) {
          const protectedPaths = teamCfg.policy.admin_only_paths ?? [];
          if (protectedPaths.length > 0) {
            contextParts.push(
              `## Protected Admin-Only Files (DO NOT MODIFY)\n${protectedPaths.map((p) => `- ${p}`).join("\n")}`,
            );
          }
          const loginKey = ghAuth?.login?.toLowerCase() ?? "";
          const allowed = loginKey
            ? teamCfg.policy.member_allowed_paths?.[loginKey] ?? []
            : [];
          if (allowed.length > 0) {
            contextParts.push(
              `## Your Allowed AI Edit Scope (@${ghAuth?.login})\nOnly create or modify files matching: ${allowed.join(", ")}`,
            );
          }
        }
        if (ghAuth?.signed_in && ghAuth.game_repo) {
          const recentChat = await githubTeamApi
            .listAiChat(ghAuth.game_repo, 12)
            .catch(() => []);
          if (recentChat.length > 0) {
            const formatted = recentChat
              .map(
                (m) =>
                  `- [${m.is_ai ? "AI" : "Team"} @${m.author}]: ${m.body}`,
              )
              .join("\n");
            contextParts.push(
              `## Shared Team AI Group Chat (Live across all 4 PCs)\nUse this context from your teammates' AIs (and if you have the \`ai_chat_post\` tool, post any new C# signals, scene paths, or questions back to the group chat):\n${formatted}`,
            );
          }
        }
        if (contextParts.length > 0) {
          finalGoal = `${expandedGoal}\n\n---\n${contextParts.join("\n\n")}`;
        }
      } catch {
        // non-fatal
      }
    }

    const payload: Parameters<typeof leafOrchApi.start>[0] = overridePayload
      ? { ...overridePayload, goal: finalGoal, allowDirty }
      : {
          repo: targetRepo,
          goal: finalGoal,
          title: npTitle.trim() || undefined,
          leader: npLeader || undefined,
          autonomy: npAutonomy,
          permissions: npPermissions,
          concurrency: npConcurrency.trim()
            ? Number(npConcurrency.trim())
            : undefined,
          testCmd: npTestCmd.trim() || undefined,
          allowDirty,
        };

    if (!payload.goal || !payload.repo) {
      toast.error("Both project goal and repository folder are required.");
      return;
    }

    setBusy("Starting project (the leader is planning)…");
    setError(null);
    try {
      const created = await leafOrchApi.start(payload);
      setNewProjectOpen(false);
      setDirtyConfirm(null);
      toast.success(`Started “${created.title}”`);
      setTab("projects");
      setProjectId(created.id);
      await loadStatus(created.id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!allowDirty && /dirty|uncommitted|clean/i.test(msg)) {
        setDirtyConfirm({ message: msg, payload });
      } else {
        setError(msg);
        toast.error(msg);
      }
    } finally {
      setBusy(null);
    }
  };

  // ─── Project Actions ──────────────────────────────────────────────────────

  const project = status?.project ?? null;
  const tasks = status?.tasks ?? [];

  const runProjectAction = async (
    label: string,
    fn: () => Promise<unknown>,
    successMsg?: string,
  ) => {
    const res = await act(label, fn);
    if (res !== undefined) {
      if (successMsg) toast.success(successMsg);
      if (projectId) await loadStatus(projectId);
    }
  };

  const handlePauseResume = () => {
    if (!project) return;
    if (project.status === "paused") {
      void runProjectAction(
        "Resuming project…",
        () => leafOrchApi.resume(project.id),
        "Project resumed",
      );
    } else {
      void runProjectAction(
        "Pausing project…",
        () => leafOrchApi.pause(project.id),
        "Project paused",
      );
    }
  };

  const submitAgentModal = async () => {
    if (!agentModal || !project) return;
    const chosen = pickedAgent.trim();
    if (!agentModal.allowAuto && !chosen) {
      toast.error("Please choose an agent.");
      return;
    }
    const modal = agentModal;
    setAgentModal(null);

    if (modal.kind === "handoff") {
      await runProjectAction(
        "Handing off leadership…",
        () => leafOrchApi.handoff(project.id, chosen || undefined),
        "Leadership handed off",
      );
    } else if (modal.kind === "promote") {
      await runProjectAction(
        `Promoting ${chosen}…`,
        () => leafOrchApi.promote(project.id, chosen),
        `Promoted ${chosen} to leader`,
      );
    } else if (modal.kind === "resolve") {
      await runProjectAction(
        "Asking agent to resolve conflicts…",
        () => leafOrchApi.resolve(project.id, chosen || undefined),
        "Conflict resolution task queued",
      );
    } else if (modal.kind === "reassign" && modal.task) {
      await runProjectAction(
        `Reassigning task to ${chosen}…`,
        () => leafOrchApi.reassign(modal.task!.id, chosen),
        `Task reassigned to ${chosen}`,
      );
    }
  };

  const submitMessage = async () => {
    if (!project || !messageBody.trim()) return;
    const to = messageTo;
    const body = messageBody.trim();
    setMessageOpen(false);
    setMessageBody("");
    await runProjectAction(
      "Sending message…",
      () => leafOrchApi.message(project.id, to, body),
      "Message sent",
    );
  };

  const submitIntegrate = async () => {
    if (!project) return;
    const apply = integrateApply;
    const cmd = integrateTestCmd.trim() || undefined;
    setIntegrateOpen(false);
    await runProjectAction(
      "Integrating and running tests…",
      () => leafOrchApi.integrate(project.id, apply, cmd),
      "Integration finished",
    );
  };

  const saveSettings = async () => {
    const concurrency = Number(cfgConcurrency);
    const cooldown = Number(cfgCooldown);
    const turnTimeout = Number(cfgTurnTimeout);
    if (!Number.isFinite(concurrency) || concurrency <= 0) {
      toast.error("Max concurrency must be a positive number.");
      return;
    }
    if (!Number.isFinite(cooldown) || cooldown <= 0) {
      toast.error("Default cooldown must be a positive number.");
      return;
    }
    if (!Number.isFinite(turnTimeout) || turnTimeout <= 0) {
      toast.error("Turn timeout must be a positive number.");
      return;
    }

    const updated = await act("Saving orchestrator settings…", () =>
      leafOrchApi.setConfig({
        repo: cfgRepo.trim() || undefined,
        priority: cfgPriority.trim(),
        workerPool: cfgWorkerPool.trim(),
        autonomy: cfgAutonomy,
        permissions: cfgPermissions,
        concurrency: Math.round(concurrency),
        testCmd: cfgTestCmd.trim(),
        cooldown: Math.round(cooldown),
        turnTimeout: Math.round(turnTimeout),
        restoreLeader: cfgRestoreLeader,
        autoIntegrate: cfgAutoIntegrate,
        applyToBase: cfgApplyToBase,
      }),
    );
    if (updated) {
      hydrateConfigForm(updated);
      toast.success("Orchestrator settings saved.");
    }
  };

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <>
      <AppPageHeader
        leading={
          projectId ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => {
                setProjectId(null);
                setStatus(null);
              }}
              aria-label="Back to projects"
              className="h-8 w-8"
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>
          ) : undefined
        }
        icon={!projectId ? <Gamepad2 className="h-5 w-5" strokeWidth={1.5} /> : undefined}
        title={projectId && project ? project.title : "Granite Game Studio"}
        subtitle={
          projectId && project
            ? `${project.leader_agent}${project.leader_model ? `:${project.leader_model}` : ""}`
            : "Godot + OpenCode (NVIDIA GLM-5.3-Flash) multi-agent vibecoding"
        }
        actions={
          <div className="flex items-center gap-2">
            <VoiceControl />
            {!projectId && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setGameSetupOpen(true)}
                className="h-8 gap-1.5"
              >
                <KeyRound className="h-3.5 w-3.5 text-emerald-500" />
                <span>Setup NVIDIA Key</span>
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={refresh}
              disabled={Boolean(busy)}
              className="h-8 gap-1.5"
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", busy && "animate-spin")}
              />
              <span>Refresh</span>
            </Button>
            {!projectId && (
              <Button
                type="button"
                size="sm"
                onClick={openNewProjectDialog}
                className="h-8 gap-1.5"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New Task</span>
              </Button>
            )}
          </div>
        }
      />

      {!projectId && (
        <div className="shrink-0 border-b border-border px-6 pt-1">
          <PageTabs
            size="sm"
            aria-label="Orchestrator sections"
            idPrefix="leaf-orch"
            controls="main-content"
            value={tab}
            onValueChange={(v) => setTab(v as OrchTab)}
            items={[
              { value: "projects", label: "Projects" },
              { value: "agents", label: "Agents" },
              { value: "settings", label: "Settings & Voice" },
            ]}
          />
        </div>
      )}

      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable px-6 py-5"
      >
        {busy && (
          <div className="mb-4 flex items-center gap-2 rounded-lg border border-border bg-subtle/60 px-3.5 py-2.5 text-sm text-fg-1">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            <span>{busy}</span>
          </div>
        )}

        {error && (
          <div className="mb-4 flex items-start justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-600 dark:text-red-400">
            <span className="whitespace-pre-wrap">{error}</span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-xs"
              onClick={() => setError(null)}
            >
              Dismiss
            </Button>
          </div>
        )}

        {/* ─── PROJECT DETAIL VIEW ─────────────────────────────────────────── */}
        {projectId ? (
          !project ? (
            <div className="flex items-center gap-2 py-12 text-sm text-fg-3">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Loading project…</span>
            </div>
          ) : (
            <div className="space-y-6 pb-8">
              {/* Overview Card */}
              <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <StatusBadge status={project.status} />
                    <span className="text-sm font-medium text-fg-1">
                      Leader: {candidateLabel({ agent: project.leader_agent, model: project.leader_model })}
                    </span>
                    <span className="text-xs text-fg-3">
                      Epoch {project.leadership_epoch} · {project.autonomy} · {project.permissions} · max {project.max_concurrency} workers
                    </span>
                  </div>
                  <span className="text-xs text-fg-3">
                    Updated {ago(project.updated_at)}
                  </span>
                </div>

                <p className="text-sm text-fg-1 whitespace-pre-wrap">
                  {project.goal}
                </p>

                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-3">
                  <span>Repo: {project.repo_path}</span>
                  <span>
                    Branches: {project.base_branch} ← {project.integration_branch}
                  </span>
                  {project.test_cmd && <span>Tests: {project.test_cmd}</span>}
                </div>

                {project.error && (
                  <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
                    {project.error}
                  </div>
                )}

                {(() => {
                  const directAnswers = (status?.messages ?? []).filter(
                    (m) => m.msg_type === "answer",
                  );
                  if (directAnswers.length === 0) return null;
                  const latest = directAnswers[directAnswers.length - 1];
                  return (
                    <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/[0.06] p-3.5 space-y-1.5">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                        <Crown className="h-3.5 w-3.5" />
                        <span>
                          Leader Direct Answer ({project.leader_agent}) — no
                          workers needed
                        </span>
                      </div>
                      <p className="whitespace-pre-wrap text-sm text-fg-1">
                        {latest.body}
                      </p>
                    </div>
                  );
                })()}

                {/* Action Toolbar (every Leaf project action) */}
                <div className="flex flex-wrap gap-2 pt-2 border-t border-border">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handlePauseResume}
                    disabled={Boolean(busy)}
                    className="h-8 gap-1.5"
                  >
                    {project.status === "paused" ? (
                      <>
                        <Play className="h-3.5 w-3.5" />
                        Resume
                      </>
                    ) : (
                      <>
                        <Pause className="h-3.5 w-3.5" />
                        Pause
                      </>
                    )}
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busy)}
                    onClick={() => {
                      setPickedAgent("");
                      setAgentModal({
                        kind: "handoff",
                        title: `Hand off leadership from ${project.leader_agent}`,
                        allowAuto: true,
                        autoLabel: "Next available by priority",
                      });
                    }}
                    className="h-8 gap-1.5"
                  >
                    <ArrowRightLeft className="h-3.5 w-3.5" />
                    Hand off
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busy)}
                    onClick={() => {
                      setPickedAgent(ORCH_AGENTS[0]);
                      setAgentModal({
                        kind: "promote",
                        title: "Promote agent to leader",
                        allowAuto: false,
                      });
                    }}
                    className="h-8 gap-1.5"
                  >
                    <Crown className="h-3.5 w-3.5" />
                    Promote
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busy)}
                    onClick={() => {
                      setMessageTo("leader");
                      setMessageBody("");
                      setMessageOpen(true);
                    }}
                    className="h-8 gap-1.5"
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                    Message
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busy)}
                    onClick={() => {
                      setIntegrateApply(false);
                      setIntegrateTestCmd(project.test_cmd ?? "");
                      setIntegrateOpen(true);
                    }}
                    className="h-8 gap-1.5"
                  >
                    <GitMerge className="h-3.5 w-3.5" />
                    Integrate
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busy)}
                    onClick={() => {
                      setPickedAgent("");
                      setAgentModal({
                        kind: "resolve",
                        title: "Resolve merge conflicts with",
                        allowAuto: true,
                        autoLabel: "The leader",
                      });
                    }}
                    className="h-8 gap-1.5"
                  >
                    <Wrench className="h-3.5 w-3.5" />
                    Resolve conflicts
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busy)}
                    onClick={() => setConfirmAction("cleanup")}
                    className="h-8 gap-1.5"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Clean up
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={Boolean(busy)}
                    onClick={() => setConfirmAction("cancel")}
                    className="h-8 gap-1.5"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Cancel
                  </Button>
                </div>
              </div>

              {/* Tasks Board */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-fg-1">
                    Tasks ({taskSummary(tasks).done}/{taskSummary(tasks).total} completed)
                  </h2>
                </div>
                {tasks.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-fg-3">
                    No tasks yet — the leader is planning or waiting.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {tasks.map((task) => {
                      const pct = Math.max(
                        0,
                        Math.min(100, Number.isFinite(task.progress_pct) ? task.progress_pct : 0),
                      );
                      return (
                        <div
                          key={task.id}
                          className="rounded-xl border border-border bg-surface p-3.5 space-y-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <StatusBadge status={task.status} />
                              <span className="font-medium text-sm text-fg-1 truncate">
                                {task.title}
                              </span>
                              <span className="text-xs text-fg-3">
                                ({task.role})
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-xs text-fg-2">
                                {candidateLabel({
                                  agent: task.assigned_agent,
                                  model: task.assigned_model,
                                })}
                              </span>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-7 gap-1 px-2 text-xs"
                                disabled={Boolean(busy)}
                                onClick={() => {
                                  setPickedAgent(task.assigned_agent || ORCH_AGENTS[0]);
                                  setAgentModal({
                                    kind: "reassign",
                                    title: `Reassign “${task.title}”`,
                                    allowAuto: false,
                                    task,
                                  });
                                }}
                              >
                                <UserCog className="h-3.5 w-3.5" />
                                Reassign
                              </Button>
                            </div>
                          </div>

                          {/* Progress bar */}
                          <div className="flex items-center gap-3">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-subtle">
                              <div
                                className="h-full rounded-full bg-primary transition-all"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="text-xs tabular-nums text-fg-3 w-9 text-right">
                              {Math.round(pct)}%
                            </span>
                          </div>

                          {task.description && (
                            <p className="text-xs text-fg-2 line-clamp-2">
                              {task.description}
                            </p>
                          )}

                          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-fg-3">
                            {task.branch_name && <span>Branch: {task.branch_name}</span>}
                            <span>Attempts: {task.attempts}</span>
                            <span>Updated {ago(task.updated_at)}</span>
                          </div>

                          {task.result_summary && (
                            <p className="text-xs text-emerald-600 dark:text-emerald-400">
                              {task.result_summary}
                            </p>
                          )}
                          {task.error && (
                            <p className="text-xs text-red-600 dark:text-red-400">
                              {task.error}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Leadership History, Messages, Activity */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-border bg-surface p-4 space-y-2.5">
                  <h3 className="text-sm font-semibold text-fg-1 flex items-center gap-1.5">
                    <MessageSquare className="h-4 w-4 text-fg-2" />
                    Messages ({status?.messages.length ?? 0})
                  </h3>
                  {!status?.messages.length ? (
                    <p className="text-xs text-fg-3">No messages yet.</p>
                  ) : (
                    <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                      {status.messages.slice(-20).reverse().map((m) => (
                        <div
                          key={m.id}
                          className="rounded-lg border border-border/60 bg-subtle/40 p-2.5 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between text-fg-3">
                            <span className="font-medium text-fg-1">
                              {m.from_actor} → {m.to_actor}
                            </span>
                            <span>{ago(m.created_at)}</span>
                          </div>
                          <p className="text-fg-2 whitespace-pre-wrap">{m.body}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-border bg-surface p-4 space-y-2.5">
                  <h3 className="text-sm font-semibold text-fg-1 flex items-center gap-1.5">
                    <Activity className="h-4 w-4 text-fg-2" />
                    Activity & Hand-offs
                  </h3>
                  {status?.leadership_history && status.leadership_history.length > 0 && (
                    <div className="space-y-1.5 pb-2 border-b border-border">
                      {status.leadership_history.map((h, i) => (
                        <div key={i} className="text-xs text-fg-2 flex items-center justify-between gap-2">
                          <span>
                            {h.from_agent ?? "?"} → {h.to_agent ?? "?"}
                            {h.reason ? ` (${h.reason})` : ""}
                          </span>
                          <span className="text-fg-3 shrink-0">{ago(h.created_at)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {!status?.events.length ? (
                    <p className="text-xs text-fg-3">No events recorded yet.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                      {status.events.slice(-25).reverse().map((ev) => (
                        <div
                          key={ev.id}
                          className="flex items-start justify-between gap-2 text-xs"
                        >
                          <span className="text-fg-2">
                            <span className="font-medium text-fg-1">{ev.kind}</span>{" "}
                            {ev.detail}
                          </span>
                          <span className="text-fg-3 shrink-0">
                            {ago(ev.created_at)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )
        ) : tab === "projects" ? (
          /* ─── PROJECTS LIST TAB ─────────────────────────────────────────── */
          <div className="space-y-5 pb-8">
            {/* Connected Granite Ecosystem & One-Click Stack Presets */}
            <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-fg-1 flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5 text-primary" />
                    Connected Agent Stack
                  </span>
                  <Badge variant="outline" className="h-5 text-[11px]">
                    {installedMcps.length} MCPs
                  </Badge>
                  <Badge variant="outline" className="h-5 text-[11px]">
                    {installedSkills.length} Skills
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {onNavigate && (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 gap-1 px-2.5 text-xs"
                        onClick={() => onNavigate("mcpBrowser")}
                      >
                        <Compass className="h-3 w-3" />
                        MCP Browser
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 gap-1 px-2.5 text-xs"
                        onClick={() => onNavigate("skillBrowser")}
                      >
                        <BookMarked className="h-3 w-3" />
                        Skill Browser
                      </Button>
                    </>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busy)}
                    className="h-7 gap-1 px-2.5 text-xs"
                    onClick={() => void handleSyncAllToAgents()}
                  >
                    <RefreshCw className="h-3 w-3" />
                    Sync to Agents
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {GRANITE_STACK_PRESETS.map((preset) => {
                  const isApplying = applyingPresetId === preset.id;
                  const readyCount = preset.mcpIds.filter((id) =>
                    installedMcps.includes(id),
                  ).length;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={Boolean(applyingPresetId)}
                      onClick={() => void handleApplyPreset(preset)}
                      className="text-left rounded-lg border border-border/80 bg-subtle/40 p-2.5 transition-colors hover:border-primary/50 hover:bg-subtle space-y-1"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-medium text-fg-1 truncate">
                          {preset.name}
                        </span>
                        {isApplying ? (
                          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-primary" />
                        ) : (
                          <span className="text-[10px] text-fg-3 shrink-0">
                            {readyCount}/{preset.mcpIds.length} MCPs
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-fg-3 line-clamp-1">
                        {preset.tagline}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            {projects === null ? (
              <div className="flex items-center gap-2 py-12 text-sm text-fg-3">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Loading projects…</span>
              </div>
            ) : projects.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border p-10 text-center space-y-3">
                <Gamepad2 className="mx-auto h-8 w-8 text-fg-3" />
                <div className="space-y-1">
                  <p className="text-sm font-medium text-fg-1">
                    Ready to vibecode your Godot game
                  </p>
                  <p className="text-xs text-fg-3 max-w-md mx-auto">
                    First-time teammate? Click <strong>Setup NVIDIA Key</strong> to configure OpenCode with GLM-5.3-Flash and Godot MCPs automatically, then start a task on your shared Git repo.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setGameSetupOpen(true)}
                    className="gap-1.5"
                  >
                    <KeyRound className="h-3.5 w-3.5 text-emerald-500" />
                    Setup NVIDIA Key
                  </Button>
                  <Button type="button" size="sm" onClick={openNewProjectDialog} className="gap-1.5">
                    <Plus className="h-3.5 w-3.5" />
                    New Game Task
                  </Button>
                </div>
              </div>
            ) : (
              projects.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setProjectId(p.id)}
                  className="w-full text-left rounded-xl border border-border bg-surface p-4 transition-colors hover:bg-subtle/60 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <StatusBadge status={p.status} />
                      <span className="font-semibold text-sm text-fg-1 truncate">
                        {p.title}
                      </span>
                    </div>
                    <span className="text-xs text-fg-3">
                      {ago(p.updated_at)}
                    </span>
                  </div>
                  <p className="text-xs text-fg-2 line-clamp-2">{p.goal}</p>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-fg-3">
                    <span>
                      Leader: {candidateLabel({ agent: p.leader_agent, model: p.leader_model })}
                    </span>
                    <span>Repo: {p.repo_path}</span>
                    <span>
                      {p.autonomy} · {p.permissions}
                    </span>
                  </div>
                </button>
              ))
            )}
          </div>
        ) : tab === "agents" ? (
          /* ─── AGENTS TAB ────────────────────────────────────────────────── */
          <div className="space-y-6 pb-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-fg-1">
                  Agent Readiness & Sign-in
                </h2>
                <p className="text-xs text-fg-3">
                  Checks installed CLIs, headless support, authentication, and cooldown status.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={Boolean(busy)}
                  onClick={() => void handleSyncAllToAgents()}
                  className="gap-1.5"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Sync MCPs & Skills
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={Boolean(busy)}
                  onClick={() => void loadDoctor(false)}
                >
                  Quick Check
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={Boolean(busy)}
                  onClick={() => void loadDoctor(true)}
                  className="gap-1.5"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Live Sign-in Check
                </Button>
              </div>
            </div>

            {/* Doctor rows */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {(doctor ?? []).map((row) => {
                const h = health.find((x) => x.agent === row.agent);
                const cooldownLeft = left(h?.cooldown_until);
                return (
                  <div
                    key={row.agent}
                    className="rounded-xl border border-border bg-surface p-4 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-sm text-fg-1 capitalize">
                          {candidateLabel(row)}
                        </span>
                        <StatusBadge
                          status={h?.status ?? (row.installed ? "available" : "unavailable")}
                        />
                      </div>
                      {h && h.status !== "available" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 gap-1 px-2 text-xs"
                          disabled={Boolean(busy)}
                          onClick={async () => {
                            await act(`Clearing cooldown for ${row.agent}…`, () =>
                              leafOrchApi.healthReset(row.agent),
                            );
                            await loadDoctor(false);
                          }}
                        >
                          <RotateCcw className="h-3 w-3" />
                          Clear Cooldown
                        </Button>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-2">
                      <span>Installed: {row.installed ? "Yes" : "No"}</span>
                      <span>Headless: {row.headless ? "Yes" : "No"}</span>
                      <span>Auth: {row.authentication}</span>
                      {row.live_ok !== null && (
                        <span>
                          Live: {row.live_ok ? "OK" : "Failed"}
                        </span>
                      )}
                    </div>

                    {cooldownLeft && (
                      <p className="text-xs text-amber-600 dark:text-amber-400">
                        Cooldown: {cooldownLeft}
                        {h?.reason ? ` — ${h.reason}` : ""}
                      </p>
                    )}
                    {(row.limitation || row.detail) && (
                      <p className="text-xs text-fg-3">
                        {row.limitation || row.detail}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          /* ─── SETTINGS & VOICE TAB ──────────────────────────────────────── */
          <div className="space-y-6 pb-8 max-w-3xl">
            {/* Offline Voice Input Card */}
            <div className="rounded-xl border border-border bg-surface p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Mic className="h-4 w-4 text-primary" />
                  <h2 className="text-sm font-semibold text-fg-1">
                    Offline Voice Input (Whisper.cpp)
                  </h2>
                </div>
                <VoiceControl />
              </div>
              <p className="text-xs text-fg-3">
                Press <kbd className="rounded border border-border px-1.5 py-0.5 font-mono text-[11px]">Alt+V</kbd> anywhere in CC Switch (or click any Voice button) to dictate. Speech is transcribed locally on your computer with whisper.cpp — audio never leaves your machine.
              </p>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="leaf-voice-model">Whisper Model</Label>
                  <select
                    id="leaf-voice-model"
                    value={voice.model}
                    onChange={(e) => voice.setModel(e.target.value as LeafVoiceModel)}
                    className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-fg-1"
                  >
                    {LEAF_VOICE_MODELS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={voice.state.kind !== "idle"}
                    onClick={async () => {
                      const ok = await voice.downloadModel();
                      if (ok) await loadVoiceStatus();
                    }}
                    className="h-9 gap-1.5"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {voiceStatus?.model_present
                      ? "Verify / Redownload Model"
                      : "Download Speech Model"}
                  </Button>
                </div>
              </div>

              {voiceStatus && (
                <div className="rounded-lg border border-border/60 bg-subtle/40 p-3 text-xs space-y-1">
                  <div className="flex items-center gap-2 font-medium text-fg-1">
                    {voiceStatus.ready ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                        <span>Ready for offline dictation</span>
                      </>
                    ) : (
                      <span>Setup needed</span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-fg-3">
                    <span>Recorder: {voiceStatus.recorder ?? "missing"}</span>
                    <span>Whisper: {voiceStatus.whisper ?? "missing"}</span>
                    <span>
                      Model ({voiceStatus.model}):{" "}
                      {voiceStatus.model_present
                        ? "Downloaded"
                        : `Not downloaded (${voiceStatus.model_size_mb} MB)`}
                    </span>
                  </div>
                  {voiceStatus.missing.length > 0 && (
                    <p className="text-amber-600 dark:text-amber-400">
                      Missing: {voiceStatus.missing.join(", ")}
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Drag-and-Drop Leaders & Workers Board */}
            <div className="rounded-xl border border-border bg-surface p-5">
              <AiTeamBoard
                repo={cfgRepo}
                onConfigSaved={(saved) => {
                  setConfig(saved);
                  setCfgPriority(saved.priority.map(candidateLabel).join(", "));
                  setCfgWorkerPool((saved.worker_pool ?? []).join(", "));
                  setCfgConcurrency(String(saved.max_concurrency ?? 3));
                  setCfgAutoIntegrate(Boolean(saved.auto_integrate));
                  setCfgRestoreLeader(Boolean(saved.restore_original_leader));
                }}
              />
            </div>

            {/* Orchestrator Settings Card */}
            <div className="rounded-xl border border-border bg-surface p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-fg-1">
                    Orchestrator Configuration
                  </h2>
                  <p className="text-xs text-fg-3">
                    Global defaults or per-repository overrides (`clover orch config`).
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={Boolean(busy)}
                  onClick={() => void saveSettings()}
                >
                  Save Settings
                </Button>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="cfg-repo">Repository Scope (optional, leave empty for global)</Label>
                <div className="flex gap-2">
                  <Input
                    id="cfg-repo"
                    value={cfgRepo}
                    onChange={(e) => setCfgRepo(e.target.value)}
                    placeholder="Global defaults"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void pickRepoFolder((p) => {
                      setCfgRepo(p);
                      void loadConfig(p);
                    })}
                  >
                    <FolderOpen className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void loadConfig(cfgRepo)}
                  >
                    Load
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="cfg-priority">Leadership Priority</Label>
                  <Input
                    id="cfg-priority"
                    value={cfgPriority}
                    onChange={(e) => setCfgPriority(e.target.value)}
                    placeholder="claude, codex, antigravity, opencode"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="cfg-pool">Worker Pool</Label>
                  <Input
                    id="cfg-pool"
                    value={cfgWorkerPool}
                    onChange={(e) => setCfgWorkerPool(e.target.value)}
                    placeholder="claude, codex, opencode"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="cfg-autonomy">Autonomy</Label>
                  <select
                    id="cfg-autonomy"
                    value={cfgAutonomy}
                    onChange={(e) => setCfgAutonomy(e.target.value)}
                    className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-fg-1"
                  >
                    {ORCH_AUTONOMY.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="cfg-perms">Permissions</Label>
                  <select
                    id="cfg-perms"
                    value={cfgPermissions}
                    onChange={(e) => setCfgPermissions(e.target.value)}
                    className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-fg-1"
                  >
                    {ORCH_PERMISSIONS.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="cfg-concurrency">Max Concurrency</Label>
                  <Input
                    id="cfg-concurrency"
                    type="number"
                    min={1}
                    max={16}
                    value={cfgConcurrency}
                    onChange={(e) => setCfgConcurrency(e.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="cfg-test-cmd">Test Command</Label>
                  <Input
                    id="cfg-test-cmd"
                    value={cfgTestCmd}
                    onChange={(e) => setCfgTestCmd(e.target.value)}
                    placeholder="e.g. bun test or pytest"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="cfg-cooldown">Default Cooldown (seconds)</Label>
                  <Input
                    id="cfg-cooldown"
                    type="number"
                    min={1}
                    value={cfgCooldown}
                    onChange={(e) => setCfgCooldown(e.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="cfg-timeout">Turn Timeout (seconds)</Label>
                  <Input
                    id="cfg-timeout"
                    type="number"
                    min={1}
                    value={cfgTurnTimeout}
                    onChange={(e) => setCfgTurnTimeout(e.target.value)}
                  />
                </div>
              </div>

              <div className="space-y-3 pt-2 border-t border-border">
                <div className="flex items-center justify-between">
                  <div>
                    <Label>Restore Original Leader</Label>
                    <p className="text-xs text-fg-3">
                      Return leadership to the original leader after cooldown expires.
                    </p>
                  </div>
                  <Switch
                    checked={cfgRestoreLeader}
                    onCheckedChange={setCfgRestoreLeader}
                  />
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <Label>Auto-Integrate</Label>
                    <p className="text-xs text-fg-3">
                      Automatically merge finished task branches into the integration branch.
                    </p>
                  </div>
                  <Switch
                    checked={cfgAutoIntegrate}
                    onCheckedChange={setCfgAutoIntegrate}
                  />
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <Label>Apply to Base Branch</Label>
                    <p className="text-xs text-fg-3">
                      Apply verified integration branch directly onto the base branch.
                    </p>
                  </div>
                  <Switch
                    checked={cfgApplyToBase}
                    onCheckedChange={setCfgApplyToBase}
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ─── DIALOGS ─────────────────────────────────────────────────────── */}

      {/* New Project Dialog */}
      <Dialog open={newProjectOpen} onOpenChange={setNewProjectOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>New Orchestrator Project</DialogTitle>
            <DialogDescription>
              Ask a question or describe what to build. Simple questions and small edits are handled directly by your Leader; big tasks automatically delegate to your Workers in isolated Git worktrees.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3.5 py-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="np-goal">Goal</Label>
                <div className="flex items-center gap-1.5">
                  {(installedMcps.length > 0 || installedSkills.length > 0) && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 gap-1 px-2 text-[11px] text-primary"
                      onClick={() => {
                        const parts: string[] = [];
                        if (installedMcps.length > 0) {
                          parts.push(
                            `Available MCP servers: ${installedMcps.join(", ")}.`,
                          );
                        }
                        if (installedSkills.length > 0) {
                          parts.push(
                            `Installed skills: ${installedSkills.slice(0, 12).join(", ")}.`,
                          );
                        }
                        const snippet = parts.join(" ");
                        setNpGoal((prev) =>
                          prev.trim()
                            ? `${prev.trim()}\n\n${snippet}`
                            : snippet,
                        );
                      }}
                    >
                      <Sparkles className="h-3 w-3" />
                      Attach MCPs & Skills
                    </Button>
                  )}
                  <VoiceControl
                    compact
                    onTranscript={(text) =>
                      setNpGoal((prev) => prev + joinDictation(prev, text))
                    }
                  />
                </div>
              </div>
              <Textarea
                id="np-goal"
                rows={3}
                value={npGoal}
                onChange={(e) => setNpGoal(e.target.value)}
                placeholder="e.g. /godot Add player dash with coyote time and stamina bar — or /fix or /asset"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="np-repo">Project Folder (Git Repository)</Label>
              <div className="flex gap-2">
                <Input
                  id="np-repo"
                  value={npRepo}
                  onChange={(e) => setNpRepo(e.target.value)}
                  placeholder="/path/to/git/repo"
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void pickRepoFolder(setNpRepo)}
                >
                  <FolderOpen className="h-4 w-4" />
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="np-title">Title (optional)</Label>
                <Input
                  id="np-title"
                  value={npTitle}
                  onChange={(e) => setNpTitle(e.target.value)}
                  placeholder="Auto-generated from goal"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="np-leader">Leader Agent</Label>
                <select
                  id="np-leader"
                  value={npLeader}
                  onChange={(e) => setNpLeader(e.target.value)}
                  className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-fg-1"
                >
                  <option value="">Automatic (by priority)</option>
                  {ORCH_AGENTS.map((a) => {
                    const h = health.find((x) => x.agent === a);
                    return (
                      <option key={a} value={a}>
                        {a}
                        {h && h.status !== "available" ? ` (${h.status})` : ""}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="np-autonomy">Autonomy</Label>
                <select
                  id="np-autonomy"
                  value={npAutonomy}
                  onChange={(e) => setNpAutonomy(e.target.value)}
                  className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-fg-1"
                >
                  {ORCH_AUTONOMY.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="np-perms">Permissions</Label>
                <select
                  id="np-perms"
                  value={npPermissions}
                  onChange={(e) => setNpPermissions(e.target.value)}
                  className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-fg-1"
                >
                  {ORCH_PERMISSIONS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="np-concurrency">Max Concurrency (optional)</Label>
                <Input
                  id="np-concurrency"
                  type="number"
                  min={1}
                  max={16}
                  value={npConcurrency}
                  onChange={(e) => setNpConcurrency(e.target.value)}
                  placeholder="Default"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="np-test">Test Command (optional)</Label>
                <Input
                  id="np-test"
                  value={npTestCmd}
                  onChange={(e) => setNpTestCmd(e.target.value)}
                  placeholder="e.g. npm test"
                />
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setNewProjectOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void submitNewProject(false)}
            >
              Start Project
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Pick Agent Dialog (handoff / promote / resolve / reassign) */}
      <Dialog
        open={Boolean(agentModal)}
        onOpenChange={(open) => !open && setAgentModal(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{agentModal?.title}</DialogTitle>
          </DialogHeader>
          <div className="py-2 space-y-2">
            <Label htmlFor="pick-agent-select">Agent</Label>
            <select
              id="pick-agent-select"
              value={pickedAgent}
              onChange={(e) => setPickedAgent(e.target.value)}
              className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-fg-1"
            >
              {agentModal?.allowAuto && (
                <option value="">{agentModal.autoLabel ?? "Automatic"}</option>
              )}
              {ORCH_AGENTS.map((a) => {
                const h = health.find((x) => x.agent === a);
                return (
                  <option key={a} value={a}>
                    {a}
                    {h && h.status !== "available" ? ` (${h.status})` : ""}
                  </option>
                );
              })}
            </select>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setAgentModal(null)}
            >
              Cancel
            </Button>
            <Button type="button" onClick={() => void submitAgentModal()}>
              Confirm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Message Dialog */}
      <Dialog open={messageOpen} onOpenChange={setMessageOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Message Agent</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="msg-to">Recipient</Label>
              <select
                id="msg-to"
                value={messageTo}
                onChange={(e) => setMessageTo(e.target.value)}
                className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm text-fg-1"
              >
                <option value="leader">
                  Leader ({project?.leader_agent ?? "leader"})
                </option>
                {tasks
                  .filter((t) => t.role !== "leader_slice")
                  .map((t) => (
                    <option key={t.id} value={`worker:${t.id}`}>
                      {t.assigned_agent} · {t.title}
                    </option>
                  ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="msg-body">Message</Label>
                <VoiceControl
                  compact
                  onTranscript={(text) =>
                    setMessageBody((prev) => prev + joinDictation(prev, text))
                  }
                />
              </div>
              <Textarea
                id="msg-body"
                rows={3}
                value={messageBody}
                onChange={(e) => setMessageBody(e.target.value)}
                placeholder="Use the existing auth middleware"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setMessageOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!messageBody.trim()}
              onClick={() => void submitMessage()}
            >
              Send
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Integrate Dialog */}
      <Dialog open={integrateOpen} onOpenChange={setIntegrateOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Integrate Finished Work</DialogTitle>
            <DialogDescription>
              Merge completed task branches into {project?.integration_branch} and run tests.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="flex items-center justify-between">
              <div>
                <Label>Apply to Base Branch ({project?.base_branch})</Label>
                <p className="text-xs text-fg-3">
                  Merge integration branch onto {project?.base_branch} after tests pass.
                </p>
              </div>
              <Switch
                checked={integrateApply}
                onCheckedChange={setIntegrateApply}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="int-test-cmd">Test Command (optional)</Label>
              <Input
                id="int-test-cmd"
                value={integrateTestCmd}
                onChange={(e) => setIntegrateTestCmd(e.target.value)}
                placeholder="Leave empty to use project default"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setIntegrateOpen(false)}
            >
              Cancel
            </Button>
            <Button type="button" onClick={() => void submitIntegrate()}>
              Run Integration
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Uncommitted Changes Confirm */}
      <ConfirmDialog
        isOpen={Boolean(dirtyConfirm)}
        title="Uncommitted changes"
        message={
          dirtyConfirm
            ? `${dirtyConfirm.message}\n\nStart anyway? Agents work in their own worktrees; your uncommitted changes are not touched.`
            : ""
        }
        confirmText="Start anyway"
        cancelText="Cancel"
        variant="info"
        onConfirm={() => {
          if (dirtyConfirm) {
            void submitNewProject(true, dirtyConfirm.payload);
          }
        }}
        onCancel={() => setDirtyConfirm(null)}
      />

      {/* Cleanup / Cancel Confirm */}
      <ConfirmDialog
        isOpen={Boolean(confirmAction)}
        title={
          confirmAction === "cleanup"
            ? "Clean up worktrees"
            : `Cancel “${project?.title ?? "project"}”?`
        }
        message={
          confirmAction === "cleanup"
            ? "Remove this project's agent worktrees and their temporary branches? Integrated work is kept."
            : "Stops every agent working on this project. Branches and worktrees stay until you clean up."
        }
        confirmText={
          confirmAction === "cleanup" ? "Clean up" : "Cancel project"
        }
        cancelText={confirmAction === "cleanup" ? "Cancel" : "Keep running"}
        variant={confirmAction === "cancel" ? "destructive" : "info"}
        onConfirm={() => {
          const action = confirmAction;
          setConfirmAction(null);
          if (!project) return;
          if (action === "cleanup") {
            void runProjectAction(
              "Cleaning up worktrees…",
              () => leafOrchApi.cleanup(project.id),
              "Worktrees cleaned up",
            );
          } else if (action === "cancel") {
            void runProjectAction(
              "Cancelling project…",
              () => leafOrchApi.cancel(project.id),
              "Project cancelled",
            );
          }
        }}
        onCancel={() => setConfirmAction(null)}
      />

      {/* One-Click Game Team Setup Dialog (OpenCode + NVIDIA GLM-5.3-Flash + Godot MCP) */}
      <Dialog open={gameSetupOpen} onOpenChange={setGameSetupOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Gamepad2 className="h-4 w-4 text-primary" />
              Game Team Quick Setup
            </DialogTitle>
            <DialogDescription>
              Paste your NVIDIA API key from{" "}
              <span className="font-mono text-fg-2">build.nvidia.com</span>.
              Granite will configure OpenCode with{" "}
              <span className="font-mono text-fg-2">z-ai/glm-5.3-flash</span>,
              install Godot MCP + live Godot 4 docs, and tune the Orchestrator.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="granite-nvidia-key">NVIDIA API Key</Label>
              <Input
                id="granite-nvidia-key"
                type="password"
                placeholder="nvapi-..."
                value={nvidiaKey}
                onChange={(e) => setNvidiaKey(e.target.value)}
                autoFocus
              />
            </div>

            <div className="flex items-center justify-between rounded-lg border border-border/80 bg-subtle/40 px-3 py-2.5">
              <div className="space-y-0.5 pr-3">
                <Label htmlFor="granite-include-blender" className="text-xs font-medium">
                  Include Blender 3D MCP
                </Label>
                <p className="text-[11px] text-fg-3">
                  Enable if you want OpenCode to generate or edit 3D models in Blender.
                </p>
              </div>
              <Switch
                id="granite-include-blender"
                checked={includeBlender}
                onCheckedChange={setIncludeBlender}
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setGameSetupOpen(false)}
              disabled={gameSetupBusy}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={() => void handleRunGameTeamSetup()}
              disabled={gameSetupBusy || !nvidiaKey.trim()}
              className="gap-1.5"
            >
              {gameSetupBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Configure Everything
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
