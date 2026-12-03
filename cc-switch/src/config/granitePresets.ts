import type { McpCatalogItem } from "@/config/mcpCatalog";
import { MCP_CATALOG } from "@/config/mcpCatalog";
import {
  CURATED_CLAUDE_SKILL_REPOS,
  type CuratedSkillRepo,
} from "@/config/claudeSkillCatalog";
import { mcpApi } from "@/lib/api/mcp";
import { discordBridgeApi } from "@/lib/api/discordBridge";
import { providersApi } from "@/lib/api/providers";
import { skillsApi } from "@/lib/api/skills";
import { leafOrchApi } from "@/lib/api/leaf";
import type { McpApps, McpServer, McpServersMap, Provider } from "@/types";

export const GRANITE_NVIDIA_PROVIDER_ID = "nvidia";
export const GRANITE_NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1";
export const GRANITE_NVIDIA_MODEL_ID = "z-ai/glm-5.3-flash";
export const GRANITE_GAME_ORCH_MODEL = `opencode:${GRANITE_NVIDIA_PROVIDER_ID}/${GRANITE_NVIDIA_MODEL_ID}`;

export interface GraniteStackPreset {
  id: string;
  name: string;
  tagline: string;
  description: string;
  mcpIds: string[];
  skillRepoKeys: string[]; // "owner/name"
  orchConfig?: {
    priority?: string;
    workerPool?: string;
    autonomy?: string;
    permissions?: string;
    concurrency?: number;
  };
}

export const GRANITE_STACK_PRESETS: GraniteStackPreset[] = [
  {
    id: "godot-vibecode",
    name: "Godot Game Vibecoding (Recommended)",
    tagline: "Godot MCP + Context7 Docs + Memory + OpenCode GLM-5.3-Flash",
    description:
      "Sets up Godot Engine MCP, Context7 live Godot 4 docs, Sequential Thinking, Knowledge Graph Memory, and Git Local for OpenCode, and tunes the Orchestrator for NVIDIA GLM-5.3-Flash.",
    mcpIds: ["granite", "godot", "context7", "sequential-thinking", "memory", "git"],
    skillRepoKeys: [
      "karanb192/awesome-claude-skills",
      "VoltAgent/awesome-agent-skills",
    ],
    orchConfig: {
      priority: GRANITE_GAME_ORCH_MODEL,
      workerPool: "opencode",
      autonomy: "semi",
      permissions: "workspace-edit",
      concurrency: 3,
    },
  },
  {
    id: "godot-3d-blender",
    name: "Godot 3D + Blender Studio",
    tagline: "Godot MCP + Blender 3D MCP + Memory + Docs",
    description:
      "Adds Blender 3D MCP alongside Godot Engine MCP, persistent Memory, and Context7 Docs so OpenCode can model 3D assets and drop them straight into your Godot scenes.",
    mcpIds: ["granite", "godot", "blender", "context7", "memory", "sequential-thinking"],
    skillRepoKeys: [
      "karanb192/awesome-claude-skills",
      "VoltAgent/awesome-agent-skills",
    ],
    orchConfig: {
      priority: GRANITE_GAME_ORCH_MODEL,
      workerPool: "opencode",
      autonomy: "semi",
      permissions: "workspace-edit",
      concurrency: 3,
    },
  },
  {
    id: "godot-team-collab",
    name: "Team Git & Docs Sync",
    tagline: "Git Local + Context7 + Web Fetch + Memory",
    description:
      "Lightweight stack for teammates focusing on GDScript gameplay, UI, or level design with clean Git worktrees and live Godot 4 docs.",
    mcpIds: ["granite", "godot", "git", "context7", "fetch", "memory"],
    skillRepoKeys: ["karanb192/awesome-claude-skills"],
    orchConfig: {
      priority: GRANITE_GAME_ORCH_MODEL,
      workerPool: "opencode",
      autonomy: "semi",
      permissions: "workspace-edit",
      concurrency: 2,
    },
  },
];

export interface ApplyPresetResult {
  mcpsInstalled: string[];
  reposAdded: string[];
  orchUpdated: boolean;
  errors: string[];
}

const DEFAULT_APPS: McpApps = {
  claude: false,
  "claude-desktop": false,
  codex: false,
  gemini: false,
  opencode: true,
  openclaw: false,
  hermes: false,
  agy: false,
};

/**
 * Applies a Granite Game Stack Preset end-to-end: installs missing MCP servers,
 * adds curated skill repos, updates Orchestrator config for OpenCode GLM-5.3-Flash,
 * and resyncs MCPs & Skills to OpenCode and connected agents.
 */
