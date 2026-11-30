import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import {
  joinDictation,
  leafVoiceApi,
  type LeafVoiceModel,
  type LeafVoiceStatus,
} from "@/lib/api/leaf";
import { ConfirmDialog } from "@/components/ConfirmDialog";

const VOICE_MODEL_STORAGE_KEY = "cc-switch-leaf-voice-model";

export type VoiceState =
  | { kind: "idle" }
  | { kind: "downloading"; pct: number }
  | { kind: "recording"; since: number }
  | { kind: "transcribing" };

export type DictationCallback = (text: string) => void;

interface VoiceContextValue {
  state: VoiceState;
  elapsedMs: number;
  model: LeafVoiceModel;
  setModel: (model: LeafVoiceModel) => void;
  toggle: (onTranscript?: DictationCallback) => Promise<void>;
  cancel: () => Promise<void>;
  checkStatus: () => Promise<LeafVoiceStatus | null>;
  downloadModel: () => Promise<boolean>;
}

const VoiceContext = createContext<VoiceContextValue | null>(null);

function readStoredModel(): LeafVoiceModel {
  try {
    const raw = localStorage.getItem(VOICE_MODEL_STORAGE_KEY);
    if (
      raw === "tiny" ||
      raw === "tiny.en" ||
      raw === "base" ||
      raw === "base.en" ||
      raw === "small" ||
      raw === "small.en"
    ) {
      return raw;
    }
  } catch {
    // ignore
  }
  return "base";
}

function insertIntoFocusedInput(spoken: string): boolean {
  const el = document.activeElement;
  if (
    !(el instanceof HTMLInputElement) &&
    !(el instanceof HTMLTextAreaElement)
  ) {
    return false;
  }
  if (el.disabled || el.readOnly) return false;

  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  const before = el.value.slice(0, start);
  const after = el.value.slice(end);
  const addition = joinDictation(before, spoken);
  if (!addition) return false;

  const next = before + addition + after;
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) {
    setter.call(el, next);
  } else {
    el.value = next;
  }
  const cursor = before.length + addition.length;
  try {
    el.setSelectionRange(cursor, cursor);
  } catch {
    // some input types don't support setSelectionRange
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}

