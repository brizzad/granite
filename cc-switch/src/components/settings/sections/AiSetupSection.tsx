import { useCallback, useEffect, useMemo, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Bot,
  Check,
  CheckCircle2,
  Crown,
  ExternalLink,
  GripVertical,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Users,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import {
  GRANITE_NVIDIA_MODEL_ID,
  GRANITE_NVIDIA_PROVIDER_ID,
  setupGodotGameTeam,
} from "@/config/granitePresets";
import {
  ORCH_AGENTS,
  candidateLabel,
  leafOrchApi,
  type Candidate,
  type OrchConfig,
  type OrchDoctorRow,
} from "@/lib/api/leaf";
import { providersApi } from "@/lib/api/providers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

type OrchAgentId = (typeof ORCH_AGENTS)[number];

interface AgentMeta {
  id: OrchAgentId;
  label: string;
  tagline: string;
  accent: string;
}

const AGENT_META: Record<OrchAgentId, AgentMeta> = {
  opencode: {
    id: "opencode",
    label: "OpenCode",
    tagline: "NVIDIA GLM-5.3-Flash & multi-provider",
    accent: "text-emerald-500",
  },
  claude: {
    id: "claude",
    label: "Claude Code",
    tagline: "Anthropic Claude CLI",
    accent: "text-amber-500",
  },
  codex: {
    id: "codex",
    label: "Codex",
    tagline: "OpenAI Codex CLI",
    accent: "text-sky-500",
  },
  antigravity: {
    id: "antigravity",
    label: "Antigravity",
    tagline: "Google Gemini / Antigravity CLI",
    accent: "text-violet-500",
  },
};

function getAgentMeta(agent: string): AgentMeta {
  if (agent in AGENT_META) {
    return AGENT_META[agent as OrchAgentId];
  }
  return {
    id: "opencode",
    label: agent,
    tagline: "AI Agent",
    accent: "text-primary",
  };
}

function AgentStatusPill({ row }: { row?: OrchDoctorRow }) {
  if (!row) {
    return (
      <Badge variant="outline" className="h-5 px-1.5 text-[10px] text-fg-3">
        Checking…
      </Badge>
    );
  }
  if (!row.installed) {
    return (
      <Badge
        variant="outline"
        className="h-5 border-border/70 px-1.5 text-[10px] text-fg-3"
      >
        Not installed
      </Badge>
    );
  }
  const authLower = (row.authentication || "").toLowerCase();
  const needsAuth =
    authLower.includes("missing") ||
    authLower.includes("none") ||
    authLower.includes("unauth");
  if (needsAuth) {
    return (
      <Badge
        variant="outline"
        className="h-5 border-amber-500/30 bg-amber-500/10 px-1.5 text-[10px] text-amber-600 dark:text-amber-400"
      >
        Needs key/login
      </Badge>
    );
  }
  return (
    <Badge
      variant="outline"
      className="h-5 border-emerald-500/30 bg-emerald-500/10 px-1.5 text-[10px] text-emerald-600 dark:text-emerald-400"
    >
      Ready
    </Badge>
  );
}

interface SortableLeaderCardProps {
  candidate: Candidate;
  index: number;
  doctorRow?: OrchDoctorRow;
  canRemove: boolean;
  onRemove: () => void;
  onModelChange: (model: string | null) => void;
}

function SortableLeaderCard({
  candidate,
  index,
  doctorRow,
  canRemove,
  onRemove,
  onModelChange,
}: SortableLeaderCardProps) {
  const id = `leader:${candidate.agent}`;
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };
  const meta = getAgentMeta(candidate.agent);
  const [editingModel, setEditingModel] = useState(false);
  const [modelDraft, setModelDraft] = useState(candidate.model ?? "");

  useEffect(() => {
    setModelDraft(candidate.model ?? "");
  }, [candidate.model]);

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "group flex items-center gap-2.5 rounded-lg border border-border bg-background px-3 py-2.5 shadow-xs transition-all",
        index === 0 && "border-amber-500/40 bg-amber-500/[0.04]",
        isDragging && "opacity-40 ring-2 ring-primary",
      )}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={`Drag ${meta.label}`}
        className="cursor-grab touch-none text-fg-3 hover:text-fg-1 active:cursor-grabbing"
      >
        <GripVertical className="h-4 w-4" />
      </button>

      <div
        className={cn(
          "flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-semibold",
          index === 0
            ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
            : "bg-subtle text-fg-2",
        )}
      >
        {index === 0 && <Crown className="h-3 w-3" />}
        <span>{index === 0 ? "#1 Leader" : `#${index + 1} Backup`}</span>
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm font-medium text-fg-1">{meta.label}</span>
          <AgentStatusPill row={doctorRow} />
        </div>
        {editingModel ? (
          <form
            className="mt-1 flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              onModelChange(modelDraft.trim() || null);
              setEditingModel(false);
            }}
          >
            <Input
              value={modelDraft}
              onChange={(e) => setModelDraft(e.target.value)}
              placeholder="Optional model (e.g. nvidia/z-ai/glm-5.3-flash)"
              className="h-7 text-xs"
              autoFocus
            />
            <Button type="submit" size="sm" className="h-7 px-2 text-xs">
              Save
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={() => {
                setModelDraft(candidate.model ?? "");
                setEditingModel(false);
              }}
            >
              Cancel
            </Button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setEditingModel(true)}
            className="mt-0.5 text-left text-[11px] text-fg-3 hover:text-fg-1 hover:underline"
            title="Click to customize model"
          >
            {candidate.model ? `Model: ${candidate.model}` : meta.tagline}
          </button>
        )}
      </div>

      {canRemove && (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="h-7 w-7 shrink-0 text-fg-3 opacity-60 hover:text-red-500 group-hover:opacity-100"
          onClick={onRemove}
          title="Remove from Leaders"
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      )}
    </div>
  );
}