export async function applyGranitePreset(
  preset: GraniteStackPreset,
  options?: { skipOrchConfig?: boolean },
): Promise<ApplyPresetResult> {
  const result: ApplyPresetResult = {
    mcpsInstalled: [],
    reposAdded: [],
    orchUpdated: false,
    errors: [],
  };

  const [existingMcps, mcpInfo] = await Promise.all([
    mcpApi.getAllServers().catch(() => ({}) as McpServersMap),
    discordBridgeApi.getMcpInfo().catch(() => null),
  ]);
  const catalogById = new Map<string, McpCatalogItem>(
    MCP_CATALOG.map((m) => [m.id, m]),
  );

  for (const id of preset.mcpIds) {
    const existing = existingMcps[id];
    if (existing) {
      if (!existing.apps?.opencode) {
        try {
          await mcpApi.upsertUnifiedServer({
            ...existing,
            apps: { ...existing.apps, opencode: true },
          });
          result.mcpsInstalled.push(existing.name);
        } catch (e) {
          result.errors.push(
            `MCP ${existing.name}: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
      continue;
    }
    const item = catalogById.get(id);
    if (!item) continue;
    try {
      let resolvedSpec = { ...item.spec };
      if (item.id === "granite" && mcpInfo) {
        resolvedSpec = {
          type: "stdio",
          command: mcpInfo.python_command,
          args: [...mcpInfo.args],
        };
      } else if (item.id === "godot" && mcpInfo?.godot_mcp_script) {
        resolvedSpec = {
          type: "stdio",
          command: "node",
          args: [mcpInfo.godot_mcp_script],
        };
      }
      const server: McpServer = {
        id: item.id,
        name: item.name,
        description: item.description,
        tags: item.tags,
        homepage: item.homepage,
        apps: DEFAULT_APPS,
        server: resolvedSpec,
      };
      await mcpApi.upsertUnifiedServer(server);
      result.mcpsInstalled.push(item.name);
    } catch (e) {
      result.errors.push(
        `MCP ${item.name}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  if (result.mcpsInstalled.length > 0) {
    await mcpApi.resyncToApps().catch(() => undefined);
  }

  const existingRepos = await skillsApi.getRepos().catch(() => []);
  const existingRepoKeys = new Set(
    existingRepos.map((r) => `${r.owner}/${r.name}`.toLowerCase()),
  );
  const curatedByKey = new Map<string, CuratedSkillRepo>(
    CURATED_CLAUDE_SKILL_REPOS.map((r) => [
      `${r.owner}/${r.name}`.toLowerCase(),
      r,
    ]),
  );

  for (const key of preset.skillRepoKeys) {
    const lower = key.toLowerCase();
    if (existingRepoKeys.has(lower)) continue;
    const repo = curatedByKey.get(lower);
    if (!repo) continue;
    try {
      await skillsApi.addRepo({
        owner: repo.owner,
        name: repo.name,
        branch: repo.branch,
        enabled: true,
      });
      result.reposAdded.push(`${repo.owner}/${repo.name}`);
    } catch (e) {
      result.errors.push(
        `Skill repo ${key}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  if (preset.orchConfig && !options?.skipOrchConfig) {
    try {
      await leafOrchApi.setConfig(preset.orchConfig);
      result.orchUpdated = true;
    } catch (e) {
      result.errors.push(
        `Orchestrator config: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  return result;
}

export interface GameTeamSetupResult {
  providerConfigured: boolean;
  defaultModelSet: boolean;
  presetResult: ApplyPresetResult;
  errors: string[];
}

/**
 * One-click onboarding for friends working on the Godot game together:
 * 1. Configures OpenCode with the NVIDIA NIM provider (`z-ai/glm-5.3-flash`)
 * 2. Sets OpenCode's default model to `nvidia/z-ai/glm-5.3-flash`
 * 3. Installs & syncs the Godot Game Vibecoding MCP stack + Orchestrator defaults
 */
export async function setupGodotGameTeam(options: {
  nvidiaApiKey: string;
  includeBlender?: boolean;
}): Promise<GameTeamSetupResult> {
  const apiKey = options.nvidiaApiKey.trim();
  const errors: string[] = [];
  let providerConfigured = false;
  let defaultModelSet = false;

  if (!apiKey) {
    throw new Error("Please enter your NVIDIA API key (nvapi-...).");
  }

  const provider: Provider = {
    id: GRANITE_NVIDIA_PROVIDER_ID,
    name: "Nvidia (GLM-5.3-Flash)",
    websiteUrl: "https://build.nvidia.com",
    category: "aggregator",
    icon: "nvidia",
    iconColor: "#76B900",
    settingsConfig: {
      npm: "@ai-sdk/openai-compatible",
      name: "Nvidia",
      options: {
        baseURL: GRANITE_NVIDIA_BASE_URL,
        apiKey,
        setCacheKey: true,
      },
      models: {
        "z-ai/glm-5.3-flash": {
          name: "GLM-5.3-Flash",
          reasoning: true,
          limit: { context: 1048576, output: 131072 },
          modalities: { input: ["text", "image"], output: ["text"] },
        },
        "z-ai/glm-5.3": {
          name: "GLM-5.3",
          reasoning: true,
          limit: { context: 1048576, output: 131072 },
          modalities: { input: ["text"], output: ["text"] },
        },
      },
    },
  };

  try {
    const existing: Record<string, Provider> = await providersApi
      .getAll("opencode")
      .catch(() => ({}));
    if (existing[GRANITE_NVIDIA_PROVIDER_ID]) {
      await providersApi.update(provider, "opencode", GRANITE_NVIDIA_PROVIDER_ID);
    } else {
      await providersApi.add(provider, "opencode", true);
    }
    providerConfigured = true;
    try {
      localStorage.setItem("granite:opencode:connected", "1");
    } catch {
      // ignore storage errors
    }
  } catch (e) {
    errors.push(
      `OpenCode NVIDIA provider: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  if (!providerConfigured) {
    return {
      providerConfigured,
      defaultModelSet,
      presetResult: {
        mcpsInstalled: [],
        reposAdded: [],
        orchUpdated: false,
        errors: [],
      },
      errors,
    };
  }

  try {
    await providersApi.setOpenCodeDefaultModel(
      `${GRANITE_NVIDIA_PROVIDER_ID}/${GRANITE_NVIDIA_MODEL_ID}`,
    );
    defaultModelSet = true;
  } catch (e) {
    errors.push(
      `OpenCode default model: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  const presetId = options.includeBlender ? "godot-3d-blender" : "godot-vibecode";
  const preset =
    GRANITE_STACK_PRESETS.find((p) => p.id === presetId) ??
    GRANITE_STACK_PRESETS[0];
  const presetResult = await applyGranitePreset(preset);
  errors.push(...presetResult.errors);

  return {
    providerConfigured,
    defaultModelSet,
    presetResult,
    errors,
  };
}
