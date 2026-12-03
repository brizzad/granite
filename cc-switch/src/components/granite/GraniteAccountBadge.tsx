import { useCallback, useEffect, useState } from "react";
import { Crown, Shield, User } from "lucide-react";
import {
  graniteAccountApi,
  type GraniteAccount,
} from "@/lib/api/graniteAccount";
import { HoverTip } from "@/components/ui/hover-tip";
import { cn } from "@/lib/utils";

const LAST_REPO_KEY = "granite:git:lastRepo";

export function useGraniteAccount() {
  const [account, setAccount] = useState<GraniteAccount | null>(null);

  const refresh = useCallback(async () => {
    try {
      const repoPath = localStorage.getItem(LAST_REPO_KEY) ?? undefined;
      const acc = await graniteAccountApi.getAccount(repoPath);
      setAccount(acc);
    } catch {
      setAccount(null);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onChanged = () => void refresh();
    window.addEventListener("granite:github-auth-changed", onChanged);
    window.addEventListener("granite:permissions-changed", onChanged);
    return () => {
      window.removeEventListener("granite:github-auth-changed", onChanged);
      window.removeEventListener("granite:permissions-changed", onChanged);
    };
  }, [refresh]);

  return { account, refresh };
}

export function GraniteAvatar({
  avatarUrl,
  login,
  size = "sm",
  className,
}: {
  avatarUrl?: string | null;
  login?: string;
  size?: "xs" | "sm" | "md" | "lg";
  className?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [avatarUrl]);
  const dims =
    size === "xs"
      ? "h-5 w-5 text-[9px]"
      : size === "sm"
        ? "h-7 w-7 text-[11px]"
        : size === "md"
          ? "h-9 w-9 text-xs"
          : "h-11 w-11 text-sm";

  if (avatarUrl && !imgFailed) {
    return (
      <img
        src={avatarUrl}
        alt={login ? `@${login}` : "Granite profile"}
        onError={() => setImgFailed(true)}
        className={cn(
          "shrink-0 rounded-full object-cover ring-1 ring-border",
          dims,
          className,
        )}
      />
    );
  }

  const initials = (login || "G").slice(0, 2).toUpperCase();
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full bg-primary/15 font-semibold text-primary ring-1 ring-border",
        dims,
        className,
      )}
    >
      {login ? initials : <User className="h-3.5 w-3.5" />}
    </div>
  );
}

export function SidebarAccountChip({
  collapsed,
  onClick,
}: {
  collapsed: boolean;
  onClick?: () => void;
}) {
  const { account } = useGraniteAccount();
  if (!account) return null;

  const badgeIcon = account.is_owner ? (
    <Crown className="h-3 w-3 text-amber-500 shrink-0" />
  ) : account.permissions.can_manage_permissions ? (
    <Shield className="h-3 w-3 text-primary shrink-0" />
  ) : null;

  const content = (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex items-center rounded-control transition-colors hover:bg-subtle text-left",
        collapsed
          ? "mx-auto h-9 w-9 justify-center"
          : "mx-2 mb-1.5 gap-2.5 px-2 py-1.5",
      )}
    >
      <GraniteAvatar
        avatarUrl={account.avatar_url}
        login={account.login}
        size="sm"
      />
      {!collapsed && (
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <span className="truncate text-xs font-semibold text-fg-1">
              @{account.login}
            </span>
            {badgeIcon}
          </div>
          <p className="truncate text-[10px] text-fg-3 capitalize">
            Granite {account.role}
          </p>
        </div>
      )}
    </button>
  );

  if (collapsed) {
    return (
      <HoverTip
        content={`@${account.login} · Granite ${account.role}`}
        side="right"
      >
        {content}
      </HoverTip>
    );
  }

  return content;
}
