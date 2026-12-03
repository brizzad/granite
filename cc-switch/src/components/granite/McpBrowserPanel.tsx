import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Check,
  Compass,
  Download,
  ExternalLink,
  Loader2,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  MCP_CATALOG,
  MCP_CATEGORIES,
  type McpCatalogItem,
  type McpCategory,
} from "@/config/mcpCatalog";
import { mcpApi } from "@/lib/api/mcp";
import { settingsApi } from "@/lib/api/settings";
import {
  discordBridgeApi,
  type GraniteMcpInfo,
} from "@/lib/api/discordBridge";
import type { McpApps, McpServer, McpServersMap } from "@/types";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { VoiceControl } from "@/components/leaf/VoiceControl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

const TARGET_APPS: { id: keyof McpApps; label: string }[] = [
  { id: "claude", label: "Claude Code" },
  { id: "agy", label: "Antigravity" },
  { id: "codex", label: "Codex" },
  { id: "gemini", label: "Gemini CLI" },
  { id: "opencode", label: "OpenCode" },
  { id: "claude-desktop", label: "Claude Desktop" },
];

export function McpBrowserPanel() {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<McpCategory>("All");
  const [installed, setInstalled] = useState<McpServersMap>({});
  const [mcpInfo, setMcpInfo] = useState<GraniteMcpInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Install / configure modal state
  const [configuring, setConfiguring] = useState<McpCatalogItem | null>(null);
  const [envValues, setEnvValues] = useState<Record<string, string>>({});
  const [extraArg, setExtraArg] = useState("");
  const [selectedApps, setSelectedApps] = useState<Record<string, boolean>>({
    claude: false,
    agy: false,
    codex: false,
    gemini: false,
    opencode: false,
    "claude-desktop": false,
  });

  const refreshInstalled = useCallback(async () => {
    try {
      const [map, info] = await Promise.all([
        mcpApi.getAllServers().catch(() => ({})),
        discordBridgeApi.getMcpInfo().catch(() => null),
      ]);
      setInstalled(map ?? {});
      if (info) setMcpInfo(info);
    } catch {
      setInstalled({});
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshInstalled();
  }, [refreshInstalled]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return MCP_CATALOG.filter((item) => {
      if (category !== "All" && item.category !== category) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [query, category]);

  const installServer = async (
    item: McpCatalogItem,
    customEnv?: Record<string, string>,
    customExtraArg?: string,
    appsOverride?: Record<string, boolean>,
  ) => {
    setBusyId(item.id);
    try {
      let resolvedSpec = { ...item.spec };
      if (item.id === "granite" && mcpInfo) {
        resolvedSpec = {
          type: "stdio",
          command: mcpInfo.python_command,
          args: [...mcpInfo.args],
        };
      } else if (item.id === "godot" && mcpInfo?.godot_mcp_script) {
        resolvedSpec = {
          type: "stdio",
          command: "node",
          args: [mcpInfo.godot_mcp_script],
        };
      }

      const args = [...(resolvedSpec.args ?? [])];
      if (customExtraArg?.trim()) {
        args.push(customExtraArg.trim());
      }
      const env: Record<string, string> = {
        ...(resolvedSpec.env ?? {}),
        ...(customEnv ?? {}),
      };
      const appsState = appsOverride ?? selectedApps;
      if (!Object.values(appsState).some(Boolean)) {
        toast.error(
          "Toggle ON at least one AI app you have installed before installing.",
        );
        return;
      }
      const apps: McpApps = {
        claude: Boolean(appsState.claude),
        "claude-desktop": Boolean(appsState["claude-desktop"]),
        codex: Boolean(appsState.codex),
        gemini: Boolean(appsState.gemini),
        opencode: Boolean(appsState.opencode),
        openclaw: false,
        hermes: false,
        agy: Boolean(appsState.agy),
      };

      const server: McpServer = {
        id: item.id,
        name: item.name,
        description: item.description,
        tags: item.tags,
        homepage: item.homepage,
        apps,
        server: {
          ...resolvedSpec,
          args,
          ...(Object.keys(env).length > 0 ? { env } : {}),
        },
      };

      await mcpApi.upsertUnifiedServer(server);
      await mcpApi.resyncToApps().catch(() => undefined);
      await refreshInstalled();
      toast.success(`Installed ${item.name}`);
    } catch (e) {
      toast.error(
        `Failed to install ${item.name}: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  const openInstallModal = (item: McpCatalogItem) => {
    const initialEnv: Record<string, string> = {};
    for (const p of item.envPrompts ?? []) {
      initialEnv[p.key] = "";
    }
    setEnvValues(initialEnv);
    setExtraArg(item.extraArgPrompt?.defaultValue ?? "");
    setConfiguring(item);
  };

  const handleConfirmInstall = async () => {
    if (!configuring) return;
    if (!Object.values(selectedApps).some(Boolean)) {
      toast.error(
        "Toggle ON at least one AI app you have installed before installing.",
      );
      return;
    }
    for (const p of configuring.envPrompts ?? []) {
      if (p.required && !envValues[p.key]?.trim()) {
        toast.error(`${p.label} is required.`);
        return;
      }
    }
    if (configuring.extraArgPrompt?.required && !extraArg.trim()) {
      toast.error(`${configuring.extraArgPrompt.label} is required.`);
      return;
    }
    const item = configuring;
    setConfiguring(null);
    const cleanedEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(envValues)) {
      if (v.trim()) cleanedEnv[k] = v.trim();
    }
    await installServer(item, cleanedEnv, extraArg, selectedApps);
  };

  const handleUninstall = async (item: McpCatalogItem) => {
    setBusyId(item.id);
    try {
      await mcpApi.deleteUnifiedServer(item.id);
      await mcpApi.resyncToApps().catch(() => undefined);
      await refreshInstalled();
      toast.success(`Removed ${item.name}`);
    } catch (e) {
      toast.error(
        `Failed to remove ${item.name}: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  const installedCount = Object.keys(installed).length;

  return (
    <>
      <AppPageHeader
        icon={<Compass className="h-5 w-5" strokeWidth={1.5} />}
        title="MCP Browser"
        subtitle={`${MCP_CATALOG.length} curated servers · ${installedCount} installed`}
      />

      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable px-6 py-5 space-y-5"
      >
        {/* Search & Category Filters */}
        <div className="space-y-3">
          <div className="flex items-center gap-2 max-w-md">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-3" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search MCP servers (firefox, github, postgres, docs…)"
                className="pl-9"
              />
            </div>
            <VoiceControl
              compact
              onTranscript={(text) => setQuery(text.trim())}
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {MCP_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={cn(
                  "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                  category === cat
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-surface text-fg-2 hover:bg-subtle hover:text-fg-1",
                )}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {/* Catalog Grid */}
        {loading ? (
          <div className="flex items-center gap-2 py-12 text-sm text-fg-3">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Loading installed MCP servers…</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-fg-3">
            No MCP servers match “{query}”.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3 pb-8">
            {filtered.map((item) => {
              const isInstalled = Boolean(installed[item.id]);
              const isBusy = busyId === item.id;
              const needsConfig = Boolean(
                item.envPrompts?.length || item.extraArgPrompt,
              );

              return (
                <div
                  key={item.id}
                  className={cn(
                    "flex flex-col justify-between rounded-xl border bg-surface p-4 space-y-3 transition-colors",
                    item.featured
                      ? "border-primary/40"
                      : "border-border",
                  )}
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h3 className="text-sm font-semibold text-fg-1 truncate">
                            {item.name}
                          </h3>
                          {item.featured && (
                            <Badge
                              variant="outline"
                              className="h-5 gap-1 border-primary/40 bg-primary/10 px-1.5 text-[10px] text-primary"
                            >
                              <Sparkles className="h-2.5 w-2.5" />
                              Featured
                            </Badge>
                          )}
                        </div>
                        <p className="text-[11px] text-fg-3 mt-0.5">
                          {item.category} · <code>{item.id}</code>
                        </p>
                      </div>
                      {isInstalled && (
                        <Badge
                          variant="outline"
                          className="h-5 shrink-0 gap-1 border-emerald-500/30 bg-emerald-500/10 px-2 text-[11px] text-emerald-600 dark:text-emerald-400"
                        >
                          <Check className="h-3 w-3" />
                          Installed
                        </Badge>
                      )}
                    </div>

                    <p className="text-xs text-fg-2 leading-relaxed">
                      {item.description}
                    </p>

                    <div className="flex flex-wrap gap-1">
                      {item.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded bg-subtle px-1.5 py-0.5 text-[10px] text-fg-3"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/60">
                    <button
                      type="button"
                      onClick={() =>
                        void settingsApi
                          .openExternal(item.homepage)
                          .catch((e) =>
                            toast.error(
                              e instanceof Error ? e.message : String(e),
                            ),
                          )
                      }
                      className="inline-flex items-center gap-1 text-xs text-fg-3 hover:text-fg-1"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span>Docs</span>
                    </button>

                    <div className="flex items-center gap-1.5">
                      {isInstalled ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isBusy}
                          onClick={() => void handleUninstall(item)}
                          className="h-7 gap-1 px-2.5 text-xs text-red-600 hover:text-red-700 dark:text-red-400"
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
                          onClick={() =>
                            needsConfig
                              ? openInstallModal(item)
                              : openInstallModal(item)
                          }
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
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Install / Configure Dialog */}
      <Dialog
        open={Boolean(configuring)}
        onOpenChange={(open) => !open && setConfiguring(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Install {configuring?.name}</DialogTitle>
            <DialogDescription>{configuring?.description}</DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {configuring?.extraArgPrompt && (
              <div className="space-y-1.5">
                <Label htmlFor="mcp-extra-arg">
                  {configuring.extraArgPrompt.label}
                </Label>
                <Input
                  id="mcp-extra-arg"
                  value={extraArg}
                  onChange={(e) => setExtraArg(e.target.value)}
                  placeholder={configuring.extraArgPrompt.placeholder}
                />
              </div>
            )}

            {configuring?.envPrompts?.map((p) => (
              <div key={p.key} className="space-y-1.5">
                <Label htmlFor={`mcp-env-${p.key}`}>
                  {p.label}{" "}
                  <span className="text-xs font-mono text-fg-3">({p.key})</span>
                </Label>
                <Input
                  id={`mcp-env-${p.key}`}
                  type={p.secret ? "password" : "text"}
                  value={envValues[p.key] ?? ""}
                  onChange={(e) =>
                    setEnvValues((prev) => ({
                      ...prev,
                      [p.key]: e.target.value,
                    }))
                  }
                  placeholder={p.placeholder}
                />
              </div>
            ))}

            <div className="space-y-2">
              <Label>Enable for AI Apps</Label>
              <div className="grid grid-cols-2 gap-2">
                {TARGET_APPS.map((app) => (
                  <label
                    key={app.id}
                    className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-xs"
                  >
                    <span className="text-fg-1">{app.label}</span>
                    <Switch
                      checked={Boolean(selectedApps[app.id])}
                      onCheckedChange={(checked) =>
                        setSelectedApps((prev) => ({
                          ...prev,
                          [app.id]: checked,
                        }))
                      }
                    />
                  </label>
                ))}
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setConfiguring(null)}
            >
              Cancel
            </Button>
            <Button type="button" onClick={() => void handleConfirmInstall()}>
              Install & Sync
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
