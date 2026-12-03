import { useCallback, useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { settingsApi } from "@/lib/api/settings";
import { toast } from "sonner";
import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Crown,
  ExternalLink,
  FileText,
  GitMerge,
  GitPullRequest,
  Github,
  Loader2,
  LogOut,
  Megaphone,
  MessageSquare,
  Plus,
  RefreshCw,
  Send,
  Shield,
  Trash2,
  Upload,
  UserPlus,
  X,
} from "lucide-react";
import {
  githubTeamApi,
  type AiChatMessage,
  type GithubAuthState,
  type GithubCollaborator,
  type GithubPullRequest,
  type TeamPolicy,
} from "@/lib/api/githubTeam";
import { Badge } from "@/components/ui/badge";
import { GraniteAvatar } from "@/components/granite/GraniteAccountBadge";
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

interface GitHubAdminSectionProps {
  repoPath: string;
  currentBranch: string;
  onClonedRepo: (dir: string) => void;
}

export function GitHubAdminSection({
  repoPath,
  currentBranch,
  onClonedRepo,
}: GitHubAdminSectionProps) {
  const [auth, setAuth] = useState<GithubAuthState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [adminExpanded, setAdminExpanded] = useState(false);

  // Sign-in dialog
  const [signInOpen, setSignInOpen] = useState(false);
  const [tokenInput, setTokenInput] = useState("");
  const [gameRepoInput, setGameRepoInput] = useState("brizzad/our-game");

  // PRs, Collaborators & AI Group Chat
  const [prs, setPrs] = useState<GithubPullRequest[]>([]);
  const [collaborators, setCollaborators] = useState<GithubCollaborator[]>([]);
  const [newCollabUser, setNewCollabUser] = useState("");
  const [aiChat, setAiChat] = useState<AiChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");

  // Create PR dialog
  const [prDialogOpen, setPrDialogOpen] = useState(false);
  const [prTitle, setPrTitle] = useState("");
  const [prBody, setPrBody] = useState("");

  // Admin Game Idea & AI File Policy
  const [gameIdea, setGameIdea] = useState("");
  const [policy, setPolicy] = useState<TeamPolicy>({
    admin_login: "brizzad",
    admin_only_paths: [
      "project.godot",
      "OurGame.csproj",
      "OurGame.sln",
      "scenes/main/Main.tscn",
      ".granite/**",
    ],
    member_allowed_paths: {},
  });
  const [adminOnlyText, setAdminOnlyText] = useState("");
  const [memberUserInput, setMemberUserInput] = useState("");
  const [memberPathsInput, setMemberPathsInput] = useState("");

  const loadGitHubData = useCallback(async () => {
    try {
      const a = await githubTeamApi.getAuth();
      setAuth(a);
      setGameRepoInput(a.game_repo || "brizzad/our-game");
      if (a.accepted_invites.length > 0) {
        toast.success(
          `Auto-accepted repo invite(s): ${a.accepted_invites.join(", ")}`,
        );
      }
      if (a.signed_in && a.game_repo) {
        const [prList, collabList, chatList] = await Promise.all([
          githubTeamApi.listPrs(a.game_repo).catch(() => []),
          a.is_admin
            ? githubTeamApi.listCollaborators(a.game_repo).catch(() => [])
            : Promise.resolve([]),
          githubTeamApi.listAiChat(a.game_repo, 30).catch(() => []),
        ]);
        setPrs(prList);
        setCollaborators(collabList);
        setAiChat(chatList);
      }
    } catch {
      // ignore initial offline error
    }
  }, []);

  const loadPolicy = useCallback(async () => {
    if (!repoPath.trim()) return;
    try {
      const cfg = await githubTeamApi.loadTeamPolicy(repoPath.trim());
      setGameIdea(cfg.game_idea);
      setPolicy(cfg.policy);
      setAdminOnlyText(cfg.policy.admin_only_paths.join("\n"));
    } catch {
      // ignore if folder not initialized
    }
  }, [repoPath]);

  useEffect(() => {
    void loadGitHubData();
    const onAuthChanged = () => void loadGitHubData();
    window.addEventListener("granite:github-auth-changed", onAuthChanged);
    return () => {
      window.removeEventListener("granite:github-auth-changed", onAuthChanged);
    };
  }, [loadGitHubData]);

  useEffect(() => {
    void loadPolicy();
  }, [loadPolicy]);

  const handleSignIn = async () => {
    setBusy("Signing in to GitHub…");
    try {
      const state = await githubTeamApi.signIn(tokenInput, gameRepoInput);
      setAuth(state);
      setTokenInput("");
      setSignInOpen(false);
      toast.success(
        state.is_admin
          ? `Signed in as @${state.login} (Admin)`
          : `Signed in as @${state.login}`,
      );
      if (state.accepted_invites.length > 0) {
        toast.success(
          `Automatically joined: ${state.accepted_invites.join(", ")}!`,
        );
      }
      window.dispatchEvent(new CustomEvent("granite:github-auth-changed"));
      await loadGitHubData();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleSignOut = async () => {
    setBusy("Signing out of GitHub…");
    try {
      await githubTeamApi.signOut();
      setAuth(null);
      setPrs([]);
      setCollaborators([]);
      setAiChat([]);
      toast.info("Signed out of GitHub.");
      window.dispatchEvent(new CustomEvent("granite:github-auth-changed"));
      await loadGitHubData();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleClonePrivateGameRepo = async () => {
    if (!auth?.game_repo) return;
    const dir = await openDialog({
      directory: true,
      multiple: false,
      title: "Select folder to clone the game repository into",
    });
    if (typeof dir !== "string" || !dir.trim()) return;
    const repoName = auth.game_repo.split("/").pop() || "our-game";
    const sep = dir.includes("\\") ? "\\" : "/";
    const target = `${dir.replace(/[\\/]+$/, "")}${sep}${repoName}`;
    setBusy(`Cloning ${auth.game_repo}…`);
    try {
      const msg = await githubTeamApi.cloneGameRepo(auth.game_repo, target);
      toast.success(msg);
      onClonedRepo(target);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleAddCollaborator = async () => {
    if (!auth?.game_repo || !newCollabUser.trim()) return;
    setBusy(`Inviting @${newCollabUser.trim()}…`);
    try {
      const msg = await githubTeamApi.addCollaborator(
        auth.game_repo,
        newCollabUser.trim(),
      );
      toast.success(msg);
      setNewCollabUser("");
      await loadGitHubData();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleRemoveCollaborator = async (username: string) => {
    if (!auth?.game_repo) return;
    setBusy(`Removing @${username}…`);
    try {
      const msg = await githubTeamApi.removeCollaborator(
        auth.game_repo,
        username,
      );
      toast.success(msg);
      await loadGitHubData();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleCreatePr = async () => {
    if (!auth?.game_repo || !currentBranch || !prTitle.trim()) return;
    setBusy("Opening Pull Request…");
    try {
      const pr = await githubTeamApi.createPr(
        auth.game_repo,
        prTitle,
        prBody,
        currentBranch,
        "main",
      );
      toast.success(`Opened PR #${pr.number}: ${pr.title}`);
      setPrTitle("");
      setPrBody("");
      setPrDialogOpen(false);
      await loadGitHubData();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleMergePr = async (num: number) => {
    if (!auth?.game_repo) return;
    setBusy(`Merging PR #${num}…`);
    try {
      const msg = await githubTeamApi.mergePr(auth.game_repo, num, "squash");
      toast.success(msg);
      await loadGitHubData();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleClosePr = async (num: number) => {
    if (!auth?.game_repo) return;
    setBusy(`Closing PR #${num}…`);
    try {
      const msg = await githubTeamApi.closePr(auth.game_repo, num);
      toast.success(msg);
      await loadGitHubData();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleSendAiChat = async () => {
    if (!auth?.game_repo || !chatInput.trim()) return;
    setBusy("Posting to AI Group Chat…");
    try {
      await githubTeamApi.postAiChat(auth.game_repo, chatInput.trim(), false);
      setChatInput("");
      const updated = await githubTeamApi
        .listAiChat(auth.game_repo, 30)
        .catch(() => aiChat);
      setAiChat(updated);
      toast.success("Posted to AI Group Chat — all 4 AIs can read it now!");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleAddMemberRule = () => {
    const user = memberUserInput.trim().toLowerCase().replace(/^@/, "");
    const paths = memberPathsInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!user || paths.length === 0) {
      toast.error("Enter a GitHub username and at least one path glob.");
      return;
    }
    setPolicy((prev) => ({
      ...prev,
      member_allowed_paths: {
        ...prev.member_allowed_paths,
        [user]: paths,
      },
    }));
    setMemberUserInput("");
    setMemberPathsInput("");
  };

  const handleRemoveMemberRule = (user: string) => {
    setPolicy((prev) => {
      const next = { ...prev.member_allowed_paths };
      delete next[user];
      return { ...prev, member_allowed_paths: next };
    });
  };

  const handleUploadIdeaFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setGameIdea(reader.result);
        toast.success(`Loaded ${file.name} into Game Idea editor.`);
      }
    };
    reader.readAsText(file);
  };

  const handleSaveBroadcast = async (push: boolean) => {
    if (!repoPath.trim() || !auth?.game_repo) {
      toast.error("Select your local game repo folder first.");
      return;
    }
    const updatedPolicy: TeamPolicy = {
      ...policy,
      admin_login: auth.login,
      admin_only_paths: adminOnlyText
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean),
    };
    setBusy(
      push
        ? "Broadcasting Game Idea & AI rules to GitHub…"
        : "Saving Game Idea & AI rules locally…",
    );
    try {
      const msg = await githubTeamApi.saveTeamPolicy(
        repoPath.trim(),
        auth.game_repo,
        gameIdea,
        updatedPolicy,
        push,
      );
      setPolicy(updatedPolicy);
      toast.success(msg);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const myAllowedPaths =
    auth?.signed_in && !auth.is_admin
      ? policy.member_allowed_paths[auth.login.toLowerCase()] ?? []
      : [];

  return (
    <div className="space-y-4">
      {/* GitHub Account Card */}
      <div className="rounded-xl border border-border bg-surface p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {auth?.signed_in ? (
            <GraniteAvatar
              avatarUrl={auth.avatar_url}
              login={auth.login}
              size="md"
            />
          ) : (
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-subtle">
              <Github className="h-4 w-4 text-fg-1" />
            </div>
          )}
          <div className="min-w-0">
            {auth?.signed_in ? (
              <>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-fg-1 truncate">
                    @{auth.login}
                  </span>
                  {auth.is_admin ? (
                    <Badge className="gap-1 bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30 text-[10px]">
                      <Crown className="h-3 w-3" />
                      Admin
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-[10px]">
                      Teammate
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-fg-3 truncate">
                  Game Repo: <span className="font-mono">{auth.game_repo}</span>
                </p>
              </>
            ) : (
              <>
                <p className="text-sm font-semibold text-fg-1">
                  Sign in with GitHub
                </p>
                <p className="text-xs text-fg-3">
                  Auto-accepts your team invite, configures Git identity, and enables PRs & Admin sync.
                </p>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {auth?.signed_in ? (
            <>
              {(!repoPath.trim() || auth.is_admin) && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={Boolean(busy)}
                  onClick={() => void handleClonePrivateGameRepo()}
                  className="h-8 gap-1.5 text-xs"
                >
                  Clone Game Repo
                </Button>
              )}
              {currentBranch &&
                currentBranch !== "main" &&
                currentBranch !== "master" && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={Boolean(busy)}
                    onClick={() => {
                      setPrTitle(`feat: ${currentBranch.split("/").pop() ?? ""}`);
                      setPrDialogOpen(true);
                    }}
                    className="h-8 gap-1.5 text-xs"
                  >
                    <GitPullRequest className="h-3.5 w-3.5" />
                    Open Pull Request
                  </Button>
                )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={Boolean(busy)}
                onClick={() => void loadGitHubData()}
                className="h-8 w-8 p-0"
                title="Refresh GitHub"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => void handleSignOut()}
                className="h-8 gap-1 text-xs text-fg-3"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </Button>
            </>
          ) : (
            <Button
              type="button"
              size="sm"
              onClick={() => setSignInOpen(true)}
              className="h-8 gap-1.5"
            >
              <Github className="h-3.5 w-3.5" />
              Sign in with GitHub
            </Button>
          )}
        </div>
      </div>

      {/* Teammate Read-Only Game Idea & AI Scope Card */}
      {auth?.signed_in && !auth.is_admin && (gameIdea.trim() || myAllowedPaths.length > 0) && (
        <div className="rounded-xl border border-primary/30 bg-primary/5 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-fg-1">
            <Megaphone className="h-4 w-4 text-primary" />
            <span>Admin Game Vision & Your AI File Scope</span>
          </div>
          {gameIdea.trim() && (
            <p className="text-xs text-fg-2 whitespace-pre-wrap rounded-md border border-border/60 bg-surface/80 p-3">
              {gameIdea}
            </p>
          )}
          <div className="flex flex-wrap gap-2 text-xs">
            <span className="text-fg-3">Your AI can edit:</span>
            {myAllowedPaths.length > 0 ? (
              myAllowedPaths.map((p) => (
                <Badge key={p} variant="outline" className="font-mono text-[11px]">
                  {p}
                </Badge>
              ))
            ) : (
              <span className="text-fg-2">All non-protected folders</span>
            )}
          </div>
        </div>
      )}

      {/* Shared AI Group Chat (Live across all 4 PCs) */}
      {auth?.signed_in && (
        <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-primary" />
              <div>
                <h3 className="text-sm font-semibold text-fg-1">
                  AI Team Group Chat ({aiChat.length})
                </h3>
                <p className="text-xs text-fg-3">
                  Live group chat across all 4 PCs — AIs post & grab C# signals, scene paths, and questions here automatically.
                </p>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={Boolean(busy)}
              onClick={() => void loadGitHubData()}
              className="h-7 gap-1 text-xs"
            >
              <RefreshCw className="h-3 w-3" />
              Refresh
            </Button>
          </div>

          <div className="max-h-56 overflow-y-auto space-y-2 rounded-lg border border-border/60 bg-subtle/30 p-3">
            {aiChat.length === 0 ? (
              <p className="text-xs text-fg-3 text-center py-4">
                No messages yet. Post a note below or let your AI post updates using <span className="font-mono">ai_chat_post</span>!
              </p>
            ) : (
              aiChat.map((m) => (
                <div
                  key={m.id}
                  className="rounded-md border border-border/60 bg-surface px-3 py-2 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {m.is_ai && (
                        <Badge className="gap-1 bg-primary/15 text-primary border border-primary/30 text-[10px] px-1.5 py-0">
                          <Bot className="h-2.5 w-2.5" />
                          AI
                        </Badge>
                      )}
                      <span className="font-mono font-semibold text-fg-1">
                        @{m.author}
                      </span>
                    </div>
                    <span className="text-[10px] text-fg-3">
                      {new Date(m.created_at).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-fg-2 whitespace-pre-wrap">{m.body}</p>
                </div>
              ))
            )}
          </div>

          <div className="flex gap-2">
            <Input
              placeholder="Drop a note, C# interface, or question for everyone's AIs..."
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendAiChat();
                }
              }}
              className="text-xs"
            />
            <Button
              type="button"
              size="sm"
              disabled={Boolean(busy) || !chatInput.trim()}
              onClick={() => void handleSendAiChat()}
              className="gap-1.5 shrink-0"
            >
              <Send className="h-3.5 w-3.5" />
              Post
            </Button>
          </div>
        </div>
      )}

      {/* Open Pull Requests (visible to everyone, Merge/Close for Admin) */}
      {auth?.signed_in && (
        <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <GitPullRequest className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-semibold text-fg-1">
                Open Pull Requests ({prs.length})
              </h3>
            </div>
            <span className="text-xs text-fg-3">
              {auth.is_admin
                ? "Admin mode: review & 1-click merge teammate PRs"
                : "Push your feature branch, then click Open Pull Request"}
            </span>
          </div>

          {prs.length === 0 ? (
            <p className="text-xs text-fg-3 py-1">No open Pull Requests right now.</p>
          ) : (
            <div className="space-y-2">
              {prs.map((pr) => (
                <div
                  key={pr.number}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-subtle/40 px-3 py-2 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-fg-3">#{pr.number}</span>
                      <span className="font-medium text-fg-1 truncate">
                        {pr.title}
                      </span>
                    </div>
                    <p className="text-[11px] text-fg-3">
                      @{pr.author} · <span className="font-mono">{pr.head_branch}</span> →{" "}
                      <span className="font-mono">{pr.base_branch}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => void settingsApi.openExternal(pr.html_url)}
                      className="h-7 px-2 text-xs gap-1"
                    >
                      <ExternalLink className="h-3 w-3" />
                      View
                    </Button>
                    {auth.is_admin && (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          disabled={Boolean(busy)}
                          onClick={() => void handleMergePr(pr.number)}
                          className="h-7 px-2.5 text-xs gap-1"
                        >
                          <GitMerge className="h-3 w-3" />
                          Merge
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={Boolean(busy)}
                          onClick={() => void handleClosePr(pr.number)}
                          className="h-7 px-2 text-xs"
                          title="Close PR"
                        >
                          <X className="h-3 w-3" />
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ADMIN-ONLY CONTROL CENTER (collapsible to reduce visual clutter) */}
      {auth?.signed_in && auth.is_admin && (
        <div className="rounded-xl border border-amber-500/35 bg-surface overflow-hidden">
          <button
            type="button"
            onClick={() => setAdminExpanded((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-5 py-3.5 text-left hover:bg-subtle/40 transition-colors"
          >
            <div className="flex items-center gap-2">
              <Crown className="h-4 w-4 text-amber-500 shrink-0" />
              <div>
                <h3 className="text-sm font-semibold text-fg-1">
                  Admin Control Center (Owner Only)
                </h3>
                <p className="text-xs text-fg-3">
                  Manage collaborators, broadcast Game Idea, and set AI file scopes
                </p>
              </div>
            </div>
            {adminExpanded ? (
              <ChevronDown className="h-4 w-4 text-fg-3 shrink-0" />
            ) : (
              <ChevronRight className="h-4 w-4 text-fg-3 shrink-0" />
            )}
          </button>

          {adminExpanded && (
            <div className="border-t border-border p-5 space-y-5">

          {/* 1. Team Collaborators */}
          <div className="space-y-2.5">
            <Label className="text-xs font-semibold text-fg-1 flex items-center gap-1.5">
              <UserPlus className="h-3.5 w-3.5" />
              Team Roster & Auto-Add Friends ({collaborators.length})
            </Label>
            <div className="flex gap-2">
              <Input
                placeholder="Friend's GitHub username (e.g. alexdev)"
                value={newCollabUser}
                onChange={(e) => setNewCollabUser(e.target.value)}
                className="text-xs"
              />
              <Button
                type="button"
                size="sm"
                disabled={Boolean(busy) || !newCollabUser.trim()}
                onClick={() => void handleAddCollaborator()}
                className="gap-1 shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                Add to Repo
              </Button>
            </div>
            {collaborators.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {collaborators.map((c) => (
                  <div
                    key={`${c.login}-${c.pending}`}
                    className="flex items-center gap-1.5 rounded-full border border-border bg-subtle/60 px-2.5 py-1 text-xs"
                  >
                    <span className="font-mono">@{c.login}</span>
                    <span className="text-[10px] text-fg-3">
                      ({c.pending ? "pending — auto-joins on sign-in" : c.role})
                    </span>
                    {c.login.toLowerCase() !== auth.login.toLowerCase() && (
                      <button
                        type="button"
                        onClick={() => void handleRemoveCollaborator(c.login)}
                        className="text-fg-3 hover:text-red-500"
                        title={`Remove @${c.login}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 2. Broadcast Game Idea to all teammates' AIs */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label className="text-xs font-semibold text-fg-1 flex items-center gap-1.5">
                <FileText className="h-3.5 w-3.5" />
                Shared Game Idea & AI Context (`.granite/GAME_IDEA.md` + `AGENTS.md`)
              </Label>
              <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs text-fg-2 hover:bg-subtle">
                <Upload className="h-3 w-3" />
                <span>Upload .md / .txt</span>
                <input
                  type="file"
                  accept=".md,.txt"
                  className="hidden"
                  onChange={handleUploadIdeaFile}
                />
              </label>
            </div>
            <Textarea
              rows={5}
              placeholder="Describe the game vision, core loop, art style, C# architecture, and current sprint goals. Every teammate's OpenCode AI will automatically receive this!"
              value={gameIdea}
              onChange={(e) => setGameIdea(e.target.value)}
              className="text-xs font-mono"
            />
          </div>

          {/* 3. AI File Permissions */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-fg-1 flex items-center gap-1.5">
                <Shield className="h-3.5 w-3.5" />
                Admin-Only Protected Files (one glob per line)
              </Label>
              <Textarea
                rows={5}
                value={adminOnlyText}
                onChange={(e) => setAdminOnlyText(e.target.value)}
                className="text-xs font-mono"
              />
            </div>

            <div className="space-y-2">
              <Label className="text-xs font-semibold text-fg-1">
                Per-Teammate AI Allowed Folders
              </Label>
              <div className="flex gap-1.5">
                <Input
                  placeholder="@username"
                  value={memberUserInput}
                  onChange={(e) => setMemberUserInput(e.target.value)}
                  className="w-32 text-xs"
                />
                <Input
                  placeholder="scenes/player/**, scripts/player/**"
                  value={memberPathsInput}
                  onChange={(e) => setMemberPathsInput(e.target.value)}
                  className="text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleAddMemberRule}
                  className="shrink-0"
                >
                  Set
                </Button>
              </div>
              <div className="space-y-1 max-h-32 overflow-y-auto">
                {Object.entries(policy.member_allowed_paths).map(
                  ([user, paths]) => (
                    <div
                      key={user}
                      className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-subtle/40 px-2.5 py-1 text-xs"
                    >
                      <div className="truncate">
                        <span className="font-mono font-medium">@{user}</span>:{" "}
                        <span className="font-mono text-fg-3">
                          {paths.join(", ")}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemoveMemberRule(user)}
                        className="text-fg-3 hover:text-red-500"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ),
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-border">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={Boolean(busy) || !repoPath.trim()}
              onClick={() => void handleSaveBroadcast(false)}
              className="gap-1.5"
            >
              <Check className="h-3.5 w-3.5" />
              Save Locally
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={Boolean(busy) || !repoPath.trim()}
              onClick={() => void handleSaveBroadcast(true)}
              className="gap-1.5"
            >
              {busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Megaphone className="h-3.5 w-3.5" />
              )}
              Broadcast to All Teammates' AIs
            </Button>
          </div>
            </div>
          )}
        </div>
      )}

      {/* Sign In with GitHub Dialog */}
      <Dialog open={signInOpen} onOpenChange={setSignInOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Github className="h-4 w-4" />
              Sign in with GitHub
            </DialogTitle>
            <DialogDescription>
              Create a GitHub token with <span className="font-mono">repo</span> scope. Granite will sign you in, auto-accept your team invite, and configure Git automatically.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                const tokenUrl =
                  "https://github.com/settings/tokens/new?scopes=repo&description=Granite+Game+Studio";
                void settingsApi.openExternal(tokenUrl).catch(async () => {
                  try {
                    await navigator.clipboard.writeText(tokenUrl);
                    toast.info(
                      "Couldn't open browser automatically — GitHub token link copied to clipboard.",
                    );
                  } catch {
                    toast.error(`Open in your browser: ${tokenUrl}`);
                  }
                });
              }}
              className="w-full gap-1.5"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open GitHub to Generate Token (1 Click)
            </Button>
            <div className="space-y-1.5">
              <Label htmlFor="gh-token">GitHub Personal Access Token</Label>
              <Input
                id="gh-token"
                type="password"
                placeholder="ghp_... or github_pat_..."
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="gh-game-repo">Shared Game Repository</Label>
              <Input
                id="gh-game-repo"
                placeholder="brizzad/our-game"
                value={gameRepoInput}
                onChange={(e) => setGameRepoInput(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setSignInOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={Boolean(busy) || !tokenInput.trim()}
              onClick={() => void handleSignIn()}
            >
              Sign In
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Open Pull Request Dialog */}
      <Dialog open={prDialogOpen} onOpenChange={setPrDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Open Pull Request to main</DialogTitle>
            <DialogDescription>
              Submit <span className="font-mono">{currentBranch}</span> for the Admin to review and merge into <span className="font-mono">main</span>.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="pr-title">PR Title</Label>
              <Input
                id="pr-title"
                value={prTitle}
                onChange={(e) => setPrTitle(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pr-body">What did you build / change?</Label>
              <Textarea
                id="pr-body"
                rows={4}
                placeholder="Summarize scenes, C# scripts, and assets changed..."
                value={prBody}
                onChange={(e) => setPrBody(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setPrDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={Boolean(busy) || !prTitle.trim()}
              onClick={() => void handleCreatePr()}
            >
              Create Pull Request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
