import { invoke } from "@tauri-apps/api/core";

// ─── Orchestrator types (1:1 parity with Leaf's orch-api.ts) ────────────────

export type Candidate = { agent: string; model: string | null };

export type OrchProject = {
  id: string;
  title: string;
  goal: string;
  repo_path: string;
  base_branch: string;
  integration_branch: string;
  status: string;
  leader_agent: string;
  leader_model: string | null;
  original_leader_agent: string;
  leadership_epoch: number;
  autonomy: string;
  permissions: string;
  max_concurrency: number;
  test_cmd: string | null;
  created_at: number;
  updated_at: number;
  started_at: number | null;
  completed_at: number | null;
  error: string | null;
};

export type OrchTask = {
  id: string;
  title: string;
  description: string;
  role: string;
  assigned_agent: string;
  assigned_model: string | null;
  status: string;
  progress_pct: number;
  attempts: number;
  branch_name: string | null;
  depends_on: string[];
  result_summary: string | null;
  error: string | null;
  updated_at: number;
};

export type OrchMessage = {
  id: number;
  task_id: string | null;
  from_actor: string;
  to_actor: string;
  msg_type: string;
  body: string;
  status: string;
  created_at: number;
};

export type OrchEvent = {
  id: number;
  task_id: string | null;
  kind: string;
  detail: string;
  created_at: number;
};

export type OrchLeadershipEntry = {
  from_agent?: string;
  to_agent?: string;
  reason?: string;
  created_at?: number;
};

export type OrchProjectStatus = {
  project: OrchProject;
  tasks: OrchTask[];
  messages: OrchMessage[];
  leadership_history: OrchLeadershipEntry[];
  events: OrchEvent[];
  eta: unknown;
};

export type OrchAgentHealth = {
  agent: string;
  model: string | null;
  status: string;
  cooldown_until: number | null;
  reason: string | null;
};

export type OrchDoctorRow = {
  agent: string;
  model: string | null;
  installed: boolean;
  headless: boolean;
  authentication: string;
  live_ok: boolean | null;
  limitation?: string | null;
  missing_flags?: string[];
  detail?: string;
};

export type OrchConfig = {
  team_mode?: boolean;
  priority: Candidate[];
  worker_pool: string[];
  autonomy: string;
  permissions: string;
  max_concurrency: number;
  restore_original_leader: boolean;
  default_cooldown_sec: number;
  turn_timeout_sec: number;
  auto_integrate: boolean;
  apply_to_base_branch: boolean;
  test_cmd: string | null;
};

export type OrchRawResult = {
  code: number;
  stdout: string;
  stderr: string;
};

export const ORCH_AGENTS = [
  "claude",
  "codex",
  "antigravity",
  "opencode",
] as const;
export const ORCH_AUTONOMY = ["manual", "semi", "full"] as const;
export const ORCH_PERMISSIONS = [
  "read-only",
  "workspace-edit",
  "full-auto",
] as const;
export const ORCH_ACTIVE = new Set([
  "queued",
  "pending",
  "running",
  "waiting",
  "rate_limited",
  "recovering",
]);

export class OrchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrchError";
  }
}

export function candidateLabel(c: { agent: string; model?: string | null }) {
  return c.model ? `${c.agent}:${c.model}` : c.agent;
}

