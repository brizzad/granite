import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  Download,
  FolderGit2,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Unlock,
} from "lucide-react";
import {
  gitWorkflowApi,
  type GraniteGitStatus,
} from "@/lib/api/gitWorkflow";
import { GitHubAdminSection } from "@/components/granite/GitHubAdminSection";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

const LAST_REPO_KEY = "granite:git:lastRepo";
const TEAMMATE_NAME_KEY = "granite:git:teammateName";

export function GitWorkflowPanel() {
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [hasUpdate, setHasUpdate] = useState(false);

  const [repoPath, setRepoPath] = useState<string>(
    () => localStorage.getItem(LAST_REPO_KEY) ?? "",
  );
  const [teammateName, setTeammateName] = useState<string>(
    () => localStorage.getItem(TEAMMATE_NAME_KEY) ?? "",
  );
  const [status, setStatus] = useState<GraniteGitStatus | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  // Commit state
  const [commitMsg, setCommitMsg] = useState("");
  const [lockPathInput, setLockPathInput] = useState("");

  // Dialogs
  const [branchDialogOpen, setBranchDialogOpen] = useState(false);
  const [featureSlug, setFeatureSlug] = useState("");
  const [cloneDialogOpen, setCloneDialogOpen] = useState(false);
  const [cloneUrl, setCloneUrl] = useState("");
  const [cloneDir, setCloneDir] = useState("");
  const [initDialogOpen, setInitDialogOpen] = useState(false);
  const [initRemote, setInitRemote] = useState("");

  const refresh = useCallback(
    async (targetPath = repoPath) => {
      const trimmed = targetPath.trim();
      if (!trimmed) {
        setStatus(null);
        setBranches([]);
        return;
      }
      setBusy("Refreshing Git status…");
      try {
        const s = await gitWorkflowApi.status(trimmed);
        setStatus(s);
        if (s.is_git_repo) {
          const b = await gitWorkflowApi.branches(trimmed).catch(() => []);
          setBranches(b);
        } else {
          setBranches([]);
        }
      } catch (e) {
        toast.error(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(null);
      }
    },
    [repoPath],
  );

  useEffect(() => {
    if (repoPath.trim()) {
      localStorage.setItem(LAST_REPO_KEY, repoPath.trim());
      void refresh(repoPath.trim());
    }
  }, [repoPath, refresh]);

  const pickFolder = async (setter: (val: string) => void, title: string) => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title,
      });
      if (typeof selected === "string" && selected.trim()) {
        setter(selected.trim());
      }
    } catch {
      // cancelled
    }
  };

  const handleSync = async () => {
    if (!repoPath.trim()) return;
    setBusy("Syncing with team (pull --rebase + LFS pull)…");
    try {
      const msg = await gitWorkflowApi.sync(repoPath.trim());
      toast.success(msg || "Synced with team!");
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleCreateFeatureBranch = async () => {
    const cleanName = teammateName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-");
    const cleanFeat = featureSlug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-|-$/g, "");
    if (!cleanFeat) {
      toast.error("Enter a short feature name (e.g. player-dash).");
      return;
    }
    if (teammateName.trim()) {
      localStorage.setItem(TEAMMATE_NAME_KEY, teammateName.trim());
    }
    const branchName = cleanName
      ? `feat/${cleanName}/${cleanFeat}`
      : `feat/${cleanFeat}`;

    setBusy(`Creating ${branchName}…`);
    try {
      const msg = await gitWorkflowApi.checkout(
        repoPath.trim(),
        branchName,
        true,
      );
      toast.success(msg);
      setFeatureSlug("");
      setBranchDialogOpen(false);
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleSwitchBranch = async (branch: string) => {
    if (!repoPath.trim() || !branch || branch === status?.branch) return;
    setBusy(`Switching to ${branch}…`);
    try {
      const msg = await gitWorkflowApi.checkout(repoPath.trim(), branch, false);
      toast.success(msg);
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleCommitPush = async (push: boolean) => {
    if (!repoPath.trim()) return;
    setBusy(push ? "Committing & pushing…" : "Committing locally…");
    try {
      const msg = await gitWorkflowApi.commitAndPush(
        repoPath.trim(),
        commitMsg,
        push,
      );
      toast.success(msg);
      setCommitMsg("");
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleInitGodotLfs = async () => {
    if (!repoPath.trim()) {
      toast.error("Select a game folder first.");
      return;
    }
    setBusy("Initializing Godot 4 + Git LFS repository…");
    try {
      const msg = await gitWorkflowApi.initGodotLfs(
        repoPath.trim(),
        initRemote,
      );
      toast.success(msg);
      setInitDialogOpen(false);
      setInitRemote("");
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleClone = async () => {
    setBusy("Cloning repository & pulling Git LFS assets…");
    try {
      const msg = await gitWorkflowApi.clone(cloneUrl, cloneDir);
      toast.success(msg);
      setRepoPath(cloneDir.trim());
      setCloneDialogOpen(false);
      setCloneUrl("");
      setCloneDir("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleLockAsset = async (file: string, unlock = false) => {
    if (!repoPath.trim() || !file.trim()) return;
    setBusy(unlock ? `Unlocking ${file}…` : `Locking ${file}…`);
    try {
      const msg = await gitWorkflowApi.lfsLock(
        repoPath.trim(),
        file.trim(),
        unlock,
      );
      toast.success(msg || (unlock ? "Unlocked asset" : "Locked asset"));
      if (!unlock) setLockPathInput("");
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleCheckUpdates = async () => {
    setIsCheckingUpdate(true);
    try {
      const info = await invoke<{
        currentVersion: string;
        latestVersion: string;
        hasUpdate: boolean;
      }>("granite_studio_check_update");
      setHasUpdate(info.hasUpdate);
      if (info.hasUpdate) {
        toast.success(
          `Update v${info.latestVersion} available! Open Settings -> About to install.`,
        );
      } else {
        toast.info(`Granite v${info.currentVersion} is up to date.`);
      }
    } catch (e) {
      toast.error(
        `Update check failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      setIsCheckingUpdate(false);
    }
  };

  const isMainBranch =
    status?.is_git_repo &&
    (status.branch === "main" || status.branch === "master");

  return (
    <>
      <AppPageHeader
        icon={<FolderGit2 className="h-5 w-5" strokeWidth={1.5} />}
        title="Team Git & LFS Workflow"
        subtitle="4-person Godot collaboration — feature branches, one-click sync & Git LFS asset locks"
        actions={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={hasUpdate ? "default" : "outline"}
              disabled={isCheckingUpdate}
              onClick={() => void handleCheckUpdates()}
              className="h-8 gap-1.5"
            >
              {isCheckingUpdate ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>{hasUpdate ? "Update Available" : "Check Updates"}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setCloneDialogOpen(true)}
              className="h-8 gap-1.5"
            >
              <ArrowDownToLine className="h-3.5 w-3.5" />
              <span>Clone Repo</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={Boolean(busy) || !repoPath.trim()}
              onClick={() => void refresh()}
              className="h-8 gap-1.5"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} />
              <span>Refresh</span>
            </Button>
          </div>
        }
      />

      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
        {/* GitHub Sign-In, Pull Requests & Admin Control Center */}
        <GitHubAdminSection
          repoPath={repoPath}
          currentBranch={status?.branch ?? ""}
          onClonedRepo={(dir) => setRepoPath(dir)}
        />

        {/* Repo Selector Card */}
        <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-fg-1">
                Game Repository Folder
              </h2>
              <p className="text-xs text-fg-3">
                Select your local Godot 4 project folder to manage branches, sync, and Git LFS locks.
              </p>
            </div>
            {status?.is_git_repo && (
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline" className="gap-1 font-mono text-xs">
                  <GitBranch className="h-3 w-3" />
                  {status.branch}
                </Badge>
                {status.ahead > 0 && (
                  <Badge className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 text-xs">
                    ↑ {status.ahead} ahead
                  </Badge>
                )}
                {status.behind > 0 && (
                  <Badge className="bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30 text-xs">
                    ↓ {status.behind} behind
                  </Badge>
                )}
                <Badge
                  variant="outline"
                  className={cn(
                    "gap-1 text-xs",
                    status.lfs_installed && status.lfs_configured
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                      : "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400",
                  )}
                >
                  <ShieldCheck className="h-3 w-3" />
                  {status.lfs_installed
                    ? status.lfs_configured
                      ? "Git LFS Ready"
                      : "LFS Not Configured"
                    : "Git LFS Missing"}
                </Badge>
              </div>
            )}
          </div>

          <div className="flex gap-2">
            <Input
              placeholder="C:\Games\our-godot-game or ~/Games/our-godot-game"
              value={repoPath}
              onChange={(e) => setRepoPath(e.target.value)}
            />
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                void pickFolder(setRepoPath, "Select Godot Game Repository")
              }
              className="gap-1.5 shrink-0"
            >
              <FolderOpen className="h-4 w-4" />
              Browse
            </Button>
          </div>
        </div>

        {/* Not a git repo yet -> 1-Click Init Godot + LFS */}
        {repoPath.trim() && status && !status.is_git_repo && (
          <div className="rounded-xl border border-dashed border-border p-8 text-center space-y-3">
            <Sparkles className="mx-auto h-8 w-8 text-primary" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-fg-1">
                Initialize this folder for 4-Person Godot + Git LFS
              </p>
              <p className="text-xs text-fg-3 max-w-md mx-auto">
                Sets up <span className="font-mono">main</span>, installs Git LFS hooks, and writes a Godot 4{" "}
                <span className="font-mono">.gitattributes</span> (with lockable binary assets) and{" "}
                <span className="font-mono">.gitignore</span>.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() => setInitDialogOpen(true)}
              className="gap-1.5"
            >
              <Plus className="h-3.5 w-3.5" />
              Init Godot + LFS Repo
            </Button>
          </div>
        )}

        {/* Active Git Repo Controls */}
        {status?.is_git_repo && (
          <>
            {/* Guardrail Banner when on main */}
            {isMainBranch && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-700 dark:text-amber-300">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>
                    You are on <strong>{status.branch}</strong>. For a 4-person team, start a personal feature branch so nobody overwrites each other's scenes.
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setBranchDialogOpen(true)}
                  className="h-7 gap-1 text-xs"
                >
                  <GitBranch className="h-3.5 w-3.5" />
                  Start Feature Branch
                </Button>
              </div>
            )}

            {/* Quick Team Workflow Actions */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Branch & Sync Card */}
              <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-fg-1">
                    1. Sync & Branches
                  </h3>
                  {!status.lfs_configured && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setInitDialogOpen(true)}
                      className="h-7 text-xs gap-1"
                    >
                      <ShieldCheck className="h-3 w-3" />
                      Add Godot LFS Rules
                    </Button>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busy)}
                    onClick={() => void handleSync()}
                    className="gap-1.5"
                  >
                    <ArrowDownToLine className="h-3.5 w-3.5" />
                    Sync Team Changes
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={Boolean(busy)}
                    onClick={() => setBranchDialogOpen(true)}
                    className="gap-1.5"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    New Feature Branch
                  </Button>
                </div>

                {branches.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <Label htmlFor="granite-branch-select" className="text-xs text-fg-3">
                      Switch Local Branch
                    </Label>
                    <select
                      id="granite-branch-select"
                      value={status.branch}
                      disabled={Boolean(busy)}
                      onChange={(e) => void handleSwitchBranch(e.target.value)}
                      className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-xs text-fg-1"
                    >
                      {branches.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* Commit & Push Card */}
              <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-fg-1">
                    2. Save & Push Progress
                  </h3>
                  <span className="text-xs text-fg-3">
                    {status.changes.length} changed file(s)
                  </span>
                </div>

                <Input
                  placeholder="e.g. feat: add player double-jump and coyote time"
                  value={commitMsg}
                  onChange={(e) => setCommitMsg(e.target.value)}
                />

                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={Boolean(busy) || !commitMsg.trim()}
                    onClick={() => void handleCommitPush(true)}
                    className="gap-1.5"
                  >
                    <ArrowUpFromLine className="h-3.5 w-3.5" />
                    Commit & Push
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busy) || !commitMsg.trim()}
                    onClick={() => void handleCommitPush(false)}
                    className="gap-1.5"
                  >
                    <GitCommitHorizontal className="h-3.5 w-3.5" />
                    Commit Locally
                  </Button>
                </div>
              </div>
            </div>

            {/* Changed Files & Git LFS Locks */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Working Tree Changes */}
              <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
                <h3 className="text-sm font-semibold text-fg-1">
                  Changed Files ({status.changes.length})
                </h3>
                {status.changes.length === 0 ? (
                  <div className="flex items-center gap-2 py-4 text-xs text-fg-3">
                    <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                    <span>Working tree is clean.</span>
                  </div>
                ) : (
                  <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                    {status.changes.map((c) => (
                      <div
                        key={`${c.status}:${c.path}`}
                        className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-subtle/40 px-2.5 py-1.5 text-xs"
                      >
                        <span className="font-mono truncate text-fg-1">
                          {c.path}
                        </span>
                        <Badge variant="outline" className="text-[10px] shrink-0">
                          {c.status}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Git LFS Asset Locks */}
              <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
                <div>
                  <h3 className="text-sm font-semibold text-fg-1">
                    3. Git LFS Asset Locks ({status.lfs_locks.length})
                  </h3>
                  <p className="text-xs text-fg-3">
                    Lock binary assets (.blend, .glb, .png, .wav) while editing so teammates don't collide.
                  </p>
                </div>

                <div className="flex gap-2">
                  <Input
                    placeholder="assets/models/player.blend"
                    value={lockPathInput}
                    onChange={(e) => setLockPathInput(e.target.value)}
                    className="text-xs"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busy) || !lockPathInput.trim()}
                    onClick={() => void handleLockAsset(lockPathInput, false)}
                    className="gap-1 shrink-0"
                  >
                    <Lock className="h-3.5 w-3.5" />
                    Lock
                  </Button>
                </div>

                {status.lfs_locks.length === 0 ? (
                  <p className="text-xs text-fg-3 py-2">
                    No files are currently locked on the remote.
                  </p>
                ) : (
                  <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
                    {status.lfs_locks.map((l) => (
                      <div
                        key={l.id}
                        className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-subtle/40 px-2.5 py-1.5 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-mono truncate text-fg-1">
                            {l.path}
                          </p>
                          <p className="text-[10px] text-fg-3">
                            Locked by {l.owner}
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={Boolean(busy)}
                          onClick={() => void handleLockAsset(l.path, true)}
                          className="h-7 px-2 text-xs gap-1 shrink-0"
                        >
                          <Unlock className="h-3 w-3" />
                          Unlock
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {/* New Feature Branch Dialog */}
      <Dialog open={branchDialogOpen} onOpenChange={setBranchDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Start a Feature Branch</DialogTitle>
            <DialogDescription>
              Creates <span className="font-mono">feat/&lt;name&gt;/&lt;feature&gt;</span> so all 4 teammates can work in parallel without conflicts.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="granite-teammate">Your Name / Handle</Label>
              <Input
                id="granite-teammate"
                placeholder="e.g. nate, alex, sam"
                value={teammateName}
                onChange={(e) => setTeammateName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="granite-feature-slug">Feature Name</Label>
              <Input
                id="granite-feature-slug"
                placeholder="e.g. player-dash, inventory-ui, boss-ai"
                value={featureSlug}
                onChange={(e) => setFeatureSlug(e.target.value)}
                autoFocus
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setBranchDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={Boolean(busy) || !featureSlug.trim()}
              onClick={() => void handleCreateFeatureBranch()}
            >
              Create & Switch
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Clone Repo Dialog */}
      <Dialog open={cloneDialogOpen} onOpenChange={setCloneDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Clone Shared Game Repository</DialogTitle>
            <DialogDescription>
              Clones the Git repo and automatically enables & pulls Git LFS assets.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="granite-clone-url">GitHub Repository URL</Label>
              <Input
                id="granite-clone-url"
                placeholder="https://github.com/brizzad/our-game.git"
                value={cloneUrl}
                onChange={(e) => setCloneUrl(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="granite-clone-dir">Destination Folder</Label>
              <div className="flex gap-2">
                <Input
                  id="granite-clone-dir"
                  placeholder="C:\Games\our-game"
                  value={cloneDir}
                  onChange={(e) => setCloneDir(e.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    void pickFolder((selected) => {
                      const clean = selected.replace(/[\\/]+$/, "");
                      const repoName = cloneUrl
                        .trim()
                        .replace(/\.git$/i, "")
                        .replace(/\/+$/, "")
                        .split(/[/:]/)
                        .pop();
                      if (repoName && !clean.toLowerCase().endsWith(repoName.toLowerCase())) {
                        const sep = clean.includes("\\") ? "\\" : "/";
                        setCloneDir(`${clean}${sep}${repoName}`);
                      } else {
                        setCloneDir(clean);
                      }
                    }, "Select Clone Destination")
                  }
                >
                  Browse
                </Button>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setCloneDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={Boolean(busy) || !cloneUrl.trim() || !cloneDir.trim()}
              onClick={() => void handleClone()}
            >
              Clone Repo
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Init Godot + LFS Dialog */}
      <Dialog open={initDialogOpen} onOpenChange={setInitDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Configure Godot 4 + Git LFS</DialogTitle>
            <DialogDescription>
              Writes our 4-person Godot 4 <span className="font-mono">.gitattributes</span> (LFS + lockable binary assets) and{" "}
              <span className="font-mono">.gitignore</span> into this folder.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="granite-init-remote">
                GitHub Remote URL (optional)
              </Label>
              <Input
                id="granite-init-remote"
                placeholder="https://github.com/brizzad/our-game.git"
                value={initRemote}
                onChange={(e) => setInitRemote(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setInitDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void handleInitGodotLfs()}
            >
              Initialize Godot + LFS
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
