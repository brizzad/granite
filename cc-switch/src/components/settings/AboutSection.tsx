import { useCallback, useEffect, useRef, useState } from "react";
import {
  Copy,
  Download,
  ExternalLink,
  Github,
  Info,
  Loader2,
  RefreshCw,
  Terminal,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
import { getVersion } from "@tauri-apps/api/app";
import { settingsApi } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import ccswitchLogo from "@/assets/icons/logo.svg";
import { extractErrorMessage } from "@/utils/errorUtils";
import { isWindows } from "@/lib/platform";

interface AboutSectionProps {
  isPortable: boolean;
  autoUpdateEnabled?: boolean;
  onAutoSave?: (updates: { autoUpdateEnabled: boolean }) => Promise<boolean>;
}

interface GraniteStudioUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseNotes: string;
  releaseUrl: string;
  assetName?: string | null;
  assetSizeBytes?: number | null;
  platform: string;
  installDir: string;
  terminalCommand: string;
  oneLinerCommand: string;
}

let appVersionCache: string | null = null;

/**
 * Settings -> About: Granite Studio + Godot Granite Edition version, 1-click updater,
 * and 1-command terminal recovery instructions.
 */
export function AboutSection({ isPortable }: AboutSectionProps) {
  const { t } = useTranslation();
  const mountedRef = useRef(true);
  const [studioUpdate, setStudioUpdate] =
    useState<GraniteStudioUpdateInfo | null>(null);
  const [checkingStudio, setCheckingStudio] = useState(false);
  const [updatingStudio, setUpdatingStudio] = useState(false);
  const [studioError, setStudioError] = useState<string | null>(null);
  const [version, setVersion] = useState<string | null>(() => appVersionCache);
  const [isLoadingVersion, setIsLoadingVersion] = useState(
    () => appVersionCache === null,
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const checkStudioUpdate = useCallback(async (silent = false) => {
    setCheckingStudio(true);
    setStudioError(null);
    try {
      const info = await invoke<GraniteStudioUpdateInfo>(
        "granite_studio_check_update",
      );
      if (!mountedRef.current) return;
      setStudioUpdate(info);
      if (!silent) {
        if (info.hasUpdate) {
          toast.success(
            `Granite Studio v${info.latestVersion} is available (includes Godot Granite Edition)!`,
          );
        } else {
          toast.success(
            `Granite Studio v${info.currentVersion} is up to date.`,
          );
        }
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = extractErrorMessage(err) || String(err);
      setStudioError(msg);
      if (!silent) {
        toast.error(`Update check failed: ${msg}`);
      }
    } finally {
      if (mountedRef.current) {
        setCheckingStudio(false);
      }
    }
  }, []);

  useEffect(() => {
    void checkStudioUpdate(true);
  }, [checkStudioUpdate]);

  useEffect(() => {
    let active = true;
    const loadAppVersion = async () => {
      try {
        const appVersion = await getVersion();
        appVersionCache = appVersion;
        if (active) setVersion(appVersion);
      } catch (error) {
        console.error("[AboutSection] Failed to load app version", error);
        if (active) setVersion(null);
      } finally {
        if (active) setIsLoadingVersion(false);
      }
    };
    void loadAppVersion();
    return () => {
      active = false;
    };
  }, []);

  const handleRunStudioUpdate = useCallback(async (force = false) => {
    setUpdatingStudio(true);
    try {
      const msg = await invoke<string>("granite_studio_run_update", { force });
      toast.success(msg);
    } catch (err) {
      const msg = extractErrorMessage(err) || String(err);
      toast.error(`Failed to launch updater: ${msg}`);
      if (mountedRef.current) {
        setUpdatingStudio(false);
      }
    }
  }, []);

  const copyCmd = useCallback((cmd: string, label: string) => {
    navigator.clipboard
      .writeText(cmd)
      .then(() => toast.success(`Copied ${label} command`))
      .catch(() => toast.error("Failed to copy to clipboard"));
  }, []);

  const fallbackOneLiner = isWindows()
    ? "irm https://raw.githubusercontent.com/brizzad/granite/main/scripts/update-granite.ps1 | iex"
    : "curl -fsSL https://raw.githubusercontent.com/brizzad/granite/main/scripts/update-granite.sh | bash";

  const displayVersion = version ?? t("common.unknown");

  return (
    <div className="divide-y divide-border overflow-hidden rounded-panel border border-border bg-surface">
      <div className="flex flex-wrap items-center gap-4 px-5 py-4">
        <img
          src={ccswitchLogo}
          alt=""
          draggable={false}
          className="h-10 w-10 shrink-0 p-1"
        />
        <div className="min-w-0 flex-1">
          <div className="text-title text-fg-1">Granite Studio</div>
          <div className="flex flex-wrap items-center gap-2 text-caption text-fg-2">
            {isLoadingVersion ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <span className="tabular-nums">{`${t("common.version")} v${displayVersion}`}</span>
            )}
            {studioUpdate && (
              <Badge
                variant={studioUpdate.hasUpdate ? "default" : "secondary"}
                className="gap-1 px-1.5 py-0 text-badge"
              >
                {studioUpdate.hasUpdate
                  ? `Update v${studioUpdate.latestVersion} ready`
                  : `Latest v${studioUpdate.latestVersion}`}
              </Badge>
            )}
            {isPortable && (
              <Badge
                variant="secondary"
                className="gap-1 px-1.5 py-0 text-badge"
              >
                <Info className="h-3 w-3" />
                {t("settings.portableMode")}
              </Badge>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="neutral"
            size="regular"
            onClick={() => void checkStudioUpdate(false)}
            disabled={checkingStudio || updatingStudio}
          >
            {checkingStudio ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            {checkingStudio ? "Checking..." : "Check for Updates"}
          </Button>
          <Button
            type="button"
            variant={studioUpdate?.hasUpdate ? "solid" : "neutral"}
            size="regular"
            onClick={() =>
              void handleRunStudioUpdate(!studioUpdate?.hasUpdate)
            }
            disabled={updatingStudio || checkingStudio}
          >
            {updatingStudio ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            {updatingStudio
              ? "Launching Updater..."
              : studioUpdate?.hasUpdate
                ? `Update Granite & Godot (v${studioUpdate.latestVersion})`
                : "Reinstall / Repair Latest"}
          </Button>
        </div>
      </div>

      {studioError && (
        <div className="px-5 py-3 text-xs text-destructive">
          Update check error: {studioError}
        </div>
      )}

      {studioUpdate?.hasUpdate && studioUpdate.releaseNotes && (
        <div className="space-y-1 px-5 py-4 text-body">
          <p className="font-medium text-fg-1">
            Granite Studio v{studioUpdate.latestVersion} (includes Godot Granite
            Edition + MCPs)
          </p>
          <p className="line-clamp-4 whitespace-pre-line text-fg-2">
            {studioUpdate.releaseNotes}
          </p>
        </div>
      )}

      <div className="space-y-2.5 px-5 py-4">
        <div className="flex items-center gap-2 text-sm font-medium text-fg-1">
          <Terminal className="h-4 w-4 text-fg-2" />
          1-Command Terminal Update &amp; Recovery (works even if apps won&apos;t
          launch)
        </div>
        <p className="text-xs text-fg-2">
          Updates both <strong>Granite Studio</strong> and{" "}
          <strong>Godot Granite Edition</strong> directly from GitHub Releases
          on Windows &amp; Linux.
        </p>
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs">
            <span className="truncate select-all">
              {studioUpdate?.terminalCommand ?? "granite-update"}
            </span>
            <Button
              type="button"
              variant="neutral"
              size="compact"
              onClick={() =>
                copyCmd(
                  studioUpdate?.terminalCommand ?? "granite-update",
                  "granite-update",
                )
              }
            >
              <Copy className="h-3 w-3" />
              Copy
            </Button>
          </div>
          <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs">
            <span className="truncate select-all">
              {studioUpdate?.oneLinerCommand ?? fallbackOneLiner}
            </span>
            <Button
              type="button"
              variant="neutral"
              size="compact"
              onClick={() =>
                copyCmd(
                  studioUpdate?.oneLinerCommand ?? fallbackOneLiner,
                  "1-line recovery",
                )
              }
            >
              <Copy className="h-3 w-3" />
              Copy
            </Button>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 px-5 py-4">
        <Button
          type="button"
          variant="neutral"
          size="compact"
          onClick={() =>
            void settingsApi
              .openExternal("https://github.com/brizzad/granite")
              .catch(() => toast.error("Failed to open link"))
          }
        >
          <Github className="h-3.5 w-3.5" />
          Granite GitHub
        </Button>
        <Button
          type="button"
          variant="neutral"
          size="compact"
          onClick={() =>
            void settingsApi
              .openExternal(
                studioUpdate?.releaseUrl ??
                  "https://github.com/brizzad/granite/releases",
              )
              .catch(() => toast.error("Failed to open link"))
          }
        >
          <ExternalLink className="h-3.5 w-3.5" />
          Releases
        </Button>
      </div>
    </div>
  );
}
