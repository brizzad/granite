export interface CuratedSkillRepo {
  owner: string;
  name: string;
  branch: string;
  title: string;
  category: string;
  description: string;
  tags: string[];
  featured?: boolean;
}

export const CURATED_CLAUDE_SKILL_REPOS: CuratedSkillRepo[] = [
  {
    owner: "karanb192",
    name: "awesome-claude-skills",
    branch: "main",
    title: "Verified Dev & Debugging Skills",
    category: "Engineering",
    featured: true,
    description:
      "Clean, vetted developer skills focused on systematic debugging, Git workflows, refactoring, and code reviews for team game dev.",
    tags: ["debugging", "git", "code-review", "tdd"],
  },
  {
    owner: "VoltAgent",
    name: "awesome-agent-skills",
    branch: "main",
    title: "VoltAgent Cross-Agent Skills",
    category: "Cross-Agent",
    featured: true,
    description:
      "Cross-compatible agent skills built for OpenCode, Claude Code, Codex, and Gemini CLI.",
    tags: ["opencode", "cross-agent", "engineering", "workflows"],
  },
  {
    owner: "anthropics",
    name: "skills",
    branch: "main",
    title: "Anthropic Official Skills",
    category: "Official",
    featured: true,
    description:
      "Official Anthropic public skills repository: design docs, UI prototyping, MCP builder, and automated testing.",
    tags: ["official", "anthropic", "design", "testing"],
  },
  {
    owner: "ComposioHQ",
    name: "awesome-claude-skills",
    branch: "master",
    title: "Composio Community Skills",
    category: "Community",
    description:
      "Broad curated collection of community coding, documentation, and workflow skills.",
    tags: ["community", "productivity", "dev"],
  },
];
