import { useCallback, useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import {
  Crown,
  FolderOpen,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Save,
  Shield,
  Trash2,
  Upload,
} from "lucide-react";
import {
  graniteAccountApi,
  type GraniteMemberPermissions,
  type GranitePermissions,
  type TeamPermissionsFile,
} from "@/lib/api/graniteAccount";
import {
  GraniteAvatar,
  useGraniteAccount,
} from "@/components/granite/GraniteAccountBadge";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";

const LAST_REPO_KEY = "granite:git:lastRepo";

type BoolPermKey = Exclude<keyof GranitePermissions, "allowed_paths">;

const PERMISSION_DEFS: {
  key: BoolPermKey;
  label: string;
  desc: string;
}[] = [
  {
    key: "can_direct_other_ais",
    label: "Direct Other AIs",
    desc: "Can redirect teammates' AIs via Discord #ai-chat",
  },
  {
    key: "can_post_ai_chat",
    label: "Post in AI Chat",
    desc: "Can post updates & questions in AI chat",
  },
  {
    key: "can_merge_prs",
    label: "Merge / Close PRs",
    desc: "Can squash-merge or close Pull Requests",
  },
  {
    key: "can_push_to_main",
    label: "Push to main",
    desc: "Allowed to push directly to main branch",
  },
  {
    key: "can_edit_protected_files",
    label: "Edit Protected Files",
    desc: "Can edit project.godot, Main.tscn, .granite/**",
  },
  {
    key: "can_edit_game_idea",
    label: "Edit Game Idea",
    desc: "Can edit & broadcast .granite/GAME_IDEA.md",
  },
  {
    key: "can_manage_collaborators",
    label: "Manage Team Roster",
    desc: "Can invite or remove GitHub collaborators",
  },
  {
    key: "can_lock_lfs_assets",
    label: "Lock LFS Assets",
    desc: "Can lock/unlock shared binary assets",
  },
  {
    key: "can_run_orchestrator",
    label: "Run AI Tasks",
    desc: "Can launch local Granite orchestrator tasks",
  },
  {
    key: "can_manage_mcps",
    label: "Manage MCPs",
    desc: "Can install or configure MCP servers",
  },
  {
    key: "can_manage_permissions",
    label: "Manage Permissions",
    desc: "Can edit other teammates' Granite permissions",
  },
];

export function TeamPermissionsPanel() {
  const { account, refresh: refreshAccount } = useGraniteAccount();
  const [repoPath, setRepoPath] = useState(
    () => localStorage.getItem(LAST_REPO_KEY) ?? "",
  );
  const [config, setConfig] = useState<TeamPermissionsFile | null>(null);
  const [newUser, setNewUser] = useState("");
  const [allowedPathDrafts, setAllowedPathDrafts] = useState<
    Record<string, string>
  >({});
  const [busy, setBusy] = useState<string | null>(null);

  const canManage = Boolean(
    account?.is_owner || account?.permissions.can_manage_permissions,
  );

  const loadPermissions = useCallback(async () => {
    if (!repoPath.trim()) return;
    setBusy("Loading Granite team permissions…");
    try {
      const cfg = await graniteAccountApi.loadPermissions(
        repoPath.trim(),
        account?.game_repo,
      );
      setConfig(cfg);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }, [repoPath, account?.game_repo]);

  useEffect(() => {
    if (repoPath.trim()) {
      void loadPermissions();
    }
  }, [loadPermissions, repoPath]);

  const pickRepo = async () => {
    const dir = await openDialog({
      directory: true,
      multiple: false,
      title: "Select your game repository folder",
    });
    if (typeof dir === "string" && dir.trim()) {
      setRepoPath(dir.trim());
      localStorage.setItem(LAST_REPO_KEY, dir.trim());
    }
  };

  const togglePerm = (memberKey: string, key: BoolPermKey, value: boolean) => {
    if (!config || !canManage) return;
    if (memberKey === "brizzad") return; // Owner always keeps full permissions
    setConfig((prev) => {
      if (!prev) return prev;
      const member = prev.members[memberKey];
      if (!member) return prev;
      return {
        ...prev,
        members: {
          ...prev.members,
          [memberKey]: {
            ...member,
            permissions: {
              ...member.permissions,
              [key]: value,
            },
          },
        },
      };
    });
  };

  const updateAllowedPaths = (memberKey: string, raw: string) => {
    if (!config || !canManage || memberKey === "brizzad") return;
    setAllowedPathDrafts((prev) => ({ ...prev, [memberKey]: raw }));
    const paths = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    setConfig((prev) => {
      if (!prev) return prev;
      const member = prev.members[memberKey];
      if (!member) return prev;
      return {
        ...prev,
        members: {
          ...prev.members,
          [memberKey]: {
            ...member,
            permissions: {
              ...member.permissions,
              allowed_paths: paths,
            },
          },
        },
      };
    });
  };

  const handleAddMember = async () => {
    const clean = newUser.trim().replace(/^@/, "");
    if (!clean || !config) return;
    const existingKey = clean.toLowerCase();
    if (config.members[existingKey]) {
      toast.info(`@${clean} is already in the team list.`);
      return;
    }
    setBusy(`Looking up @${clean} on GitHub…`);
    try {
      const entry = await graniteAccountApi.lookupGithubUser(clean);
      const key = entry.login.toLowerCase();
      if (config.members[key]) {
        toast.info(`@${entry.login} is already in the team list.`);
        return;
      }
      setConfig((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          members: {
            ...prev.members,
            [key]: entry,
          },
        };
      });
      setNewUser("");
      toast.success(`Added @${entry.login} with default teammate permissions.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleRemoveMember = (memberKey: string) => {
    if (!config || memberKey === "brizzad") return;
    setConfig((prev) => {
      if (!prev) return prev;
      const next = { ...prev.members };
      delete next[memberKey];
      return { ...prev, members: next };
    });
  };

  const handleSave = async (pushToGithub: boolean) => {
    if (!config || !repoPath.trim()) return;
    setBusy(
      pushToGithub
        ? "Saving & pushing team permissions to GitHub…"
        : "Saving team permissions…",
    );
    try {
      const msg = await graniteAccountApi.savePermissions(
        repoPath.trim(),
        config,
        pushToGithub,
      );
      toast.success(msg);
      await refreshAccount();
      window.dispatchEvent(new CustomEvent("granite:permissions-changed"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const sortedMembers: [string, GraniteMemberPermissions][] = config
    ? Object.entries(config.members).sort(([a], [b]) => {
        if (a === "brizzad") return -1;
        if (b === "brizzad") return 1;
        return a.localeCompare(b);
      })
    : [];

  return (
    <>
      <AppPageHeader
        icon={<Shield className="h-5 w-5" strokeWidth={1.5} />}
        title="Account & Permissions"
        subtitle={
          canManage
            ? "Owner Control (brizzad): manage everyone's Granite & repo permissions"
            : "Your Granite Account & active team permissions"
        }
        actions={
          canManage && config ? (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void handleSave(false)}
                className="h-8 gap-1.5"
              >
                <Save className="h-3.5 w-3.5" />
                Save
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={Boolean(busy)}
                onClick={() => void handleSave(true)}
                className="h-8 gap-1.5"
              >
                <Upload className="h-3.5 w-3.5" />
                Save &amp; Push to Team
              </Button>
            </div>
          ) : undefined
        }
      />

      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable px-6 py-5 space-y-5 pb-10"
      >
        {busy && (
          <div className="flex items-center gap-2 rounded-lg border border-border bg-subtle/60 px-3.5 py-2 text-xs text-fg-1">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
            <span>{busy}</span>
          </div>
        )}

        {/* Current User's Granite Account Card */}
        {account && (
          <div className="rounded-xl border border-border bg-surface p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <GraniteAvatar
                avatarUrl={account.avatar_url}
                login={account.login}
                size="lg"
              />
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-fg-1">
                    {account.display_name}
                  </span>
                  <span className="text-xs font-mono text-fg-3">
                    @{account.login}
                  </span>
                  {account.is_owner ? (
                    <Badge className="gap-1 bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30 text-[10px]">
                      <Crown className="h-3 w-3" />
                      Owner
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-[10px] capitalize">
                      {account.role}
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-fg-3 mt-0.5">
                  Granite Account linked to GitHub · Repo:{" "}
                  <span className="font-mono">{account.game_repo}</span>
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Input
                value={repoPath}
                onChange={(e) => {
                  setRepoPath(e.target.value);
                  localStorage.setItem(LAST_REPO_KEY, e.target.value);
                }}
                placeholder="Local game repo folder…"
                className="h-8 w-64 text-xs font-mono"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void pickRepo()}
                className="h-8 w-8 p-0"
                title="Pick repo folder"
              >
                <FolderOpen className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={Boolean(busy) || !repoPath.trim()}
                onClick={() => {
                  void loadPermissions();
                  void refreshAccount();
                }}
                className="h-8 w-8 p-0"
                title="Reload permissions"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        )}

        {/* Owner / Admin Permission Manager */}
        {canManage ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-fg-1">
                  Team Granite Permissions ({sortedMembers.length})
                </h2>
                <p className="text-xs text-fg-3">
                  Defaults match current Granite rules. Toggle any permission for a teammate and push to sync across all PCs.
                </p>
              </div>
              <div className="flex gap-2">
                <Input
                  placeholder="Add GitHub username…"
                  value={newUser}
                  onChange={(e) => setNewUser(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleAddMember();
                  }}
                  className="h-8 w-48 text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={Boolean(busy) || !newUser.trim() || !config}
                  onClick={() => void handleAddMember()}
                  className="h-8 gap-1"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Member
                </Button>
              </div>
            </div>

            {!repoPath.trim() ? (
              <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-fg-3">
                Select your local game repository folder above to load and manage{" "}
                <code>.granite/team-permissions.json</code>.
              </div>
            ) : (
              <div className="space-y-3">
                {sortedMembers.map(([key, member]) => {
                  const isOwnerRow = key === "brizzad";
                  return (
                    <div
                      key={key}
                      className="rounded-xl border border-border bg-surface p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-3">
                        <div className="flex items-center gap-2.5">
                          <GraniteAvatar
                            avatarUrl={member.avatar_url}
                            login={member.login}
                            size="md"
                          />
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-semibold text-fg-1">
                                @{member.login}
                              </span>
                              {isOwnerRow ? (
                                <Badge className="gap-1 bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30 text-[10px]">
                                  <Crown className="h-3 w-3" />
                                  Owner (Full Access)
                                </Badge>
                              ) : (
                                <Badge
                                  variant="outline"
                                  className="text-[10px] capitalize"
                                >
                                  {member.role}
                                </Badge>
                              )}
                            </div>
                            {member.display_name && (
                              <p className="text-[11px] text-fg-3">
                                {member.display_name}
                              </p>
                            )}
                          </div>
                        </div>
                        {!isOwnerRow && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => handleRemoveMember(key)}
                            className="h-7 gap-1 px-2 text-xs text-fg-3 hover:text-red-500"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Remove
                          </Button>
                        )}
                      </div>

                      {/* Permission Toggles Grid */}
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {PERMISSION_DEFS.map((def) => (
                          <label
                            key={def.key}
                            className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-subtle/30 px-3 py-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-medium text-fg-1 truncate">
                                {def.label}
                              </div>
                              <div className="text-[10px] text-fg-3 truncate">
                                {def.desc}
                              </div>
                            </div>
                            <Switch
                              disabled={isOwnerRow}
                              checked={Boolean(member.permissions[def.key])}
                              onCheckedChange={(v) => togglePerm(key, def.key, v)}
                            />
                          </label>
                        ))}
                      </div>

                      {!isOwnerRow && (
                        <div className="flex items-center gap-2 pt-1">
                          <span className="text-xs text-fg-3 shrink-0">
                            Allowed paths (empty = all non-protected):
                          </span>
                          <Input
                            value={
                              allowedPathDrafts[key] ??
                              member.permissions.allowed_paths.join(", ")
                            }
                            onChange={(e) =>
                              updateAllowedPaths(key, e.target.value)
                            }
                            onBlur={() =>
                              setAllowedPathDrafts((prev) => {
                                const next = { ...prev };
                                delete next[key];
                                return next;
                              })
                            }
                            placeholder="e.g. scripts/swamp/**, scenes/swamp/**"
                            className="h-7 text-xs font-mono"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : account ? (
          /* Teammate Read-Only View of Their Active Permissions */
          <div className="rounded-xl border border-border bg-surface p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-fg-1">
              <Lock className="h-4 w-4 text-fg-3" />
              <span>Your Active Granite Permissions (Managed by @brizzad)</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {PERMISSION_DEFS.map((def) => {
                const enabled = Boolean(account.permissions[def.key]);
                return (
                  <div
                    key={def.key}
                    className="flex items-center justify-between rounded-lg border border-border/70 bg-subtle/30 px-3 py-2 text-xs"
                  >
                    <span className="text-fg-1">{def.label}</span>
                    <Badge
                      variant="outline"
                      className={
                        enabled
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px]"
                          : "text-fg-3 text-[10px]"
                      }
                    >
                      {enabled ? "Allowed" : "Restricted"}
                    </Badge>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}
