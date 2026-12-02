import type { McpServerSpec } from "@/types";

export type McpCategory =
  | "All"
  | "Game Engine & 3D"
  | "Core & Coding"
  | "Docs & Research"
  | "Reasoning & Memory";

export interface McpEnvPrompt {
  key: string;
  label: string;
  placeholder: string;
  required?: boolean;
  secret?: boolean;
}

export interface McpCatalogItem {
  id: string;
  name: string;
  category: Exclude<McpCategory, "All">;
  description: string;
  tags: string[];
  homepage: string;
  featured?: boolean;
  spec: McpServerSpec;
  envPrompts?: McpEnvPrompt[];
  /** Optional extra positional argument to append (e.g. directory path). */
  extraArgPrompt?: {
    label: string;
    placeholder: string;
    defaultValue?: string;
    required?: boolean;
  };
}

export const MCP_CATEGORIES: McpCategory[] = [
  "All",
  "Game Engine & 3D",
  "Core & Coding",
  "Docs & Research",
  "Reasoning & Memory",
];

export const MCP_CATALOG: McpCatalogItem[] = [
  {
    id: "granite",
    name: "Granite Team AI Mesh (Discord + Notes)",
    category: "Core & Coding",
    featured: true,
    description:
      "Links Claude Code, OpenCode, Codex, Gemini CLI, and Claude Desktop to Discord #ai-chat with @brizzad Owner Directives, Godot right-click Notes, area claims, and Git/LFS status.",
    tags: ["granite", "discord", "team", "notes", "recommended"],
    homepage: "https://github.com/brizzad/granite",
    spec: {
      type: "stdio",
      command: "python",
      args: ["orchestrator-backend/mcp/granite-mcp.py"],
    },
  },
  {
    id: "godot",
    name: "Godot Engine MCP (Granite Edition)",
    category: "Game Engine & 3D",
    featured: true,
    description:
      "Granite-forked Godot 4 MCP: auto-detects bundled Godot Granite Edition, enforces Granite team permissions & Git LFS locks before editing scenes, and injects open Godot Notes inline.",
    tags: ["godot", "granite", "gamedev", "gdscript", "2d", "3d", "recommended"],
    homepage: "https://github.com/brizzad/granite",
    spec: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@coding-solo/godot-mcp"],
    },
    envPrompts: [
      {
        key: "GODOT_PATH",
        label: "Godot Executable Path (optional — auto-detects bundled Godot Granite Edition)",
        placeholder: "Leave blank to auto-detect bundled godot-granite",
        required: false,
      },
    ],
  },
  {
    id: "blender",
    name: "Blender 3D MCP",
    category: "Game Engine & 3D",
    featured: true,
    description:
      "Control Blender scenes, meshes, materials, lighting, and Python scripts from your agent to build and export .glb/.gltf assets for Godot.",
    tags: ["blender", "3d", "assets", "gamedev", "models"],
    homepage: "https://github.com/ahujasid/blender-mcp",
    spec: {
      type: "stdio",
      command: "uvx",
      args: ["blender-mcp"],
    },
  },
  {
    id: "context7",
    name: "Context7 Docs",
    category: "Docs & Research",
    featured: true,
    description:
      "Fetches up-to-date, version-specific documentation and code examples (Godot 4, GDScript, shaders, libraries) directly into OpenCode.",
    tags: ["docs", "godot4", "libraries", "coding"],
    homepage: "https://github.com/upstash/context7",
    spec: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@upstash/context7-mcp"],
    },
  },
  {
    id: "sequential-thinking",
    name: "Sequential Thinking",
    category: "Reasoning & Memory",
    featured: true,
    description:
      "Official MCP server for structured step-by-step planning of game systems, state machines, physics, and multiplayer architecture.",
    tags: ["reasoning", "planning", "architecture", "official"],
    homepage: "https://github.com/modelcontextprotocol/servers",
    spec: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
    },
  },
  {
    id: "memory",
    name: "Knowledge Graph Memory",
    category: "Reasoning & Memory",
    featured: true,
    description:
      "Persistent local memory so OpenCode remembers your game's scene layout, autoloads, input actions, and design decisions across sessions.",
    tags: ["memory", "knowledge-graph", "context", "official"],
    homepage: "https://github.com/modelcontextprotocol/servers",
    spec: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-memory"],
    },
  },
  {
    id: "git",
    name: "Git Local",
    category: "Core & Coding",
    featured: true,
    description:
      "Inspect your game repo's Git status, diffs, branches, and commit history so everyone's parallel changes merge cleanly.",
    tags: ["git", "vcs", "team", "official"],
    homepage: "https://github.com/modelcontextprotocol/servers",
    spec: {
      type: "stdio",
      command: "uvx",
      args: ["mcp-server-git"],
    },
  },
  {
    id: "github",
    name: "GitHub",
    category: "Core & Coding",
    description:
      "Create and review PRs, track game bugs/issues, and coordinate features on your shared GitHub game repository.",
    tags: ["git", "prs", "issues", "team", "official"],
    homepage: "https://github.com/modelcontextprotocol/servers",
    spec: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
    },
    envPrompts: [
      {
        key: "GITHUB_PERSONAL_ACCESS_TOKEN",
        label: "GitHub Personal Access Token",
        placeholder: "ghp_...",
        required: true,
        secret: true,
      },
    ],
  },
  {
    id: "filesystem",
    name: "Filesystem",
    category: "Core & Coding",
    description:
      "Sandboxed local filesystem server for reading, writing, and organizing scripts and assets inside your game project folder.",
    tags: ["files", "local", "assets", "official"],
    homepage: "https://github.com/modelcontextprotocol/servers",
    spec: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem"],
    },
    extraArgPrompt: {
      label: "Game Project Folder Path",
      placeholder: "C:\\Games\\my-godot-game",
      defaultValue: "",
      required: true,
    },
  },
  {
    id: "fetch",
    name: "Web Fetch",
    category: "Docs & Research",
    description:
      "Fetches web pages (Godot docs, shader guides, asset specs) and converts HTML into clean, token-efficient Markdown.",
    tags: ["web", "docs", "markdown", "official"],
    homepage: "https://github.com/modelcontextprotocol/servers",
    spec: {
      type: "stdio",
      command: "uvx",
      args: ["mcp-server-fetch"],
    },
  },
];