interface SortableWorkerCardProps {
  agent: string;
  doctorRow?: OrchDoctorRow;
  onRemove: () => void;
}

function SortableWorkerCard({
  agent,
  doctorRow,
  onRemove,
}: SortableWorkerCardProps) {
  const id = `worker:${agent}`;
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };
  const meta = getAgentMeta(agent);

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "group flex items-center gap-2.5 rounded-lg border border-border bg-background px-3 py-2.5 shadow-xs transition-all",
        isDragging && "opacity-40 ring-2 ring-primary",
      )}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={`Drag ${meta.label}`}
        className="cursor-grab touch-none text-fg-3 hover:text-fg-1 active:cursor-grabbing"
      >
        <GripVertical className="h-4 w-4" />
      </button>

      <Bot className={cn("h-4 w-4 shrink-0", meta.accent)} />

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm font-medium text-fg-1">{meta.label}</span>
          <AgentStatusPill row={doctorRow} />
        </div>
        <p className="truncate text-[11px] text-fg-3">{meta.tagline}</p>
      </div>

      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="h-7 w-7 shrink-0 text-fg-3 opacity-60 hover:text-red-500 group-hover:opacity-100"
        onClick={onRemove}
        title="Remove from Workers"
      >
        <X className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

function DraggableTrayPill({
  agent,
  doctorRow,
  inLeaders,
  inWorkers,
  onAddLeader,
  onAddWorker,
}: {
  agent: OrchAgentId;
  doctorRow?: OrchDoctorRow;
  inLeaders: boolean;
  inWorkers: boolean;
  onAddLeader: () => void;
  onAddWorker: () => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `tray:${agent}`,
  });
  const meta = getAgentMeta(agent);

  return (
    <div
      ref={setNodeRef}
      className={cn(
        "flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-background/80 px-2.5 py-2 transition-all",
        isDragging && "opacity-40 ring-2 ring-primary",
      )}
    >
      <div
        {...attributes}
        {...listeners}
        className="flex min-w-0 flex-1 cursor-grab items-center gap-2 touch-none active:cursor-grabbing"
        title="Drag into Leaders or Workers"
      >
        <GripVertical className="h-3.5 w-3.5 shrink-0 text-fg-3" />
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-xs font-medium text-fg-1">
              {meta.label}
            </span>
            <AgentStatusPill row={doctorRow} />
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {!inLeaders && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 gap-0.5 px-1.5 text-[11px] text-amber-600 hover:text-amber-700 dark:text-amber-400"
            onClick={onAddLeader}
            title="Add to Leaders"
          >
            <Plus className="h-3 w-3" />
            Leader
          </Button>
        )}
        {!inWorkers && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 gap-0.5 px-1.5 text-[11px] text-primary"
            onClick={onAddWorker}
            title="Add to Workers"
          >
            <Plus className="h-3 w-3" />
            Worker
          </Button>
        )}
        {inLeaders && inWorkers && (
          <span className="px-1.5 text-[10px] text-fg-3">Both</span>
        )}
      </div>
    </div>
  );
}