export function ago(ts?: number | null, now = Date.now() / 1000): string {
  if (!ts) return "—";
  const d = Math.max(0, now - ts);
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86400)}d ago`;
}

export function left(ts?: number | null, now = Date.now() / 1000): string {
  if (!ts) return "";
  const d = ts - now;
  if (d <= 0) return "";
  if (d < 60) return `${Math.ceil(d)}s left`;
  if (d < 3600) return `${Math.ceil(d / 60)}m left`;
  return `${Math.round(d / 3600)}h left`;
}

export function taskSummary(tasks: readonly OrchTask[]) {
  const counts: Record<string, number> = {};
  for (const t of tasks) counts[t.status] = (counts[t.status] ?? 0) + 1;
  const done = counts.completed ?? 0;
  return { counts, done, total: tasks.length };
}

export type OrchTone = "good" | "warn" | "bad" | "muted";

export function orchTone(status: string): OrchTone {
  if (["completed", "available", "running"].includes(status)) return "good";
  if (["failed", "cancelled", "unavailable"].includes(status)) return "bad";
  if (
    ["paused", "waiting", "cooldown", "rate_limited", "recovering"].includes(
      status,
    )
  ) {
    return "warn";
  }
  return "muted";
}

async function runOrch<T>(
  args: string[],
  opts: { allowExitOne?: boolean } = {},
): Promise<T> {
  const r = await invoke<OrchRawResult>("leaf_orch_run", { args });
  const text = r.stdout.trim();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = undefined;
  }
  if (r.code !== 0) {
    if (opts.allowExitOne && r.code === 1 && Array.isArray(data)) {
      return data as T;
    }
    const obj =
      data && typeof data === "object"
        ? (data as Record<string, unknown>)
        : undefined;
    const reported =
      obj && "error" in obj && obj.error
        ? String(obj.error)
        : obj && obj.ok === false && typeof obj.stage === "string"
          ? `${obj.stage} failed${typeof obj.detail === "string" && obj.detail ? `: ${obj.detail}` : ""}`
          : "";
    const detail =
      reported ||
      r.stderr.trim().split("\n").slice(-3).join("\n") ||
      text ||
      `clover orch ${args[0]} failed (${r.code})`;
    throw new OrchError(detail);
  }
  if (data === undefined) {
    throw new OrchError(`Unexpected output from clover orch ${args[0]}`);
  }
  return data as T;
}

export const leafOrchApi = {
  list: () =>
    runOrch<{ projects: OrchProject[]; health: OrchAgentHealth[] }>(["list"]),
  status: (id: string) => runOrch<OrchProjectStatus>(["status", id]),
  start: (o: {
    repo: string;
    goal: string;
    leader?: string;
    title?: string;
    priority?: string;
    autonomy?: string;
    permissions?: string;
    concurrency?: number;
    testCmd?: string;
    allowDirty?: boolean;
  }) => {
    const args = ["start", "--repo", o.repo];
    if (o.title) args.push("--title", o.title);
    if (o.leader) args.push("--leader", o.leader);
    if (o.priority) args.push("--priority", o.priority);
    if (o.autonomy) args.push("--autonomy", o.autonomy);
    if (o.permissions) args.push("--permissions", o.permissions);
    if (o.concurrency) args.push("--concurrency", String(o.concurrency));
    if (o.testCmd) args.push("--test-cmd", o.testCmd);
    if (o.allowDirty) args.push("--allow-dirty");
    if (o.goal.startsWith("-")) args.push("--");
    args.push(o.goal);
    return runOrch<OrchProject>(args);
  },
  pause: (id: string) => runOrch<OrchProject>(["pause", id]),
  resume: (id: string) => runOrch<OrchProject>(["resume", id]),
  cancel: (id: string) => runOrch<OrchProject>(["cancel", id]),
  handoff: (id: string, agent?: string) =>
    runOrch<OrchProject>(agent ? ["handoff", id, agent] : ["handoff", id]),
  promote: (id: string, agent: string) =>
    runOrch<OrchProject>(["promote", id, agent]),
  reassign: (taskId: string, agent: string) =>
    runOrch<OrchTask>(["reassign", taskId, agent]),
  message: (id: string, to: string, body: string) =>
    runOrch<OrchMessage>(["msg", id, to, body]),
  integrate: (id: string, apply: boolean, testCmd?: string) => {
    const args = ["integrate", id];
    if (apply) args.push("--apply");
    if (testCmd) args.push("--test-cmd", testCmd);
    return runOrch<Record<string, unknown>>(args);
  },
  resolve: (id: string, agent?: string) =>
    runOrch<OrchTask>(agent ? ["resolve", id, agent] : ["resolve", id]),
  cleanup: (id: string) => runOrch<Record<string, unknown>>(["cleanup", id]),
  doctor: (live: boolean, agents: string[] = []) =>
    runOrch<OrchDoctorRow[]>(
      ["doctor", ...agents, ...(live ? ["--live"] : [])],
      { allowExitOne: true },
    ),
  healthReset: (agent: string) =>
    runOrch<Record<string, unknown>>(["health-reset", agent]),
  config: (repo?: string) =>
    runOrch<OrchConfig>(repo ? ["config", "show", repo] : ["config", "show"]),
  setConfig: (o: {
    repo?: string;
    teamMode?: boolean;
    priority?: string;
    workerPool?: string;
    autonomy?: string;
    permissions?: string;
    concurrency?: number;
    testCmd?: string;
    cooldown?: number;
    turnTimeout?: number;
    restoreLeader?: boolean;
    autoIntegrate?: boolean;
    applyToBase?: boolean;
  }) => {
    const args = ["config", "set"];
    if (o.repo) args.push("--repo", o.repo);
    if (o.teamMode !== undefined) {
      args.push("--team-mode", String(o.teamMode));
    }
    if (o.priority !== undefined) args.push("--priority", o.priority);
    if (o.workerPool !== undefined) args.push("--worker-pool", o.workerPool);
    if (o.autonomy) args.push("--autonomy", o.autonomy);
    if (o.permissions) args.push("--permissions", o.permissions);
    if (o.concurrency) args.push("--concurrency", String(o.concurrency));
    if (o.testCmd !== undefined) args.push("--test-cmd", o.testCmd);
    if (o.cooldown) args.push("--cooldown", String(o.cooldown));
    if (o.turnTimeout) args.push("--turn-timeout", String(o.turnTimeout));
    if (o.restoreLeader !== undefined) {
      args.push("--restore-leader", String(o.restoreLeader));
    }
    if (o.autoIntegrate !== undefined) {
      args.push("--auto-integrate", String(o.autoIntegrate));
    }
    if (o.applyToBase !== undefined) {
      args.push("--apply-to-base", String(o.applyToBase));
    }
    return runOrch<OrchConfig>(args);
  },
};

// ─── Offline Voice Input types & helpers (1:1 parity with Leaf's voice-api.ts) ─

export const LEAF_VOICE_MODELS = [
  { id: "tiny", label: "tiny (75 MB, multilingual)" },
  { id: "tiny.en", label: "tiny.en (75 MB, English)" },
  { id: "base", label: "base (142 MB, multilingual, default)" },
  { id: "base.en", label: "base.en (142 MB, English)" },
  { id: "small", label: "small (466 MB, multilingual)" },
  { id: "small.en", label: "small.en (466 MB, English)" },
] as const;

export type LeafVoiceModel = (typeof LEAF_VOICE_MODELS)[number]["id"];

export type LeafVoiceStatus = {
  ready: boolean;
  model: string;
  model_path: string;
  model_present: boolean;
  model_size_mb: number;
  recorder: string | null;
  whisper: string | null;
  missing: string[];
};

export function clipTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function joinDictation(existing: string, spoken: string): string {
  const text = spoken.trim();
  if (!text) return "";
  const before = existing ?? "";
  const startsSentence = before.trim() === "" || /[.!?]\s*$/.test(before);
  const body = startsSentence
    ? text.charAt(0).toUpperCase() + text.slice(1)
    : text;
  const sep = before === "" || /\s$/.test(before) ? "" : " ";
  return sep + body;
}

export const leafVoiceApi = {
  status: (model?: string) =>
    invoke<LeafVoiceStatus>("leaf_voice_status", { model: model ?? null }),
  setup: (model?: string) =>
    invoke<{ model_path: string; downloaded: boolean }>("leaf_voice_setup", {
      model: model ?? null,
    }),
  startRecording: () => invoke<boolean>("leaf_voice_start_recording"),
  stopAndTranscribe: (model?: string, lang?: string) =>
    invoke<{ text: string }>("leaf_voice_stop_and_transcribe", {
      model: model ?? null,
      lang: lang ?? null,
    }),
  cancelRecording: () => invoke<boolean>("leaf_voice_cancel_recording"),
};
