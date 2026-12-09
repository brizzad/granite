import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  CheckCircle2,
  ExternalLink,
  FolderGit2,
  Github,
  Loader2,
  Terminal,
} from "lucide-react";
import { githubTeamApi, type GithubAuthState } from "@/lib/api/githubTeam";
import { settingsApi } from "@/lib/api/settings";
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

const LAST_REPO_KEY = "granite:git:lastRepo";
const PROJECTS_STORAGE_KEY = "granite:projects:list";

function syncProjectPathToStorage(projectPath: string, gameRepo: string) {
  if (!projectPath.trim()) return;
  localStorage.setItem(LAST_REPO_KEY, projectPath);
  try {
    const raw = localStorage.getItem(PROJECTS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Array<{
      id: string;
      githubRepo?: string;
      localPath?: string;
    }>;
    if (!Array.isArray(parsed)) return;
    const updated = parsed.map((p) =>
      p.id === "our-game" || p.githubRepo === gameRepo
        ? { ...p, githubRepo: gameRepo, localPath: projectPath }
        : p,
    );
    localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // ignore corrupt storage
  }
}

const GITHUB_TOKEN_URL =
  "https://github.com/settings/tokens/new?scopes=repo,read:org,workflow&description=Granite+Game+Studio";

export function GitHubSignInGate() {
  const [checked, setChecked] = useState(false);
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState("");
  const [gameRepo, setGameRepo] = useState("brizzad/our-game");
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    githubTeamApi
      .getAuth()
      .then((auth: GithubAuthState) => {
        if (!active) return;
        setGameRepo(auth.game_repo || "brizzad/our-game");
        if (auth.signed_in) {
          if (auth.project_path) {
            syncProjectPathToStorage(auth.project_path, auth.game_repo);
            window.dispatchEvent(new CustomEvent("granite:github-auth-changed"));
          }
          if (auth.accepted_invites.length > 0) {
            toast.success(
              `Auto-accepted team invite: ${auth.accepted_invites.join(", ")}`,
            );
          }
          setOpen(false);
        } else {
          setOpen(true);
        }
        setChecked(true);
      })
      .catch(() => {
        if (!active) return;
        setOpen(true);
        setChecked(true);
      });
    return () => {
      active = false;
    };
  }, []);

  // The Play card (and anything else) can reopen this dialog: window.dispatchEvent(new Event("granite:open-github-signin")).
  useEffect(() => {
    const reopen = () => {
      setError(null);
      setChecked(true);
      setOpen(true);
    };
    window.addEventListener("granite:open-github-signin", reopen);
    return () => window.removeEventListener("granite:open-github-signin", reopen);
  }, []);

  const handleSignIn = async () => {
    const trimmed = token.trim();
    if (!trimmed) {
      setError("Paste your GitHub Personal Access Token to continue.");
      return;
    }
    setSigningIn(true);
    setError(null);
    try {
      const res = await githubTeamApi.signIn(trimmed, gameRepo.trim());
      if (res.project_path) {
        syncProjectPathToStorage(res.project_path, res.game_repo);
      }

      const details: string[] = [];
      if (res.cli_signed_in) {
        details.push("gh CLI & Git signed in");
      } else {
        details.push("Git credentials configured");
      }
      if (res.accepted_invites.length > 0) {
        details.push(`accepted ${res.accepted_invites.join(", ")}`);
      }
      if (res.project_status) {
        details.push(res.project_status);
      }

      toast.success(`Welcome, @${res.login}!`, {
        description: details.join(" · "),
      });
      window.dispatchEvent(new CustomEvent("granite:github-auth-changed"));
      setToken("");
      setOpen(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setSigningIn(false);
    }
  };

  if (!checked || !open) return null;

  return (
    <Dialog open={open} onOpenChange={() => {}}>
      <DialogContent
        className="sm:max-w-md [&>button]:hidden"
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Github className="h-5 w-5" />
            Sign in with GitHub
          </DialogTitle>
          <DialogDescription>
            Sign in once to connect Granite to your team&apos;s game project.
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-lg border border-border/70 bg-muted/40 p-3 text-xs space-y-1.5 text-muted-foreground">
          <div className="flex items-center gap-2">
            <Terminal className="h-3.5 w-3.5 text-primary shrink-0" />
            <span>
              Automatically signs you into the{" "}
              <span className="font-mono text-foreground">gh</span> CLI &amp;
              Git credentials
            </span>
          </div>
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-3.5 w-3.5 text-primary shrink-0" />
            <span>Auto-accepts your pending GitHub team repository invite</span>
          </div>
          <div className="flex items-center gap-2">
            <FolderGit2 className="h-3.5 w-3.5 text-primary shrink-0" />
            <span>
              Automatically clones &amp; adds{" "}
              <span className="font-mono text-foreground">{gameRepo}</span> to
              your Projects
            </span>
          </div>
        </div>

        <div className="space-y-3 py-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full gap-1.5"
            onClick={() => {
              void settingsApi.openExternal(GITHUB_TOKEN_URL).catch(async () => {
                try {
                  await navigator.clipboard.writeText(GITHUB_TOKEN_URL);
                  toast.info(
                    "Couldn't open browser automatically — GitHub token link copied to clipboard.",
                  );
                } catch {
                  setError(`Open this link in your browser: ${GITHUB_TOKEN_URL}`);
                }
              });
            }}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            1. Open GitHub to Generate Token (1 Click)
          </Button>

          <div className="space-y-1.5">
            <Label htmlFor="gate-gh-token">
              2. Paste GitHub Personal Access Token
            </Label>
            <Input
              id="gate-gh-token"
              type="password"
              placeholder="ghp_... or github_pat_..."
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !signingIn && token.trim()) {
                  void handleSignIn();
                }
              }}
              autoFocus
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="gate-gh-repo">Team Game Repository</Label>
            <Input
              id="gate-gh-repo"
              placeholder="brizzad/our-game"
              value={gameRepo}
              onChange={(e) => setGameRepo(e.target.value)}
            />
          </div>

          {error && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}
        </div>

        <DialogFooter className="flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <button
            type="button"
            className="text-xs text-muted-foreground hover:text-foreground underline-offset-4 hover:underline text-left"
            onClick={() => setOpen(false)}
          >
            Skip for now
          </button>
          <Button
            type="button"
            disabled={signingIn || !token.trim()}
            onClick={() => void handleSignIn()}
            className="gap-1.5"
          >
            {signingIn ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Github className="h-4 w-4" />
            )}
            {signingIn ? "Signing in & setting up..." : "Sign in with GitHub"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