function DropZoneShell({
  id,
  children,
  className,
}: {
  id: string;
  children: React.ReactNode;
  className?: string;
}) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "rounded-xl border border-border bg-subtle/30 p-3.5 transition-all",
        isOver && "border-primary bg-primary/[0.06] ring-2 ring-primary/30",
        className,
      )}
    >
      {children}
    </div>
  );
}

export interface AiTeamBoardProps {
  /** Optional repo scope for per-repo overrides (empty = global defaults). */
  repo?: string;
  /** Optional callback fired whenever the orchestrator config changes. */
  onConfigSaved?: (cfg: OrchConfig) => void;
  /** Increment to force reload config & doctor status from backend. */
  reloadNonce?: number;
}

/**
 * Reusable drag-and-drop Leaders & Workers board with instant auto-save.
 * Used both in Settings -> AI Setup and in Orchestrator -> Settings.
 */
export function AiTeamBoard({
  repo,
  onConfigSaved,
  reloadNonce = 0,
}: AiTeamBoardProps) {
  const [teamMode, setTeamMode] = useState(false);
  const [leaders, setLeaders] = useState<Candidate[]>([
    {
      agent: "opencode",
      model: `${GRANITE_NVIDIA_PROVIDER_ID}/${GRANITE_NVIDIA_MODEL_ID}`,
    },
  ]);
  const [workers, setWorkers] = useState<string[]>(["opencode"]);
  const [maxConcurrency, setMaxConcurrency] = useState(3);
  const [autoIntegrate, setAutoIntegrate] = useState(true);
  const [restoreLeader, setRestoreLeader] = useState(true);
  const [doctorRows, setDoctorRows] = useState<OrchDoctorRow[]>([]);
  const [hasNvidiaKey, setHasNvidiaKey] = useState(false);

  const [loading, setLoading] = useState(true);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">(
    "idle",
  );
  const [activeDragAgent, setActiveDragAgent] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const loadBoard = useCallback(async () => {
    setLoading(true);
    try {
      const [cfg, doc, providers] = await Promise.all([
        leafOrchApi.config(repo?.trim() || undefined).catch(() => null),
        leafOrchApi.doctor(false).catch(() => [] as OrchDoctorRow[]),
        providersApi.getAll("opencode").catch(() => ({})),
      ]);
      setHasNvidiaKey(
        Boolean((providers as Record<string, unknown>)[GRANITE_NVIDIA_PROVIDER_ID]),
      );
      setDoctorRows(doc);
      if (cfg) {
        setTeamMode(cfg.team_mode ?? true);
        setLeaders(
          cfg.priority && cfg.priority.length > 0
            ? cfg.priority
            : [{ agent: "opencode", model: null }],
        );
        setWorkers(cfg.worker_pool ?? []);
        setMaxConcurrency(cfg.max_concurrency ?? 3);
        setAutoIntegrate(cfg.auto_integrate ?? true);
        setRestoreLeader(cfg.restore_original_leader ?? true);
      }
    } finally {
      setLoading(false);
    }
  }, [repo]);

  useEffect(() => {
    void loadBoard();
  }, [loadBoard, reloadNonce]);

  const doctorByAgent = useMemo(
    () => new Map(doctorRows.map((r) => [r.agent, r])),
    [doctorRows],
  );

  const persistTeam = useCallback(
    async (
      nextLeaders: Candidate[],
      nextWorkers: string[],
      extra?: {
        teamMode?: boolean;
        concurrency?: number;
        autoIntegrate?: boolean;
        restoreLeader?: boolean;
      },
    ) => {
      setSaveState("saving");
      try {
        const priorityStr = nextLeaders.map(candidateLabel).join(", ");
        const workerStr =
          nextWorkers.length > 0 ? nextWorkers.join(", ") : "none";
        const saved = await leafOrchApi.setConfig({
          repo: repo?.trim() || undefined,
          teamMode: extra?.teamMode,
          priority: priorityStr,
          workerPool: workerStr,
          concurrency: extra?.concurrency,
          autoIntegrate: extra?.autoIntegrate,
          restoreLeader: extra?.restoreLeader,
        });
        onConfigSaved?.(saved);
        setSaveState("saved");
        window.setTimeout(() => {
          setSaveState((prev) => (prev === "saved" ? "idle" : prev));
        }, 1800);
      } catch (e) {
        setSaveState("idle");
        toast.error(
          `Could not save AI team: ${e instanceof Error ? e.message : String(e)}`,
        );
        void loadBoard();
      }
    },
    [repo, onConfigSaved, loadBoard],
  );

  const defaultModelFor = useCallback(
    (agent: string): string | null => {
      if (agent === "opencode" && hasNvidiaKey) {
        return `${GRANITE_NVIDIA_PROVIDER_ID}/${GRANITE_NVIDIA_MODEL_ID}`;
      }
      return null;
    },
    [hasNvidiaKey],
  );

  const addLeader = useCallback(
    (agent: string, insertAtIndex?: number) => {
      setLeaders((prev) => {
        const existingIdx = prev.findIndex((c) => c.agent === agent);
        let next: Candidate[];
        if (existingIdx !== -1) {
          if (insertAtIndex === undefined || existingIdx === insertAtIndex) {
            return prev;
          }
          next = arrayMove(prev, existingIdx, insertAtIndex);
        } else {
          const item: Candidate = { agent, model: defaultModelFor(agent) };
          next = [...prev];
          if (insertAtIndex !== undefined && insertAtIndex >= 0) {
            next.splice(insertAtIndex, 0, item);
          } else {
            next.push(item);
          }
        }
        void persistTeam(next, workers);
        return next;
      });
    },
    [defaultModelFor, persistTeam, workers],
  );

  const removeLeader = useCallback(
    (agent: string) => {
      setLeaders((prev) => {
        if (prev.length <= 1) {
          toast.info("Keep at least 1 Leader agent.");
          return prev;
        }
        const next = prev.filter((c) => c.agent !== agent);
        void persistTeam(next, workers);
        return next;
      });
    },
    [persistTeam, workers],
  );

  const updateLeaderModel = useCallback(
    (agent: string, model: string | null) => {
      setLeaders((prev) => {
        const next = prev.map((c) =>
          c.agent === agent ? { ...c, model } : c,
        );
        void persistTeam(next, workers);
        return next;
      });
    },
    [persistTeam, workers],
  );

  const addWorker = useCallback(
    (agent: string, insertAtIndex?: number) => {
      setWorkers((prev) => {
        const existingIdx = prev.indexOf(agent);
        let next: string[];
        if (existingIdx !== -1) {
          if (insertAtIndex === undefined || existingIdx === insertAtIndex) {
            return prev;
          }
          next = arrayMove(prev, existingIdx, insertAtIndex);
        } else {
          next = [...prev];
          if (insertAtIndex !== undefined && insertAtIndex >= 0) {
            next.splice(insertAtIndex, 0, agent);
          } else {
            next.push(agent);
          }
        }
        void persistTeam(leaders, next);
        return next;
      });
    },
    [leaders, persistTeam],
  );

  const removeWorker = useCallback(
    (agent: string) => {
      setWorkers((prev) => {
        const next = prev.filter((a) => a !== agent);
        void persistTeam(leaders, next);
        return next;
      });
    },
    [leaders, persistTeam],
  );

  const parseDragId = (
    raw: string | number,
  ): { zone: "leader" | "worker" | "tray" | "zone"; agent: string } => {
    const s = String(raw);
    const [prefix, rest = ""] = s.split(":", 2);
    if (
      prefix === "leader" ||
      prefix === "worker" ||
      prefix === "tray" ||
      prefix === "zone"
    ) {
      return { zone: prefix, agent: rest };
    }
    return { zone: "tray", agent: s };
  };

  const handleDragStart = (event: DragStartEvent) => {
    const parsed = parseDragId(event.active.id);
    setActiveDragAgent(parsed.agent);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDragAgent(null);
    const { active, over } = event;
    if (!over) return;

    const src = parseDragId(active.id);
    const dst = parseDragId(over.id);

    const targetIsLeaders =
      dst.zone === "leader" || (dst.zone === "zone" && dst.agent === "leaders");
    const targetIsWorkers =
      dst.zone === "worker" || (dst.zone === "zone" && dst.agent === "workers");

    if (targetIsLeaders) {
      const targetIdx =
        dst.zone === "leader"
          ? leaders.findIndex((c) => c.agent === dst.agent)
          : undefined;
      addLeader(src.agent, targetIdx === -1 ? undefined : targetIdx);
    } else if (targetIsWorkers) {
      const targetIdx =
        dst.zone === "worker" ? workers.indexOf(dst.agent) : undefined;
      addWorker(src.agent, targetIdx === -1 ? undefined : targetIdx);
    }
  };

  const leaderSet = useMemo(
    () => new Set(leaders.map((c) => c.agent)),
    [leaders],
  );
  const workerSet = useMemo(() => new Set(workers), [workers]);

  const activeSingleAgent = leaders[0] ?? {
    agent: "opencode",
    model: defaultModelFor("opencode"),
  };

  const selectNormalAgent = (agent: OrchAgentId) => {
    const existing = leaders.find((c) => c.agent === agent);
    const chosen: Candidate = existing ?? {
      agent,
      model: defaultModelFor(agent),
    };
    const rest = leaders.filter((c) => c.agent !== agent);
    const nextLeaders = [chosen, ...rest];
    setLeaders(nextLeaders);
    void persistTeam(nextLeaders, workers, { teamMode: false });
  };

  return (
    <div className="space-y-4">
      {/* Mode Switch: Leaders & Workers vs Normal Single-Agent */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-subtle/40 px-4 py-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-primary" />
            <Label htmlFor="ai-team-mode-toggle" className="text-sm font-semibold text-fg-1">
              Leaders &amp; Workers System
            </Label>
            <Badge
              variant="outline"
              className={cn(
                "h-5 text-[10px]",
                teamMode
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                  : "border-border bg-background text-fg-2",
              )}
            >
              {teamMode ? "Team Mode" : "Normal Mode"}
            </Badge>
          </div>
          <p className="text-xs text-fg-3">
            {teamMode
              ? "On — your #1 Leader handles simple tasks solo and delegates big tasks to Workers."
              : "Off — uses a single AI agent directly as normal with no leaders or workers."}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          {saveState === "saving" && (
            <span className="inline-flex items-center gap-1 text-xs text-fg-3">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Saving…
            </span>
          )}
          {saveState === "saved" && (
            <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
              <Check className="h-3.5 w-3.5" />
              Saved
            </span>
          )}
          <Switch
            id="ai-team-mode-toggle"
            checked={teamMode}
            onCheckedChange={(checked) => {
              setTeamMode(checked);
              void persistTeam(leaders, workers, { teamMode: checked });
            }}
          />
        </div>
      </div>

      {!teamMode ? (
        /* ─── NORMAL SINGLE-AGENT MODE ──────────────────────────────────── */
        <div className="space-y-3 rounded-xl border border-border bg-subtle/20 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-fg-1">
                Choose Your AI Agent (Normal Mode)
              </h3>
              <p className="text-xs text-fg-3">
                Pick one AI agent to run directly on every prompt — no multi-agent delegation or workers.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1.5 text-xs"
              disabled={loading}
              onClick={() => void loadBoard()}
            >
              <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
              Check Agents
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {ORCH_AGENTS.map((agent) => {
              const meta = getAgentMeta(agent);
              const isSelected = activeSingleAgent.agent === agent;
              const row = doctorByAgent.get(agent);
              return (
                <button
                  key={agent}
                  type="button"
                  onClick={() => selectNormalAgent(agent)}
                  className={cn(
                    "flex items-start gap-3 rounded-lg border p-3 text-left transition-all",
                    isSelected
                      ? "border-primary bg-primary/[0.06] ring-1 ring-primary/40"
                      : "border-border bg-background hover:border-border/80 hover:bg-subtle/40",
                  )}
                >
                  <Bot className={cn("mt-0.5 h-4 w-4 shrink-0", meta.accent)} />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium text-fg-1">
                        {meta.label}
                      </span>
                      <AgentStatusPill row={row} />
                      {isSelected && (
                        <Badge className="h-4 px-1.5 text-[10px]">Active</Badge>
                      )}
                    </div>
                    <p className="text-[11px] text-fg-3">{meta.tagline}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        /* ─── LEADERS & WORKERS DRAG-AND-DROP MODE ──────────────────────── */
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-fg-1">
                Drag &amp; Drop Leaders and Workers
              </h3>
              <p className="text-xs text-fg-3">
                Drag AI agents to choose your #1 Leader, automatic backups, and
                Workers. Changes save automatically.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 gap-1.5 text-xs"
                disabled={loading}
                onClick={() => void loadBoard()}
              >
                <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
                Check Agents
              </Button>
            </div>
          </div>

      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
      >
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* Leaders Drop Zone */}
          <DropZoneShell id="zone:leaders" className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Crown className="h-4 w-4 text-amber-500" />
                <span className="text-xs font-semibold uppercase tracking-wide text-fg-1">
                  Leaders (Priority Order)
                </span>
              </div>
              <Badge variant="outline" className="h-5 text-[10px]">
                {leaders.length} {leaders.length === 1 ? "agent" : "agents"}
              </Badge>
            </div>
            <p className="text-[11px] text-fg-3">
              #1 handles simple questions &amp; small edits solo. If #1 hits a
              rate limit, #2 takes over automatically.
            </p>

            <SortableContext
              items={leaders.map((c) => `leader:${c.agent}`)}
              strategy={verticalListSortingStrategy}
            >
              <div className="min-h-[120px] space-y-2">
                {leaders.map((cand, idx) => (
                  <SortableLeaderCard
                    key={cand.agent}
                    candidate={cand}
                    index={idx}
                    doctorRow={doctorByAgent.get(cand.agent)}
                    canRemove={leaders.length > 1}
                    onRemove={() => removeLeader(cand.agent)}
                    onModelChange={(m) => updateLeaderModel(cand.agent, m)}
                  />
                ))}
              </div>
            </SortableContext>
          </DropZoneShell>

          {/* Workers Drop Zone */}
          <DropZoneShell id="zone:workers" className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Users className="h-4 w-4 text-primary" />
                <span className="text-xs font-semibold uppercase tracking-wide text-fg-1">
                  Workers (Big Tasks Only)
                </span>
              </div>
              <Badge variant="outline" className="h-5 text-[10px]">
                {workers.length === 0
                  ? "Solo mode"
                  : `${workers.length} ${workers.length === 1 ? "worker" : "workers"}`}
              </Badge>
            </div>
            <p className="text-[11px] text-fg-3">
              Only called in when a task is big enough to split in parallel.
              Drag agents here to enable them as workers.
            </p>

            <SortableContext
              items={workers.map((a) => `worker:${a}`)}
              strategy={verticalListSortingStrategy}
            >
              <div className="min-h-[120px] space-y-2">
                {workers.length === 0 ? (
                  <div className="flex h-[120px] flex-col items-center justify-center rounded-lg border border-dashed border-border/80 px-4 text-center">
                    <Bot className="mb-1.5 h-5 w-5 text-fg-3" />
                    <p className="text-xs font-medium text-fg-2">
                      Solo Leader Mode
                    </p>
                    <p className="mt-0.5 text-[11px] text-fg-3">
                      Drag any agent here if you want helper workers on big
                      tasks.
                    </p>
                  </div>
                ) : (
                  workers.map((agent) => (
                    <SortableWorkerCard
                      key={agent}
                      agent={agent}
                      doctorRow={doctorByAgent.get(agent)}
                      onRemove={() => removeWorker(agent)}
                    />
                  ))
                )}
              </div>
            </SortableContext>
          </DropZoneShell>
        </div>

        {/* Available Agents Tray */}
        <div className="rounded-xl border border-border/70 bg-surface p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-fg-2">
              Available AI Agents — drag into Leaders or Workers (an agent can
              be in both)
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {ORCH_AGENTS.map((agent) => (
              <DraggableTrayPill
                key={agent}
                agent={agent}
                doctorRow={doctorByAgent.get(agent)}
                inLeaders={leaderSet.has(agent)}
                inWorkers={workerSet.has(agent)}
                onAddLeader={() => addLeader(agent)}
                onAddWorker={() => addWorker(agent)}
              />
            ))}
          </div>
        </div>

        <DragOverlay>
          {activeDragAgent ? (
            <div className="flex items-center gap-2 rounded-lg border border-primary bg-background px-3 py-2 shadow-lg">
              <GripVertical className="h-4 w-4 text-primary" />
              <span className="text-sm font-medium text-fg-1">
                {getAgentMeta(activeDragAgent).label}
              </span>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      {/* Smart Delegation & Automation Summary */}
      <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
        <div className="flex items-start gap-2.5">
          <Zap className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-fg-1">
                Smart Automatic Delegation
              </span>
              <Badge
                variant="outline"
                className="h-5 border-emerald-500/30 bg-emerald-500/10 text-[10px] text-emerald-600 dark:text-emerald-400"
              >
                Always On
              </Badge>
            </div>
            <p className="text-xs text-fg-3">
              Simple questions are answered directly by your #1 Leader with zero
              workers. Small edits run solo on your #1 Leader. Workers only spin
              up automatically for big multi-part tasks.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 border-t border-border/60 pt-3 sm:grid-cols-3">
          <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/50 px-3 py-2">
            <div>
              <Label htmlFor="ai-max-workers" className="text-xs">
                Max Parallel Workers
              </Label>
              <p className="text-[11px] text-fg-3">For big tasks</p>
            </div>
            <select
              id="ai-max-workers"
              value={maxConcurrency}
              onChange={(e) => {
                const v = Number(e.target.value);
                setMaxConcurrency(v);
                void persistTeam(leaders, workers, { concurrency: v });
              }}
              className="h-8 rounded-md border border-border bg-background px-2 text-xs text-fg-1"
            >
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/50 px-3 py-2">
            <div>
              <Label className="text-xs">Auto-Merge Work</Label>
              <p className="text-[11px] text-fg-3">Combine finished tasks</p>
            </div>
            <Switch
              checked={autoIntegrate}
              onCheckedChange={(checked) => {
                setAutoIntegrate(checked);
                void persistTeam(leaders, workers, { autoIntegrate: checked });
              }}
            />
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/50 px-3 py-2">
            <div>
              <Label className="text-xs">Restore #1 Leader</Label>
              <p className="text-[11px] text-fg-3">After rate limit clears</p>
            </div>
            <Switch
              checked={restoreLeader}
              onCheckedChange={(checked) => {
                setRestoreLeader(checked);
                void persistTeam(leaders, workers, { restoreLeader: checked });
              }}
            />
          </div>
        </div>
      </div>
        </>
      )}
    </div>
  );
}

/**
 * Top-level Settings -> AI Setup section:
 * 1. One-click automatic NVIDIA / OpenCode + Godot MCP setup for friends
 * 2. Drag-and-drop Leaders & Workers board with instant auto-save
 */
export function AiSetupSection() {
  const [nvidiaKey, setNvidiaKey] = useState("");
  const [includeBlender, setIncludeBlender] = useState(false);
  const [setupBusy, setSetupBusy] = useState(false);
  const [hasNvidiaProvider, setHasNvidiaProvider] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const checkProvider = useCallback(async () => {
    try {
      const existing = await providersApi.getAll("opencode");
      setHasNvidiaProvider(
        Boolean(
          (existing as Record<string, unknown>)[GRANITE_NVIDIA_PROVIDER_ID],
        ),
      );
    } catch {
      setHasNvidiaProvider(false);
    }
  }, []);

  useEffect(() => {
    void checkProvider();
  }, [checkProvider]);

  const handleAutoSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nvidiaKey.trim()) {
      toast.error("Paste your free NVIDIA API key (nvapi-...) first.");
      return;
    }
    setSetupBusy(true);
    try {
      const res = await setupGodotGameTeam({
        nvidiaApiKey: nvidiaKey,
        includeBlender,
      });
      if (res.errors.length > 0) {
        toast.warning(`Setup finished with a note: ${res.errors[0]}`);
      } else {
        toast.success(
          "All set! OpenCode (GLM-5.3-Flash), Godot MCPs, and your AI team are ready.",
        );
      }
      setNvidiaKey("");
      await checkProvider();
      setReloadNonce((n) => n + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSetupBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Step 1: One-Click Friend Setup */}
      <div className="rounded-xl border border-border bg-surface p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" />
              <h2 className="text-sm font-semibold text-fg-1">
                1-Click Automatic AI Setup
              </h2>
              {hasNvidiaProvider && (
                <Badge
                  variant="outline"
                  className="h-5 gap-1 border-emerald-500/30 bg-emerald-500/10 text-[11px] text-emerald-600 dark:text-emerald-400"
                >
                  <CheckCircle2 className="h-3 w-3" />
                  Configured
                </Badge>
              )}
            </div>
            <p className="text-xs text-fg-3">
              Paste your free NVIDIA API key once — Granite automatically
              configures OpenCode (GLM-5.3-Flash), Godot 4 MCP, live docs,
              memory, and your AI team.
            </p>
          </div>
          <a
            href="https://build.nvidia.com/settings/api-keys"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-fg-2 transition-colors hover:bg-subtle hover:text-fg-1"
          >
            <KeyRound className="h-3.5 w-3.5" />
            Get Free NVIDIA Key
            <ExternalLink className="h-3 w-3 opacity-70" />
          </a>
        </div>

        <form onSubmit={handleAutoSetup} className="space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              type="password"
              value={nvidiaKey}
              onChange={(e) => setNvidiaKey(e.target.value)}
              placeholder={
                hasNvidiaProvider
                  ? "NVIDIA key already saved — paste a new nvapi-... key to replace it"
                  : "Paste your NVIDIA API key (nvapi-...)"
              }
              className="flex-1"
              disabled={setupBusy}
            />
            <Button
              type="submit"
              disabled={setupBusy || !nvidiaKey.trim()}
              className="gap-1.5 shrink-0"
            >
              {setupBusy ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Setting up…
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  {hasNvidiaProvider
                    ? "Update Key & Resync"
                    : "Auto-Setup Everything"}
                </>
              )}
            </Button>
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border/60 bg-subtle/30 px-3 py-2">
            <div>
              <Label htmlFor="ai-setup-blender" className="text-xs">
                Include Blender 3D MCP
              </Label>
              <p className="text-[11px] text-fg-3">
                Turn this on if you model 3D assets in Blender alongside Godot.
              </p>
            </div>
            <Switch
              id="ai-setup-blender"
              checked={includeBlender}
              onCheckedChange={setIncludeBlender}
            />
          </div>
        </form>
      </div>

      {/* Step 2: Drag & Drop Leaders and Workers */}
      <div className="rounded-xl border border-border bg-surface p-5">
        <AiTeamBoard reloadNonce={reloadNonce} />
      </div>
    </div>
  );
}