export function VoiceProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<VoiceState>({ kind: "idle" });
  const [elapsedMs, setElapsedMs] = useState(0);
  const [model, setModelState] = useState<LeafVoiceModel>(readStoredModel);
  const [pendingSetup, setPendingSetup] = useState<{
    status: LeafVoiceStatus;
    resolve: (ok: boolean) => void;
  } | null>(null);

  const stateRef = useRef<VoiceState>(state);
  stateRef.current = state;
  const modelRef = useRef<LeafVoiceModel>(model);
  modelRef.current = model;
  const callbackRef = useRef<DictationCallback | undefined>(undefined);
  const busyRef = useRef(false);

  const setModel = useCallback((next: LeafVoiceModel) => {
    setModelState(next);
    try {
      localStorage.setItem(VOICE_MODEL_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  // Listen for download progress events from Rust
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<{ pct: number }>("leaf-voice-download-progress", (event) => {
      if (stateRef.current.kind === "downloading") {
        setState({ kind: "downloading", pct: event.payload.pct });
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  // Live timer while recording
  useEffect(() => {
    if (state.kind !== "recording") {
      setElapsedMs(0);
      return;
    }
    const since = state.since;
    setElapsedMs(Date.now() - since);
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - since);
    }, 250);
    return () => window.clearInterval(timer);
  }, [state]);

  // Cancel active recording on unmount
  useEffect(() => {
    return () => {
      if (stateRef.current.kind === "recording") {
        void leafVoiceApi.cancelRecording().catch(() => undefined);
      }
    };
  }, []);

  const checkStatus = useCallback(async (): Promise<LeafVoiceStatus | null> => {
    try {
      return await leafVoiceApi.status(modelRef.current);
    } catch (e) {
      toast.error(
        `Voice input error: ${e instanceof Error ? e.message : String(e)}`,
      );
      return null;
    }
  }, []);

  const downloadModel = useCallback(async (): Promise<boolean> => {
    setState({ kind: "downloading", pct: 0 });
    try {
      await leafVoiceApi.setup(modelRef.current);
      setState({ kind: "idle" });
      toast.success("Speech model ready.");
      return true;
    } catch (e) {
      setState({ kind: "idle" });
      toast.error(
        e instanceof Error ? e.message : "The speech model download failed.",
      );
      return false;
    }
  }, []);

  const askDownload = useCallback((status: LeafVoiceStatus) => {
    return new Promise<boolean>((resolve) => {
      setPendingSetup({ status, resolve });
    });
  }, []);

  const ensureReady = useCallback(async (): Promise<boolean> => {
    const status = await checkStatus();
    if (!status) return false;
    if (status.missing?.length) {
      toast.error(`Voice input needs ${status.missing.join(" and ")}.`);
      return false;
    }
    if (status.model_present) return true;
    const confirmed = await askDownload(status);
    if (!confirmed) return false;
    return downloadModel();
  }, [askDownload, checkStatus, downloadModel]);

  const toggle = useCallback(
    async (onTranscript?: DictationCallback) => {
      if (busyRef.current) return;
      const current = stateRef.current;

      if (current.kind === "recording") {
        busyRef.current = true;
        setState({ kind: "transcribing" });
        try {
          const res = await leafVoiceApi.stopAndTranscribe(modelRef.current);
          setState({ kind: "idle" });
          const text = (res.text ?? "").trim();
          const cb = callbackRef.current;
          callbackRef.current = undefined;
          if (!text) {
            toast.warning(
              "Didn't catch that. Try again a little closer to the microphone.",
            );
            return;
          }
          if (cb) {
            cb(text);
          } else if (!insertIntoFocusedInput(text)) {
            try {
              await navigator.clipboard.writeText(text);
              toast.info(`Heard: “${text}” (copied to clipboard)`);
            } catch {
              toast.info(`Heard: “${text}”`);
            }
          }
        } catch (e) {
          setState({ kind: "idle" });
          callbackRef.current = undefined;
          toast.error(
            e instanceof Error ? e.message : "Transcription failed.",
          );
        } finally {
          busyRef.current = false;
        }
        return;
      }

      if (current.kind !== "idle") return;

      busyRef.current = true;
      try {
        const ok = await ensureReady();
        if (!ok) return;
        callbackRef.current = onTranscript;
        await leafVoiceApi.startRecording();
        setState({ kind: "recording", since: Date.now() });
      } catch (e) {
        callbackRef.current = undefined;
        setState({ kind: "idle" });
        toast.error(
          `Recording failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      } finally {
        busyRef.current = false;
      }
    },
    [ensureReady],
  );

  const cancel = useCallback(async () => {
    callbackRef.current = undefined;
    if (stateRef.current.kind === "recording") {
      await leafVoiceApi.cancelRecording().catch(() => undefined);
      setState({ kind: "idle" });
    }
  }, []);

  // Global Alt+V hotkey (same binding as Leaf)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === "v"
      ) {
        e.preventDefault();
        void toggle();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggle]);

  return (
    <VoiceContext.Provider
      value={{
        state,
        elapsedMs,
        model,
        setModel,
        toggle,
        cancel,
        checkStatus,
        downloadModel,
      }}
    >
      {children}
      <ConfirmDialog
        isOpen={Boolean(pendingSetup)}
        title="Turn on voice input?"
        message={
          pendingSetup
            ? `Voice input recognises speech on this computer with the Whisper “${pendingSetup.status.model}” model, so your audio never leaves it. The model is downloaded once (${pendingSetup.status.model_size_mb} MB from Hugging Face) and verified by SHA-1.`
            : ""
        }
        confirmText="Download and start"
        cancelText="Not now"
        variant="info"
        onConfirm={() => {
          const p = pendingSetup;
          setPendingSetup(null);
          p?.resolve(true);
        }}
        onCancel={() => {
          const p = pendingSetup;
          setPendingSetup(null);
          p?.resolve(false);
        }}
      />
    </VoiceContext.Provider>
  );
}

export function useVoice() {
  const ctx = useContext(VoiceContext);
  if (!ctx) {
    throw new Error("useVoice must be used inside VoiceProvider");
  }
  return ctx;
}

export function useVoiceOptional() {
  return useContext(VoiceContext);
}
