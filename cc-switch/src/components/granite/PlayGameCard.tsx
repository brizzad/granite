import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { FolderOpen, Loader2, Play, Server, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  playGameApi,
  type PlayGameInfo,
  type PlayMode,
  type PlayProgress,
} from "@/lib/api/playGame";

const JOIN_KEY = "granite.play.lastJoinAddress";

/**
 * One-click "Play OurGame" (Granite v2.1.0): downloads/updates the latest main into a
 * Granite-managed folder (Documents/OurGame-Play), installs .NET 8 if needed, builds,
 * imports and launches the game. Solo, Host, or Join a friend's address.
 */
export function PlayGameCard() {
  const [info, setInfo] = useState<PlayGameInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<PlayProgress | null>(null);
  const [joinAddress, setJoinAddress] = useState(() => localStorage.getItem(JOIN_KEY) ?? "");
  const [opengl, setOpengl] = useState(false);

  const refresh = useCallback(() => {
    playGameApi.info().then(setInfo).catch(() => setInfo(null));
  }, []);

  useEffect(() => {
    refresh();
    let unlisten: (() => void) | undefined;
    void playGameApi.onProgress((p) => setProgress(p)).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, [refresh]);

  const play = async (mode: PlayMode) => {
    if (mode === "join") {
      if (!joinAddress.trim()) {
        toast.error("Type the host's address first (they see it in-game with F6).");
        return;
      }
      localStorage.setItem(JOIN_KEY, joinAddress.trim());
    }
    setBusy(true);
    setProgress({ step: 0, total: 6, message: "Getting ready…", done: false, error: false });
    try {
      const msg = await playGameApi.play({ mode, joinAddress: joinAddress.trim(), opengl });
      toast.success(msg);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e), { duration: 12000 });
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const percent = progress ? Math.round((Math.min(progress.step, progress.total) / progress.total) * 100) : 0;

  return (
    <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-lg font-semibold">Play OurGame</div>
          <div className="text-sm text-muted-foreground">
            One click: gets the latest version from main, installs what is missing, builds and starts the
            game. Your own project folder and branch are never touched.
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {info?.installed
              ? `Installed: v${info.version ?? "?"} (main @ ${info.commit ?? "?"}) — updates automatically on Play.`
              : "Not downloaded yet — the first Play downloads and prepares it (a few minutes)."}
            {info && !info.godotFound ? " Godot Granite Edition is missing: update Granite first." : ""}
          </div>
        </div>
        <Button
          type="button"
          size="lg"
          disabled={busy}
          onClick={() => void play("solo")}
          className="h-11 gap-2 bg-emerald-600 px-6 text-base hover:bg-emerald-700"
        >
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Play className="h-5 w-5" />}
          {busy ? "Preparing…" : "Play"}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void play("host")} className="gap-1.5">
          <Server className="h-4 w-4" /> Host a game
        </Button>
        <Input
          value={joinAddress}
          onChange={(e) => setJoinAddress(e.target.value)}
          placeholder="Friend's address, e.g. 192.168.1.20"
          className="h-9 w-64"
          disabled={busy}
        />
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void play("join")} className="gap-1.5">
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

      <div className="text-xs text-muted-foreground">
        Multiplayer: one person presses <b>Host a game</b> and reads their address in-game with <b>F6</b>; everyone else types
        it and presses <b>Join</b>. Over the internet use the same virtual LAN (e.g. Tailscale) — see “Multiplayer Setup.md”.
      </div>
    </div>
  );
}
