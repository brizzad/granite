import { Loader2, Mic, Square, X } from "lucide-react";
import { clipTime } from "@/lib/api/leaf";
import { useVoice, type DictationCallback } from "@/contexts/VoiceContext";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/hover-tip";
import { cn } from "@/lib/utils";

interface VoiceControlProps {
  /** Optional callback to receive transcribed text directly (e.g. for a specific input field). */
  onTranscript?: DictationCallback;
  /** Compact icon-only mode when idle. */
  compact?: boolean;
  className?: string;
}

export function VoiceControl({
  onTranscript,
  compact = false,
  className,
}: VoiceControlProps) {
  const { state, elapsedMs, toggle, cancel } = useVoice();

  if (state.kind === "recording") {
    return (
      <div className={cn("inline-flex items-center gap-1", className)}>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          onClick={() => void toggle(onTranscript)}
          className="h-8 gap-1.5 px-2.5 text-xs font-medium"
          title="Stop recording and transcribe (Alt+V)"
        >
          <Square className="h-3 w-3 fill-current" />
          <span className="tabular-nums">{clipTime(elapsedMs)}</span>
          {!compact && <span>Stop</span>}
        </Button>
        <HoverTip content="Cancel recording">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            onClick={() => void cancel()}
            className="h-8 w-8 text-fg-2 hover:text-fg-1"
            aria-label="Cancel voice recording"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </HoverTip>
      </div>
    );
  }

  if (state.kind === "transcribing") {
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled
        className={cn("h-8 gap-1.5 px-2.5 text-xs", className)}
      >
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        <span>Transcribing…</span>
      </Button>
    );
  }

  if (state.kind === "downloading") {
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled
        className={cn("h-8 gap-1.5 px-2.5 text-xs tabular-nums", className)}
      >
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        <span>Whisper {state.pct}%</span>
      </Button>
    );
  }

  return (
    <HoverTip content="Voice input — offline Whisper.cpp (Alt+V)">
      <Button
        type="button"
        size={compact ? "icon" : "sm"}
        variant="outline"
        onClick={() => void toggle(onTranscript)}
        className={cn(
          compact ? "h-8 w-8" : "h-8 gap-1.5 px-2.5 text-xs",
          className,
        )}
        aria-label="Voice input (Alt+V)"
      >
        <Mic className="h-3.5 w-3.5" />
        {!compact && <span>Voice</span>}
      </Button>
    </HoverTip>
  );
}
