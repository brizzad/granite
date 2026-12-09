import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FolderOpen,
  Github,
  Loader2,
  Play,
  RefreshCw,
  Server,
  Users,
  Wrench,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  playGameApi,
  type PlayGameInfo,
  type PlayMode,
  type PlayProgress,
  type PlaySetupStatus,
} from "@/lib/api/playGame";

const JOIN_KEY = "granite.play.lastJoinAddress";

/**
 * One-click "Play OurGame" (Granite v2.1+): downloads/updates the latest main into a
 * Granite-managed folder (Documents/OurGame-Play), installs Git/.NET when missing, builds,
 * imports and launches the game. A setup checklist shows what is ready and, for anything the
 * user must do (GitHub sign-in / repo access), the exact steps. "Update game" pulls the latest
 * main and prepares it without starting, so the next Play is instant.
 */
export function PlayGameCard() {
  const [info, setInfo] = useState<PlayGameInfo | null>(null);
  const [status, setStatus] = useState<PlaySetupStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<PlayProgress | null>(null);
  const [joinAddress, setJoinAddress] = useState(() => localStorage.getItem(JOIN_KEY) ?? "");
  const [opengl, setOpengl] = useState(false);

  const refresh = useCallback(async () => {
    setChecking(true);
    try {
      const [i, s] = await Promise.all([playGameApi.info(), playGameApi.status()]);
      setInfo(i);
      setStatus(s);
    } catch {
      // keep the last known state
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    let unlisten: (() => void) | undefined;
    void playGameApi.onProgress((p) => setProgress(p)).then((fn) => {
      unlisten = fn;
    });
    const onAuth = () => {
      setProgress(null); // an old "not signed in" error no longer applies
      void refresh();
    };
    window.addEventListener("granite:github-auth-changed", onAuth);
    return () => {
      unlisten?.();
      window.removeEventListener("granite:github-auth-changed", onAuth);
    };
  }, [refresh]);

  const run = async (mode: PlayMode, launch = true) => {
    if (launch && mode === "join") {
      if (!joinAddress.trim()) {
        toast.error("Type the host's address first (they see it in-game with F6).");
        return;
      }
      localStorage.setItem(JOIN_KEY, joinAddress.trim());
    }
    setBusy(true);
    setProgress({ step: 0, total: 6, message: "Getting ready…", done: false, error: false });
    try {
      const msg = await playGameApi.play({ mode, joinAddress: joinAddress.trim(), opengl, launch });
      toast.success(msg);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e), { duration: 15000 });
    } finally {
      setBusy(false);
      void refresh();
    }
  };

  const signIn = () => window.dispatchEvent(new Event("granite:open-github-signin"));

  const percent = progress ? Math.round((Math.min(progress.step, progress.total) / progress.total) * 100) : 0;
  const needsAction = status?.checks.filter((c) => c.state === "action") ?? [];
  const githubBlocked = needsAction.some((c) => c.id === "github");
  const setupOk = status?.checks.every((c) => c.state === "ok") ?? false;

  return (
    <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-lg font-semibold">
            Play OurGame
            {status?.updateAvailable && info?.installed ? (
              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-600">
                Update available (main @ {status.remoteCommit})
              </span>
            ) : null}
          </div>
          <div className="text-sm text-muted-foreground">
            One click: gets the latest version from main, installs what is missing, builds and starts the game.
            Your own project folder and branch are never touched.
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {info?.installed
              ? `Installed: v${info.version ?? "?"} (main @ ${info.commit ?? "?"})${
                  status?.remoteCommit && !status.updateAvailable ? " — up to date" : ""
                }.`
              : "Not downloaded yet — the first Play downloads and prepares it (a few minutes)."}
          </div>
        </div>
        <Button
          type="button"
          size="lg"
          disabled={busy}
          onClick={() => void run("solo")}
          className="h-11 gap-2 bg-emerald-600 px-6 text-base hover:bg-emerald-700"
        >
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Play className="h-5 w-5" />}
          {busy ? "Working…" : "Play"}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void run("solo", false)} className="gap-1.5">
          <Download className="h-4 w-4" /> {status?.updateAvailable && info?.installed ? "Update game now" : "Update game"}
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={busy || checking} onClick={() => void refresh()} className="gap-1.5">
          <RefreshCw className={`h-4 w-4 ${checking ? "animate-spin" : ""}`} /> Check for updates
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void run("host")} className="gap-1.5">
          <Server className="h-4 w-4" /> Host a game
        </Button>
        <Input
          value={joinAddress}
          onChange={(e) => setJoinAddress(e.target.value)}
          placeholder="Friend's address, e.g. 192.168.1.20"
          className="h-9 w-56"
          disabled={busy}
        />
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void run("join")} className="gap-1.5">
          <Users className="h-4 w-4" /> Join
        </Button>
        <label className="ml-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={opengl} onChange={(e) => setOpengl(e.target.checked)} disabled={busy} />
          Compatibility graphics (OpenGL)
        </label>
        {info?.installed ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void playGameApi.openFolder().catch(() => toast.info(info.playDir))}
            className="gap-1.5 text-xs"
          >
            <FolderOpen className="h-3.5 w-3.5" /> Game folder
          </Button>
        ) : null}
      </div>

      {progress && (busy || progress.done) ? (
        <div className="space-y-1.5">
          {busy ? (
            <div className="h-2 w-full overflow-hidden rounded bg-muted">
              <div className="h-full bg-emerald-500 transition-all" style={{ width: `${percent}%` }} />
            </div>
          ) : null}
          <div className={`whitespace-pre-wrap text-xs ${progress.error ? "text-red-500" : "text-muted-foreground"}`}>
            {progress.message}
          </div>
        </div>
      ) : null}

      {/* Setup checklist: always shown when something needs attention, collapsed to one line when all is fine. */}
      {status ? (
        setupOk ? (
          <div className="flex items-center gap-1.5 text-xs text-emerald-600">
            <CheckCircle2 className="h-3.5 w-3.5" /> Setup complete: Git, GitHub access, .NET and Godot are ready.
          </div>
        ) : (
          <div className="space-y-2 rounded-lg border border-border/70 bg-background/60 p-3">
            <div className="flex items-center gap-1.5 text-sm font-medium">
              <Wrench className="h-4 w-4" /> Setup
              {needsAction.length === 0 ? (
                <span className="text-xs font-normal text-muted-foreground">— Play installs the rest automatically.</span>
              ) : (
                <span className="text-xs font-normal text-amber-600">— {needsAction.length} step(s) need you:</span>
              )}
            </div>
            {status.checks.map((c) => (
              <div key={c.id} className="flex items-start gap-2 text-xs">
                {c.state === "ok" ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                ) : c.state === "auto" ? (
                  <Download className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-600" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                )}
                <div className="min-w-0">
                  <span className="font-medium">{c.label}:</span>{" "}
                  <span className="whitespace-pre-wrap text-muted-foreground">{c.detail}</span>
                </div>
              </div>
            ))}
            {githubBlocked ? (
              <Button type="button" size="sm" onClick={signIn} className="gap-1.5">
                <Github className="h-4 w-4" /> Sign in with GitHub
              </Button>
            ) : null}
          </div>
        )
      ) : null}

      <div className="text-xs text-muted-foreground">
        Multiplayer: one person presses <b>Host a game</b> and reads their address in-game with <b>F6</b>; everyone else types
        it and presses <b>Join</b>. Over the internet use the same virtual LAN (e.g. Tailscale) — see “Multiplayer Setup.md”.
      </div>
    </div>
  );
}
