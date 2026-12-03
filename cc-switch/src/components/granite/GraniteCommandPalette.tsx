import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  BookMarked,
  Box,
  Bug,
  Compass,
  FolderGit2,
  Gamepad2,
  Layers,
  Loader2,
  Mic,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Sparkles,
} from "lucide-react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  GRANITE_STACK_PRESETS,
  applyGranitePreset,
  type GraniteStackPreset,
} from "@/config/granitePresets";
import { mcpApi } from "@/lib/api/mcp";
import { skillsApi } from "@/lib/api/skills";
import { useVoice } from "@/contexts/VoiceContext";
import { useGraniteAccount } from "@/components/granite/GraniteAccountBadge";
import type { GlobalPage } from "@/lib/navigation";

interface GraniteCommandPaletteProps {
  onNavigate: (page: GlobalPage | "settings") => void;
  onNewOrchProject: (initialGoal?: string) => void;
}

export function GraniteCommandPalette({
  onNavigate,
  onNewOrchProject,
}: GraniteCommandPaletteProps) {
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const voice = useVoice();
  const { account } = useGraniteAccount();
  const isOwner = Boolean(account?.is_owner);

  // Global Ctrl+K / Cmd+K shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const runNav = (page: GlobalPage | "settings") => {
    setOpen(false);
    onNavigate(page);
  };

  const handleApplyPreset = async (preset: GraniteStackPreset) => {
    setBusyId(preset.id);
    setOpen(false);
    const toastId = toast.loading(`Applying “${preset.name}” stack…`);
    try {
      const res = await applyGranitePreset(preset);
      const parts: string[] = [];
      if (res.mcpsInstalled.length) {
        parts.push(`${res.mcpsInstalled.length} MCP(s) installed`);
      }
      if (res.reposAdded.length) {
        parts.push(`${res.reposAdded.length} skill repo(s) added`);
      }
      if (res.orchUpdated) {
        parts.push("Orchestrator tuned");
      }
      if (res.errors.length) {
        toast.warning(
          `${preset.name}: ${parts.join(", ") || "Done"} (${res.errors.length} warning(s))`,
          { id: toastId },
        );
      } else {
        toast.success(
          `${preset.name} ready${parts.length ? ` — ${parts.join(", ")}` : " (already configured)"}`,
          { id: toastId },
        );
      }
    } catch (e) {
      toast.error(
        `Failed to apply preset: ${e instanceof Error ? e.message : String(e)}`,
        { id: toastId },
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleSyncAll = async () => {
    setOpen(false);
    const toastId = toast.loading("Syncing MCPs & Claude Skills to all agents…");
    try {
      await Promise.all([
        mcpApi.resyncToApps().catch(() => []),
        skillsApi.resyncToApps().catch(() => []),
      ]);
      toast.success("Synced all MCP servers and skills across your AI agents.", {
        id: toastId,
      });
    } catch (e) {
      toast.error(
        `Sync failed: ${e instanceof Error ? e.message : String(e)}`,
        { id: toastId },
      );
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="overflow-hidden p-0 max-w-lg">
        <Command>
          <CommandInput placeholder="Granite Command Palette — jump, dictate, sync, or apply a stack…" />
          <CommandList>
            <CommandEmpty>No matching Granite actions.</CommandEmpty>

            <CommandGroup heading="Godot Vibecoding Actions">
              {isOwner && (
                <>
                  <CommandItem
                    onSelect={() => {
                      setOpen(false);
                      onNewOrchProject();
                    }}
                  >
                    <Plus className="mr-2 h-4 w-4" />
                    <span>New Game Task (OpenCode GLM-5.3-Flash)</span>
                  </CommandItem>
                  <CommandItem
                    onSelect={() => {
                      setOpen(false);
                      onNewOrchProject("/godot ");
                    }}
                  >
                    <Gamepad2 className="mr-2 h-4 w-4 text-primary" />
                    <span>/godot — Build a Godot 4 Feature or Scene</span>
                    <span className="ml-auto text-xs text-fg-3">/godot</span>
                  </CommandItem>
                  <CommandItem
                    onSelect={() => {
                      setOpen(false);
                      onNewOrchProject("/asset ");
                    }}
                  >
                    <Box className="mr-2 h-4 w-4 text-primary" />
                    <span>/asset — Create 3D/2D Asset & Import to Godot</span>
                    <span className="ml-auto text-xs text-fg-3">/asset</span>
                  </CommandItem>
                  <CommandItem
                    onSelect={() => {
                      setOpen(false);
                      onNewOrchProject("/fix ");
                    }}
                  >
                    <Bug className="mr-2 h-4 w-4 text-primary" />
                    <span>/fix — Diagnose & Fix a Godot Bug</span>
                    <span className="ml-auto text-xs text-fg-3">/fix</span>
                  </CommandItem>
                </>
              )}
              <CommandItem
                onSelect={() => {
                  setOpen(false);
                  void voice.toggle();
                }}
              >
                <Mic className="mr-2 h-4 w-4" />
                <span>
                  {voice.state.kind === "recording"
                    ? "Stop Voice Dictation & Transcribe"
                    : "Start Offline Voice Dictation (Whisper)"}
                </span>
                <span className="ml-auto text-xs text-fg-3">Alt+V</span>
              </CommandItem>
              {isOwner && (
                <CommandItem onSelect={() => void handleSyncAll()}>
                  <RefreshCw className="mr-2 h-4 w-4" />
                  <span>Sync All MCPs & Skills to OpenCode</span>
                </CommandItem>
              )}
            </CommandGroup>

            <div className="my-1 h-px bg-border" />

            <CommandGroup heading="Granite Pages">
              <CommandItem onSelect={() => runNav("projects")}>
                <Gamepad2 className="mr-2 h-4 w-4 text-primary" />
                <span>Projects (OurGame — Click & Start Vibecoding)</span>
              </CommandItem>
              <CommandItem onSelect={() => runNav("discordHub")}>
                <Sparkles className="mr-2 h-4 w-4" />
                <span>Team Hub (AI Launch, Notes, Discord & GitHub)</span>
              </CommandItem>
              <CommandItem onSelect={() => runNav("gitWorkflow")}>
                <FolderGit2 className="mr-2 h-4 w-4" />
                <span>Team Git & LFS Workflow (Branches, Sync & Asset Locks)</span>
              </CommandItem>
              {isOwner && (
                <>
                  <CommandItem onSelect={() => runNav("orchestrator")}>
                    <Gamepad2 className="mr-2 h-4 w-4" />
                    <span>Granite Game Studio (Tasks, Agents & Setup)</span>
                  </CommandItem>
                  <CommandItem onSelect={() => runNav("mcpBrowser")}>
                    <Compass className="mr-2 h-4 w-4" />
                    <span>MCP Browser (Godot, Blender, Docs & Git)</span>
                  </CommandItem>
                  <CommandItem onSelect={() => runNav("skillBrowser")}>
                    <BookMarked className="mr-2 h-4 w-4" />
                    <span>Skill Browser (OpenCode & Team Dev Skills)</span>
                  </CommandItem>
                  <CommandItem onSelect={() => runNav("mcp")}>
                    <Server className="mr-2 h-4 w-4" />
                    <span>Installed MCP Servers</span>
                  </CommandItem>
                  <CommandItem onSelect={() => runNav("skills")}>
                    <Layers className="mr-2 h-4 w-4" />
                    <span>Installed Skills</span>
                  </CommandItem>
                </>
              )}
              <CommandItem onSelect={() => runNav("settings")}>
                <Settings className="mr-2 h-4 w-4" />
                <span>Settings</span>
              </CommandItem>
            </CommandGroup>

            {isOwner && (
              <>
                <div className="my-1 h-px bg-border" />

                <CommandGroup heading="One-Click Agent Stack Presets">
                  {GRANITE_STACK_PRESETS.map((preset) => (
                    <CommandItem
                      key={preset.id}
                      onSelect={() => void handleApplyPreset(preset)}
                      disabled={busyId === preset.id}
                    >
                      {busyId === preset.id ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <Sparkles className="mr-2 h-4 w-4 text-primary" />
                      )}
                      <div className="flex flex-col">
                        <span>{preset.name}</span>
                        <span className="text-[11px] text-fg-3">
                          {preset.tagline}
                        </span>
                      </div>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
