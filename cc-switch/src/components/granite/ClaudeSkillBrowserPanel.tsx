import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  BookMarked,
  Check,
  Download,
  ExternalLink,
  FolderGit2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  CURATED_CLAUDE_SKILL_REPOS,
  type CuratedSkillRepo,
} from "@/config/claudeSkillCatalog";
import {
  skillsApi,
  type DiscoverableSkill,
  type InstalledSkill,
  type SkillRepo,
  type SkillsShDiscoverableSkill,
} from "@/lib/api/skills";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { VoiceControl } from "@/components/leaf/VoiceControl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageTabs } from "@/components/ui/page-tabs";
import { cn } from "@/lib/utils";

type SkillBrowserTab = "discover" | "skillsSh" | "repos";

export function ClaudeSkillBrowserPanel() {
  const [tab, setTab] = useState<SkillBrowserTab>("discover");
  const [query, setQuery] = useState("");
  const [shQuery, setShQuery] = useState("claude");
  const [installed, setInstalled] = useState<InstalledSkill[]>([]);
  const [repos, setRepos] = useState<SkillRepo[]>([]);
  const [discovered, setDiscovered] = useState<DiscoverableSkill[]>([]);
  const [shResults, setShResults] = useState<SkillsShDiscoverableSkill[]>([]);
  const [loading, setLoading] = useState(false);
  const [shLoading, setShLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const loadAll = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    try {
      const [inst, repoList, disc] = await Promise.all([
        skillsApi.getInstalled().catch(() => []),
        skillsApi.getRepos().catch(() => []),
        skillsApi
          .discoverAvailable(forceRefresh)
          .catch(() => ({ skills: [], failures: [] })),
      ]);
      setInstalled(inst);
      setRepos(repoList);
      setDiscovered(disc.skills ?? []);
    } finally {
      setLoading(false);
    }
  }, []);

  const searchRegistry = useCallback(async (q: string) => {
    const trimmed = q.trim() || "claude";
    setShLoading(true);
    try {
      const res = await skillsApi.searchSkillsSh(trimmed, 30, 0);
      setShResults(res.skills ?? []);
    } catch (e) {
      toast.error(
        `skills.sh search failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      setShResults([]);
    } finally {
      setShLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  useEffect(() => {
    if (tab === "skillsSh" && shResults.length === 0 && !shLoading) {
      void searchRegistry(shQuery);
    }
  }, [tab]);

  const installedByDir = useMemo(() => {
    const map = new Map<string, InstalledSkill>();
    for (const s of installed) {
      map.set(s.directory.toLowerCase(), s);
    }
    return map;
  }, [installed]);

  const repoKeySet = useMemo(() => {
    const set = new Set<string>();
    for (const r of repos) {
      set.add(`${r.owner}/${r.name}`.toLowerCase());
    }
    return set;
  }, [repos]);

  const filteredDiscovered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return discovered;
    return discovered.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.directory.toLowerCase().includes(q) ||
        `${s.repoOwner}/${s.repoName}`.toLowerCase().includes(q),
    );
  }, [discovered, query]);

  const handleInstallSkill = async (skill: DiscoverableSkill) => {
    setBusyKey(skill.key);
    try {
      await skillsApi.installUnified(skill, "claude");
      toast.success(`Installed Claude skill “${skill.name}”`);
      const inst = await skillsApi.getInstalled().catch(() => installed);
      setInstalled(inst);
    } catch (e) {
      toast.error(
        `Install failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleUninstallSkill = async (skill: InstalledSkill) => {
    setBusyKey(skill.directory);
    try {
      await skillsApi.uninstallUnified(skill.id);
      toast.success(`Uninstalled “${skill.name}”`);
      const inst = await skillsApi.getInstalled().catch(() => []);
      setInstalled(inst);
    } catch (e) {
      toast.error(
        `Uninstall failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddRepo = async (repo: CuratedSkillRepo) => {
    const key = `${repo.owner}/${repo.name}`;
    setBusyKey(key);
    try {
      await skillsApi.addRepo({
        owner: repo.owner,
        name: repo.name,
        branch: repo.branch,
        enabled: true,
      });
      toast.success(`Added ${key} — scanning skills…`);
      await loadAll(true);
      setTab("discover");
    } catch (e) {
      toast.error(
        `Failed to add ${key}: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <>
      <AppPageHeader
        icon={<BookMarked className="h-5 w-5" strokeWidth={1.5} />}
        title="Claude Skill Browser"
        subtitle={`${discovered.length} discovered · ${installed.length} installed`}
        actions={
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading}
            onClick={() => void loadAll(true)}
            className="h-8 gap-1.5"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
            <span>Refresh Repos</span>
          </Button>
        }
      />

      <div className="shrink-0 border-b border-border px-6 pt-1">
        <PageTabs
          size="sm"
          aria-label="Claude Skill Browser tabs"
          idPrefix="claude-skill-browser"
          controls="main-content"
          value={tab}
          onValueChange={(v) => setTab(v as SkillBrowserTab)}
          items={[
            { value: "discover", label: `Repo Skills (${discovered.length})` },
            { value: "skillsSh", label: "skills.sh Registry" },
            { value: "repos", label: "Curated Repositories" },
          ]}
        />
      </div>

      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable px-6 py-5 space-y-5"
      >
        {tab === "discover" && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 max-w-md flex-1">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-3" />
                  <Input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter discovered Claude skills…"
                    className="pl-9"
                  />
                </div>
                <VoiceControl
                  compact
                  onTranscript={(text) => setQuery(text.trim())}
                />
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setTab("repos")}
                className="gap-1.5"
              >
                <FolderGit2 className="h-3.5 w-3.5" />
                Add Curated Skill Repos
              </Button>
            </div>

            {loading ? (
              <div className="flex items-center gap-2 py-12 text-sm text-fg-3">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Scanning skill repositories…</span>
              </div>
            ) : filteredDiscovered.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border p-10 text-center space-y-3">
                <p className="text-sm font-medium text-fg-1">
                  No skills discovered yet
                </p>
                <p className="text-xs text-fg-3">
                  Add one of the curated Claude Skill repositories (such as Anthropic Official Skills) or search the live skills.sh registry.
                </p>
                <div className="flex justify-center gap-2">
                  <Button size="sm" onClick={() => setTab("repos")}>
                    Browse Curated Repos
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setTab("skillsSh")}
                  >
                    Search skills.sh
                  </Button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3 pb-8">
                {filteredDiscovered.map((skill) => {
                  const inst = installedByDir.get(skill.directory.toLowerCase());
                  const isBusy =
                    busyKey === skill.key || busyKey === skill.directory;
                  return (
                    <div
                      key={skill.key}
                      className="flex flex-col justify-between rounded-xl border border-border bg-surface p-4 space-y-3"
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-sm font-semibold text-fg-1 truncate">
                            {skill.name}
                          </h3>
                          {inst && (
                            <Badge
                              variant="outline"
                              className="h-5 shrink-0 gap-1 border-emerald-500/30 bg-emerald-500/10 px-2 text-[11px] text-emerald-600 dark:text-emerald-400"
                            >
                              <Check className="h-3 w-3" />
                              Installed
                            </Badge>
                          )}
                        </div>
                        <p className="text-[11px] text-fg-3">
                          {skill.repoOwner}/{skill.repoName} ·{" "}
                          <code>{skill.directory}</code>
                        </p>
                        <p className="text-xs text-fg-2 line-clamp-3">
                          {skill.description || "Claude Code skill package."}
                        </p>
                      </div>

                      <div className="flex items-center justify-between pt-2 border-t border-border/60">
                        {skill.readmeUrl ? (
                          <a
                            href={skill.readmeUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs text-fg-3 hover:text-fg-1"
                          >
                            <ExternalLink className="h-3 w-3" />
                            <span>SKILL.md</span>
                          </a>
                        ) : (
                          <span />
                        )}
                        {inst ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={isBusy}
                            onClick={() => void handleUninstallSkill(inst)}
                            className="h-7 gap-1 px-2.5 text-xs text-red-600 dark:text-red-400"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Trash2 className="h-3 w-3" />
                            )}
                            Remove
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => void handleInstallSkill(skill)}
                            className="h-7 gap-1 px-2.5 text-xs"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Download className="h-3 w-3" />
                            )}
                            Install
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {tab === "skillsSh" && (
          <>
            <form
              className="flex max-w-lg gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void searchRegistry(shQuery);
              }}
            >
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-3" />
                <Input
                  value={shQuery}
                  onChange={(e) => setShQuery(e.target.value)}
                  placeholder="Search skills.sh (e.g. react, rust, tdd, pdf, git)…"
                  className="pl-9"
                />
              </div>
              <Button type="submit" disabled={shLoading}>
                Search
              </Button>
            </form>

            {shLoading ? (
              <div className="flex items-center gap-2 py-12 text-sm text-fg-3">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Searching skills.sh…</span>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3 pb-8">
                {shResults.map((skill) => {
                  const inst = installedByDir.get(skill.directory.toLowerCase());
                  const isBusy =
                    busyKey === skill.key || busyKey === skill.directory;
                  const discoverable: DiscoverableSkill = {
                    key: skill.key,
                    name: skill.name,
                    description: `${skill.repoOwner}/${skill.repoName}`,
                    directory: skill.directory,
                    readmeUrl: skill.readmeUrl,
                    repoOwner: skill.repoOwner,
                    repoName: skill.repoName,
                    repoBranch: skill.repoBranch,
                  };
                  return (
                    <div
                      key={skill.key}
                      className="flex flex-col justify-between rounded-xl border border-border bg-surface p-4 space-y-3"
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-sm font-semibold text-fg-1 truncate">
                            {skill.name}
                          </h3>
                          <Badge variant="outline" className="h-5 text-[10px]">
                            {skill.installs.toLocaleString()} installs
                          </Badge>
                        </div>
                        <p className="text-[11px] text-fg-3">
                          {skill.repoOwner}/{skill.repoName} ·{" "}
                          <code>{skill.directory}</code>
                        </p>
                      </div>

                      <div className="flex items-center justify-between pt-2 border-t border-border/60">
                        {skill.readmeUrl ? (
                          <a
                            href={skill.readmeUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs text-fg-3 hover:text-fg-1"
                          >
                            <ExternalLink className="h-3 w-3" />
                            <span>Repo</span>
                          </a>
                        ) : (
                          <span />
                        )}
                        {inst ? (
                          <Badge
                            variant="outline"
                            className="h-6 gap-1 border-emerald-500/30 bg-emerald-500/10 px-2 text-xs text-emerald-600 dark:text-emerald-400"
                          >
                            <Check className="h-3 w-3" />
                            Installed
                          </Badge>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => void handleInstallSkill(discoverable)}
                            className="h-7 gap-1 px-2.5 text-xs"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Download className="h-3 w-3" />
                            )}
                            Install
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {tab === "repos" && (
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 pb-8">
            {CURATED_CLAUDE_SKILL_REPOS.map((repo) => {
              const key = `${repo.owner}/${repo.name}`;
              const added = repoKeySet.has(key.toLowerCase());
              const isBusy = busyKey === key;
              return (
                <div
                  key={key}
                  className={cn(
                    "flex flex-col justify-between rounded-xl border bg-surface p-4 space-y-3",
                    repo.featured ? "border-primary/40" : "border-border",
                  )}
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5">
                          <h3 className="text-sm font-semibold text-fg-1">
                            {repo.title}
                          </h3>
                          {repo.featured && (
                            <Badge
                              variant="outline"
                              className="h-5 gap-1 border-primary/40 bg-primary/10 px-1.5 text-[10px] text-primary"
                            >
                              <Sparkles className="h-2.5 w-2.5" />
                              Featured
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs font-mono text-fg-3 mt-0.5">
                          github.com/{key}
                        </p>
                      </div>
                      <Badge variant="outline" className="text-[10px]">
                        {repo.category}
                      </Badge>
                    </div>
                    <p className="text-xs text-fg-2 leading-relaxed">
                      {repo.description}
                    </p>
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-border/60">
                    <a
                      href={`https://github.com/${key}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-fg-3 hover:text-fg-1"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span>GitHub</span>
                    </a>
                    {added ? (
                      <Badge
                        variant="outline"
                        className="h-6 gap-1 border-emerald-500/30 bg-emerald-500/10 px-2 text-xs text-emerald-600 dark:text-emerald-400"
                      >
                        <Check className="h-3 w-3" />
                        Added
                      </Badge>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => void handleAddRepo(repo)}
                        className="h-7 gap-1 px-2.5 text-xs"
                      >
                        {isBusy ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Plus className="h-3 w-3" />
                        )}
                        Add & Scan Repo
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
